/**
 * causal-extract.mjs —— 夜间因果抽取（2026-12-05 master 定：时效性不重要，全放半夜）
 *
 * 用本地 Ollama 的 qwen2.5:1.5b（0 成本，慢点无所谓，半夜跑）从摘要条目里抽「因→果」，
 * 写进 causal.jsonl，跟 interact.mjs / slim-context 的因果标签同一个库。
 *
 * 只抽没抽过的（state/causal-extracted.json 记已处理 id）；抽不出就跳过，不硬编。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const OLLAMA = process.env.DSH_OLLAMA_URL || 'http://127.0.0.1:11434'
const GEN_MODEL = process.env.DSH_CAUSAL_MODEL || 'qwen2.5:1.5b'
const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'causal-extracted.json')
const TIMEOUT_MS = 120000 // 1.5b 慢，给足两分钟

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

function loadDone() {
  try {
    const j = JSON.parse(fs.readFileSync(DONE_FILE, 'utf8'))
    return new Set(Array.isArray(j.done) ? j.done : [])
  } catch {
    return new Set()
  }
}

function saveDone(set) {
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(DONE_FILE, JSON.stringify({ done: [...set].slice(-20000) }, null, 2), 'utf8')
  } catch {
    // 写不了就下次重抽，幂等
  }
}

// 2026-12-07：挡住 JSON 碎片被当成因果（如 \"text\":\"…\"}]）
const SHARD_RE = /"(text|type|role|content|message|tool_calls|arguments|function|name)"\s*:|\}\s*\]|\]\s*\}|^\s*\{\s*"|\{\s*$/m
function isJsonShard(s) {
  const t = String(s || '')
  if (!t) return true
  if (SHARD_RE.test(t)) return true
  return false
}

function keyOf(cause, effect) {
  return crypto.createHash('sha1').update(`${cause}\u0000${effect}`).digest('hex').slice(0, 16)
}

/**
 * 从因/果文本里认「谁」（2026-12-08 补）：之前边里 who 全是空的，
 * 等于「谁说的」这条链没建起来。这里就用规则认，认不出就留空，不硬编。
 * 只认明确出现的主体：master / 米萨 / 已知人名 + 说话类动词。
 */
/** 从文本里抽「谁说的话」。
 *
 *  2026-12-08 修：以前抽出来一堆垃圾（「你去后厨」「现有」「当面」「必须」）——
 *  正则 `([\u4e00-\u9fa5]{2,4})(?:说|问|让…)` 太宽，动词前面随便几个字都当人名。
 *  现在三层收紧：
 *    ① 只认已知的人（master/米萨/任康…）
 *    ② 「X说/问」时要求 X 后面紧跟动词且 X 不是虚词（黑名单扩到 40 个）
 *    ③ 再不行就去 people.json 的叫法表里查（人账本才认得真名）
 */
const SPEECH_VERB = /说|问|答|讲|喊|叫|让|告诉|答应|拒绝|同意|催|叮嘱|要求|提醒|反馈|回复|提到|承认/
const KNOWN_WHO = ['master', '米萨', '任康', '哥', 'master本人']
/** 动词前常见但不是人的词（「你去后厨说」「现有的说」…） */
const NOT_WHO = new Set(
  ('你去后厨 现有 当面 他拿去 任务 简单 必须 前出过的 了零工不 误报今天 几十秒连 装备从只 这样 那样 什么 怎么 为什么 如果 因为 所以 ' +
    '但是 而且 然后 就是 还是 不是 可以 需要 应该 已经 大家 我们 他们 你们 这个 那个 这里 那里 上面 下面 里面 外面 前面 后面 ' +
    '现在 刚才 马上 立刻 一起 一个 两个 全部 部分 做完 弄好 改完 看完 写完 查过 试过 说过 提过').split(/\s+/).filter(Boolean),
)
export function guessWho(text, aliasIndex = null) {
  const t = String(text || '')
  if (!t) return ''
  // ① 已知的人（最可靠）
  for (const w of KNOWN_WHO) {
    if (t.includes(w) && SPEECH_VERB.test(t)) return w
  }
  // ② 「X 说/问/让…」，要排除虚词
  //    2026-12-08 二修：黑名单杠不干净（存「现有」抽出「现有的」，存了还会冒出「先应人先」「留主会话」）。
  //    改成**正面判据**：X 得像人名才收。
  //      · 2–3 个汉字（4 字多为「去哪儿」「这样子」这类短语）
  //      · 不含动词/虚词字（说问让答走做去来给看想要会能该得着过了的地很太都也还又就才）
  //      · 不以方位/指示字开头（这那哪上下来去进出多少几）
  const NOT_WHO_CHARS = /[说问让答走做去来给看想要会能该得着过了的地很太都也还又就才把被从对向于因为所以但但是或如果]/
  // 「老王」「小李」「阿强」是标准叫法，不能因为「老」在最前面就否掉
  const NICK_PREFIX = /^(?:老|小|阿)[\u4e00-\u9fa5]$/
  const BAD_START = /^[这那哪上下来去进出多少几好大先留每最可应分编咯]/
  const m = t.match(/([\u4e00-\u9fa5]{2,4})(?:说|问|答|讲|喊|告诉|答应|拒绝|同意|催|叮嘱|要求|提醒|反馈|回复)/)
  if (m) {
    const cand = m[1]
    const dirty = [...NOT_WHO].some((w) => cand.includes(w) || w.includes(cand))
    const looksName =
      cand.length >= 2 &&
      cand.length <= 3 &&
      !NOT_WHO_CHARS.test(cand) &&
      (NICK_PREFIX.test(cand) || !BAD_START.test(cand))
    if (!dirty && looksName) return cand
  }
  // ③ 人账本里的叫法（requireAliasIndex 由调用方传，省钱：不传就不查）
  if (aliasIndex && aliasIndex instanceof Map) {
    const names = [...aliasIndex.keys()].sort((a, b) => b.length - a.length)
    for (const n of names) if (t.includes(n)) return n
  }
  return ''
}

/** 从文本里抽「说了什么」的短引子（≤40 字），抽不到留空。 */
export function guessWhat(text) {
  const t = String(text || '').trim()
  if (!t) return ''
  const m = t.match(/(?:说|问|讲|提到|要求|提醒|叮嘱|反馈)[：:，,\s]*(.{4,40})/)
  return m ? m[1].trim() : ''
}

/**
 * 判这条边的关系类型 + 抓连接词和原文快照（2026-12-08）。
 *
 * 夜间抽边是模型直接给 cause/effect，模型不给 rel。做法：
 * ① 先看 cause/effect 里有没有连接词，有就用它判（最可靠）
 * ② 没有就回原文找这两个片段之间的连接词
 * ③ 都找不到就留空（记 unknown），**不硬判成因果**——这正是老边 1201 条 sequence 废掉的原因
 */
const REL_WORDS = [
  { re: /因为|由于|所以|因此|导致|造成|引起|于是|才|害得|使得/, rel: 'cause-effect' },
  { re: /先|然后|接着|之后|最后|随后|再/, rel: 'sequence' },
  { re: /如果|只要|一旦|要是|除非/, rel: 'condition' },
  { re: /但是|不过|反而|却|而不是/, rel: 'contrast' },
]
function judgeRel(joined, fullText, cause, effect) {
  const text = String(joined || '')
  const full = String(fullText || '')
  let connective = ''
  let rel = ''
  // ① 片段里有连接词
  for (const r of REL_WORDS) {
    const m = text.match(r.re)
    if (m) {
      connective = m[0]
      rel = r.rel
      break
    }
  }
  // ② 回原文找：cause 和 effect 之间那段
  if (!rel && full) {
    const i = full.indexOf(String(cause).slice(0, 12))
    const j = full.indexOf(String(effect).slice(0, 12))
    if (i >= 0 && j > i) {
      const between = full.slice(i + String(cause).slice(0, 12).length, j)
      for (const r of REL_WORDS) {
        const m = between.match(r.re)
        if (m) {
          connective = m[0]
          rel = r.rel
          break
        }
      }
    }
  }
  // ③ 原文快照：片段在原文里的位置前后各 60 字
  let quote = ''
  if (full) {
    const at = full.indexOf(String(cause).slice(0, 12))
    if (at >= 0) quote = full.slice(Math.max(0, at - 60), Math.min(full.length, at + 200)).trim().slice(0, 300)
    else quote = full.slice(0, 300)
  }
  return { rel, connective, quote }
}
export { judgeRel }

/**
 * 质量闸（2026-12-08）：夜间模型抽出来的边，写之前也过一道。
 * 跟 slim-context 那份**同一套判据**（这边复制一份，因为跨插件 import 路径不稳）。
 * 模型抽的边同样会带代码/路径/时间戳残片，不拦一样污染库。
 */
function qualityGate(cause, effect) {
  const c = String(cause || '').trim()
  const f = String(effect || '').trim()
  const both = c + ' ' + f
  if (!c || !f) return { ok: false, why: '空' }
  if (/\bif\s*\(|\btest\(|=>|\)\s*\{|^\s*\d{3,}:/.test(both)) return { ok: false, why: '代码' }
  if (/[A-Za-z]:\\|~\/|\/[\w.-]+\/[\w.-]+\/|`[^`]*\.[a-z]{2,4}`\s*$/.test(both)) return { ok: false, why: '文件路径' }
  if (/jsonl|\.md\]|\[页\//.test(both) && !/`/.test(c)) return { ok: false, why: '文档残片' }
  if (/\d{2}:\d{2}\]|session-|sess-[0-9a-f]{6,}/.test(both)) return { ok: false, why: '日志残片' }
  const bal = (s) => (s.match(/[（(]/g) || []).length - (s.match(/[）)]/g) || []).length
  if (bal(c) !== 0 || bal(f) !== 0) return { ok: false, why: '括号没闭合' }
  const q = (s) => (s.match(/[「」]/g) || []).length
  if (q(c) % 2 !== 0 || q(f) % 2 !== 0) return { ok: false, why: '引号没闭合' }
  if (c.replace(/[\s\p{P}]/gu, '').length < 2 || f.replace(/[\s\p{P}]/gu, '').length < 2) return { ok: false, why: '没内容' }
  if (c.length > 120 || f.length > 120) return { ok: false, why: '太长' }
  if (c === f) return { ok: false, why: '重复' }
  return { ok: true, why: '' }
}

async function askModel(text) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const prompt =
      '从下面这段话里抽取因果关系。只输出 JSON 数组，每项 {"cause":"原因","effect":"结果"}；' +
      '没有明确因果就输出 []。不要解释。\n\n' + String(text || '').slice(0, 1200)
    const r = await fetch(`${OLLAMA}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: GEN_MODEL, prompt, stream: false, options: { temperature: 0.1, num_predict: 300 } }),
      signal: ctl.signal,
    })
    if (!r.ok) return null
    const j = await r.json()
    const raw = String(j.response || '')
    const m = raw.match(/\[[\s\S]*\]/)
    if (!m) return []
    const arr = JSON.parse(m[0])
    return Array.isArray(arr) ? arr : []
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 抽一轮：取最近 limit 条没抽过的摘要，逐条抽因果。
 * @param {{limit?:number}} opts
 */
export { isJsonShard }

export async function extractCausal(opts = {}) {
  const limit = Math.max(1, Math.min(80, Number(opts.limit) || 20))
  const rows = readJsonl(SUMMARY)
  if (!rows.length) return { ok: false, error: '摘要索引是空的' }
  const done = loadDone()
  const todo = []
  for (let i = rows.length - 1; i >= 0 && todo.length < limit; i -= 1) {
    const row = rows[i]
    const id = String(row.path || '') + '#' + String(row.line ?? i)
    if (done.has(id)) continue
    const text = [row.summary, row.conclusion, ...(row.heads || [])].filter(Boolean).join('。')
    if (text.trim().length < 20) {
      done.add(id)
      continue
    }
    todo.push({ id, text })
  }
  if (!todo.length) return { ok: true, scanned: 0, added: 0, note: '没有新条目要抽' }

  const existing = new Set(readJsonl(CAUSAL_FILE).map((e) => keyOf(e.cause || '', e.effect || '')))
  const added = []
  let failed = 0
  for (const item of todo) {
    const pairs = await askModel(item.text)
    if (pairs === null) {
      failed += 1
      continue // 模型不通，下次再抽
    }
    for (const p of pairs) {
      const cause = String(p?.cause || '').trim().slice(0, 200)
      const effect = String(p?.effect || '').trim().slice(0, 200)
      if (cause.length < 4 || effect.length < 4) continue
      if (isJsonShard(cause) || isJsonShard(effect)) continue
      // 质量闸（2026-12-08）：模型也会吐代码/路径/时间戳残片，写之前拦住
      const gate = qualityGate(cause, effect)
      if (!gate.ok) continue
      const k = keyOf(cause, effect)
      if (existing.has(k)) continue
      existing.add(k)
      const who = guessWho(cause) || guessWho(effect)
      const what = guessWhat(cause) || guessWhat(effect)
      // 2026-12-08：模型抽出来的边也要带判据和原文快照。
      // 靠 cause/effect 里有因果词判 rel（模型不会再给），判不出就记 unknown，别硬猜成因果。
      const relInfo = judgeRel(`${cause} ${effect}`, item.text, cause, effect)
      added.push({
        id: `e-auto-${k}`,
        ts: new Date().toISOString(),
        cause,
        effect,
        tags: [],
        source: item.id,
        by: 'night-causal',
        ...(who ? { who } : {}),
        ...(what ? { what } : {}),
        ...(relInfo.rel ? { rel: relInfo.rel } : {}),
        ...(relInfo.connective ? { connective: relInfo.connective } : {}),
        ...(relInfo.quote ? { quote: relInfo.quote } : {}),
      })
    }
    done.add(item.id)
    if (added.length >= 200) break
  }
  if (added.length) {
    try {
      fs.mkdirSync(INDEX_DIR, { recursive: true })
      fs.appendFileSync(CAUSAL_FILE, added.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    } catch (e) {
      return { ok: false, error: `写 causal.jsonl 失败：${e?.message ?? e}`, added: 0 }
    }
  }
  saveDone(done)
  return { ok: true, scanned: todo.length, added: added.length, failed, model: GEN_MODEL }
}
