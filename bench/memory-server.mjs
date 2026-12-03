#!/usr/bin/env node
// bench/memory-server.mjs —— 记忆评测适配层（2026-12-03 加）
//
// 给 benchmark 的 System 适配器用：常驻子进程，stdin 读一行一条 JSON 命令，
// stdout 回一行一条 JSON。命令：
//   {"cmd":"ingest","turn":{turn,time,user,assistant}}      一轮一轮喂历史
//   {"cmd":"retrieve","question":...,"now":...,"cutoff":...}  返回 {prompt, used_turns}
//   {"cmd":"mark"} -> {"token":<已喂轮数>}
//   {"cmd":"rewind","token":n} -> 丢掉 n 之后的内容
//   {"cmd":"reset"} -> 清空
//
// 检索策略：分块（4 轮/块）做关键词混合打分：
//   问句分词命中块内文本 + 时间接近 now 的块加权 + 含专名/数字的块加权。
// 全部本地算，不调模型；答案的记忆文本由这个服务产出。
import fs from 'node:fs'
import path from 'node:path'

// 接 soul-seed 的检索扩展（词团扩展 + 多召回触发）；拿不到就退回本地词表
let expandQueryFn = null
let needsMoreRe = null
try {
  const mod = await import('../lib/rag.mjs')
  if (typeof mod.expandQuery === 'function') expandQueryFn = mod.expandQuery
  if (mod.NEEDS_MORE instanceof RegExp) needsMoreRe = mod.NEEDS_MORE
} catch {}

// 因果边（ingest 时规则抽）：{ cause, effect, turn }
let causalEdges = []

const HIST = process.env.BENCH_HISTORY_FILE || path.join(process.cwd(), 'bench', 'history.jsonl')
const BLOCK = Number(process.env.BENCH_BLOCK_TURNS || 4)
const TOPK = Number(process.env.BENCH_TOPK || 8)
const MAXPROMPT = Number(process.env.BENCH_MAX_PROMPT_CHARS || 4000)

/** 历史：内存数组，ingest 增量追加，也落盘一份便于调试 */
let turns = []
try {
  if (fs.existsSync(HIST)) {
    turns = fs.readFileSync(HIST, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
  }
} catch {}

function persist() {
  try {
    fs.mkdirSync(path.dirname(HIST), { recursive: true })
    fs.writeFileSync(HIST, turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : ''), 'utf8')
  } catch {}
}

/** 极简中文分词：二元组 + 数字/拉丁词 + 单字（低频兜底） */
function tokens(s) {
  const out = new Set()
  const text = String(s || '')
  for (const m of text.matchAll(/[a-zA-Z0-9_.-]{2,}/g)) out.add(m[0].toLowerCase())
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const w = m[0]
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2))
  }
  return out
}

function parseTime(t) {
  const ms = Date.parse(String(t || ''))
  return Number.isFinite(ms) ? ms : null
}

function buildBlocks() {
  const blocks = []
  for (let i = 0; i < turns.length; i += BLOCK) {
    const group = turns.slice(i, i + BLOCK)
    if (!group.length) continue
    const text = group
      .map((t) => `[${t.turn}] 用户：${t.user}\n[${t.turn}] 助手：${t.assistant}`)
      .join('\n')
    blocks.push({
      start: group[0].turn,
      end: group[group.length - 1].turn,
      text,
      toks: tokens(text),
      time: parseTime(group[group.length - 1].time),
    })
  }
  return blocks
}

function retrieve(question, nowIso, cutoff) {
  const qToks = tokens(question)
  const nowMs = parseTime(nowIso) ?? Date.now()
  // 把题目的「现在」同步给进程环境：将来这段检索换成完整 soul-seed 检索时，
  // lib/rag.mjs 的 90 天窗口会读 SOUL_RAG_NOW，而不是真实时钟。
  if (parseTime(nowIso)) process.env.SOUL_RAG_NOW = String(parseTime(nowIso))
  const blocks = buildBlocks().filter((b) => (cutoff == null ? true : b.end <= cutoff))
  if (!blocks.length) return { prompt: '', used_turns: [] }
  // idf：在块间统计
  const df = new Map()
  for (const b of blocks) for (const tk of b.toks) df.set(tk, (df.get(tk) || 0) + 1)
  const N = blocks.length
  const idf = (tk) => Math.log(1 + N / (1 + (df.get(tk) || 0)))
  // 接 soul-seed 的词团扩展 + 多召回触发（NEEDS_MORE）
  const qt = expandQueryFn ? expandQueryFn(question, new Set(qToks)) : qToks
  const wantMore = needsMoreRe ? needsMoreRe.test(String(question)) : false
  // 问句里的 2–4 字词（去掉高频虚词）——专名、人名、店名大多落在这里
  const STOP = new Set(['什么', '怎么', '是不', '不是', '这个', '那个', '一下', '可以', '我们', '你们', '他们', '知道', '记得', '时候', '现在', '最近', '一个', '没有', '就是', '因为', '所以', '要不要', '是不是'])
  const qPhrases = [...String(question).matchAll(/[\u4e00-\u9fff]{2,4}/g)].map((m) => m[0]).filter((w) => !STOP.has(w))
  // 聚合题（几次/哪些/一共）要多给块；时间题要把带日期/约定的块往前排
  const AGG = /(几次|多少次|几个|几条|哪些|一共|都买|都说过|都有)/
  const TIME_Q = /(今天|明天|后天|下周|周[一二三四五六日天]|几号|月底|到期|多久|什么时候|几天)/
  const topK = AGG.test(question) || wantMore ? TOPK * 2 : TOPK
  const qDigits = /[0-9]/.test(question)
  const scored = blocks.map((b) => {
    let hit = 0
    for (const tk of qt) if (b.toks.has(tk)) hit += idf(tk) * (/^[a-z0-9_.-]{2,}$/.test(tk) ? 2 : 1)
    let s = hit / Math.sqrt(Math.max(1, qt.size))
    // 专名精确匹配：问句里的词在块里出现几次加多少分（上限防刷）
    let phrase = 0
    for (const ph of qPhrases) {
      if (!b.text.includes(ph)) continue
      phrase += Math.min(2, b.text.split(ph).length - 1)
    }
    s += phrase * 0.2
    // 时间近的块略加权（越接近 now 越高），但衰减很缓
    if (b.time && nowMs) {
      const days = Math.max(0, (nowMs - b.time) / 86400000)
      s *= 1 + 0.6 / (1 + days / 30)
    }
    // 问句里带数字、块里也带数字的加分
    if (qDigits && /[0-9]/.test(b.text)) s *= 1.1
    // 时间问句：块里带日期/星期/约定词，往前排
    if (TIME_Q.test(question) && /(今天|明天|后天|下周|周[一二三四五六日天]|号|月底|到期|约定|说好|提醒)/.test(b.text)) s *= 1.3
    // 因果边：问句提到「果」或「因」，对应块加分
    for (const e of causalEdges) {
      if (typeof e.turn === 'number' && b.end < e.turn) continue
      const qs = String(question)
      if (e.effect && qs.includes(e.effect.slice(0, 5))) s += 0.12
      if (e.cause && qs.includes(e.cause.slice(0, 5))) s += 0.08
    }
    return { b, s }
  })
  scored.sort((a, b) => b.s - a.s)
  // 稀有词直查（soul-seed rag 的思路）：全历史只出现几处的词，含它的块直接进候选
  const rareToks = [...qt].filter((tk) => {
    const d = df.get(tk) || 0
    return d > 0 && d <= Math.max(8, Math.ceil(N * 0.05)) && tk.length >= 2
  })
  const rareBlocks = []
  if (rareToks.length) {
    for (const b of blocks) {
      for (const tk of rareToks) {
        if (b.toks.has(tk)) {
          rareBlocks.push(b)
          break
        }
      }
    }
  }
  // 选块：先按分数取 topK，再把最后两块（最近 6 轮左右）保底补进来
  const chosen = []
  const seenEnd = new Set()
  for (const { b } of scored.slice(0, topK)) {
    if (seenEnd.has(b.end)) continue
    seenEnd.add(b.end)
    chosen.push(b)
  }
  for (const b of blocks.slice(-2)) {
    if (!seenEnd.has(b.end)) {
      seenEnd.add(b.end)
      chosen.push(b)
    }
  }
  // 稀有词块强制进候选（防止向量/关键词都漏掉专名）
  for (const b of rareBlocks) {
    if (seenEnd.has(b.end)) continue
    seenEnd.add(b.end)
    chosen.push(b)
  }
  chosen.sort((a, b) => a.start - b.start)
  const used = chosen.map((b) => b.end)
  const parts = chosen.map((b) => `【第 ${b.start}–${b.end} 轮】\n${b.text.slice(0, 1200)}`)
  const body = parts.join('\n\n')
  const prompt = `以下是你记得的对话片段（按时间顺序）：\n\n${body.slice(0, MAXPROMPT)}`
  return { prompt, used_turns: used }
}

function handle(msg) {
  const cmd = String(msg.cmd || '')
  if (cmd === 'ingest' && msg.turn) {
    turns.push(msg.turn)
    // 因果边：规则抽「因为…所以/导致/于是…」这种句子，检索时带上相关块
    const text = `${msg.turn.user || ''} ${msg.turn.assistant || ''}`
    for (const m of text.matchAll(/(?:因为|由于)([^，。；！？]{2,40}?)(?:所以|就|才|导致|于是)([^，。；！？]{2,40})/g)) {
      causalEdges.push({ cause: m[1], effect: m[2], turn: Number(msg.turn.turn) || 0 })
    }
    persist()
    return { ok: true, n: turns.length }
  }
  if (cmd === 'retrieve') {
    const r = retrieve(String(msg.question || ''), msg.now, msg.cutoff)
    return { ok: true, ...r }
  }
  if (cmd === 'mark') return { ok: true, token: turns.length }
  if (cmd === 'rewind') {
    const tok = Number(msg.token)
    if (Number.isInteger(tok) && tok >= 0 && tok < turns.length) turns = turns.slice(0, tok)
    causalEdges = causalEdges.filter((e) => (e.turn || 0) <= tok)
    persist()
    return { ok: true, n: turns.length }
  }
  if (cmd === 'reset') {
    turns = []
    causalEdges = []
    persist()
    return { ok: true, n: 0 }
  }
  if (cmd === 'stats') return { ok: true, n: turns.length }
  return { ok: false, error: `不认识的 cmd：${cmd}` }
}

// 每行一条命令，回一行 JSON
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    try {
      const out = handle(JSON.parse(line))
      process.stdout.write(JSON.stringify(out) + '\n')
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message || e) }) + '\n')
    }
  }
})
