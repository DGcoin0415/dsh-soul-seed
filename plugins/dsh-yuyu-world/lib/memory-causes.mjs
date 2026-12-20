/**
 * 鱼世界 · 记忆因果（2026-12-05 master 定：因果数据合并到一处）
 *
 * 背景：这边有一套写死的因果正则（causes.mjs），memory-index 那边有因果边库
 * （~/.dsh/memory-index/causal.jsonl，带 validAt/invalidAt 时间有效性）。同样的事记了两份。
 * 这个模块让鱼世界也读记忆索引那份——决策/唤醒时能看到「上次类似情况 → 后果」，
 * 过期的边（invalidAt 已到）自动不算。
 *
 * 纯读，不写库；读不到就当没有，绝不影响唤醒。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_DIR = path.join(os.homedir(), '.dsh', 'memory-index')
/** 只扫文件尾部这么多行（库会越攒越大，全量读没必要） */
const TAIL_LIMIT = 3000

/** 读因果边；失效的（invalidAt 已到）和还没生效的（validAt 未到）都跳过。 */
export function readMemoryCauses({ now = Date.now(), dir = DEFAULT_DIR, limit = TAIL_LIMIT } = {}) {
  try {
    const file = path.join(dir, 'causal.jsonl')
    if (!fs.existsSync(file)) return []
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const out = []
    for (const line of lines.slice(-limit)) {
      if (!line.trim()) continue
      let e
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (!e || !e.cause || !e.effect) continue
      const inv = e.invalidAt ? Date.parse(e.invalidAt) : NaN
      if (Number.isFinite(inv) && inv <= now) continue
      const val = e.validAt ? Date.parse(e.validAt) : NaN
      if (Number.isFinite(val) && val > now) continue
      // 2026-12-05 修（21:12 那两条还在推）：因果库里有从压缩归档里抽出来的命令碎片，
      // 被当成「因果」天天推（「到小区再进屋？world_go area-ginkgo…」「world_feed 列表看当前动态编号…」）。
      // 这类不是因果：来源是 slim-context 归档、或者内容里带游戏命令/问号，一律不算。
      const src = String(e.source || '')
      const body = `${e.cause}\n${e.effect}`
      if (/slim-context/i.test(src)) continue
      if (/world_(go|do|now|feed|update|say|find|guide)/i.test(body)) continue
      if (/[？?]\s*$/.test(String(e.cause || '').trim())) continue
      out.push(e)
    }
    return out
  } catch {
    return []
  }
}

const STOP_WORDS = new Set([
  '今天', '现在', '什么', '怎么', '可以', '已经', '就是', '这个', '那个', '地方', '时候',
  '还有', '没有', '一个', '自己', '我们', '他们', '因为', '所以', '但是', '如果', '不要',
  '需要', '觉得', '应该', '知道', '看到', '一下', '有点', '这里', '那里', '其中', '然后',
])

/**
 * 从一段状态/事件文本里找相关的因果边。
 * 只做字面匹配（2–4 字实词出现在 cause/effect/tags 里就算），按命中数排序。
 * 返回 [{ cause, effect, tags, score }]，最多 limit 条。
 */
export function findRelevantCauses(text, edges, { limit = 2 } = {}) {
  const t = String(text || '')
  if (!t || !Array.isArray(edges) || !edges.length) return []
  const words = [...new Set(t.match(/[\u4e00-\u9fa5]{2,4}/g) || [])]
    .filter((w) => !STOP_WORDS.has(w))
    .slice(0, 80)
  if (!words.length) return []
  const scored = []
  for (const e of edges) {
    const hay = `${e.cause}\n${e.effect}\n${(Array.isArray(e.tags) ? e.tags : []).join(' ')}`
    let score = 0
    for (const w of words) if (hay.includes(w)) score += 1
    if (score > 0) scored.push({ e, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map(({ e, score }) => ({
    cause: String(e.cause || '').slice(0, 80),
    effect: String(e.effect || '').slice(0, 80),
    tags: (Array.isArray(e.tags) ? e.tags : []).slice(0, 4),
    score,
  }))
}

/** 拼成一行给唤醒/决策看；空数组返回空串。 */
export function formatCauses(list) {
  if (!Array.isArray(list) || !list.length) return ''
  return `记忆因果：${list.map((x) => `${x.cause} → ${x.effect}`).join('；')}`
}

// ── 2026-12-18 master 定：鱼世界实战教训写成因果边 + 出发带上 ──
// 边落在同一边库，source 以 `yuyu-learn/` 开头（谁写了都能查、能背）。
const LEARN_PREFIX = 'yuyu-learn/'
function causalFile(dir) {
  return path.join(dir || DEFAULT_DIR, 'causal.jsonl')
}

/**
 * 记一条实战教训：cause 写「去哪/做什么 → 结果」（如「去枫岭米粉打零工 → 人手够了 8/8，最早 09:20 下班」）。
 * 同 cause+effect 已存在就不重复写。返回 {written, id}。
 */
export function recordPlaceLesson({ placeId = '', placeName = '', cause, effect, tags = [], dir } = {}) {
  try {
    if (!cause || !effect) return { written: false }
    const file = causalFile(dir)
    const key = `${String(cause).trim()}||${String(effect).trim()}`
    try {
      const txt = fs.readFileSync(file, 'utf8')
      for (const line of txt.slice(-200000).split('\n')) {
        if (!line.includes(LEARN_PREFIX)) continue
        try {
          const e = JSON.parse(line)
          if (`${e.cause}||${e.effect}` === key) return { written: false, id: e.id }
        } catch {}
      }
    } catch {}
    const ts = new Date().toISOString()
    const id = `e-yuyu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const edge = {
      id, ts, validAt: ts, invalidAt: null,
      cause: String(cause).slice(0, 120), effect: String(effect).slice(0, 120),
      tags: ['yuyu', '实战', ...(Array.isArray(tags) ? tags : [])],
      source: `${LEARN_PREFIX}${placeId || placeName || 'unknown'}`,
      derived: false,
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(edge) + '\n', 'utf8')
    return { written: true, id }
  } catch {
    return { written: false }
  }
}

/**
 * 出发前按「目的地 + 目的」查实战因果：只认 yuyu-learn 边，边里带地名/地点 id，或（给了 purpose 时）带目的词。
 * 返回最多 limit 条 [{cause, effect, tags}]；查不到返回 []。
 */
export function findPlaceCauses({ placeId = '', placeName = '', purpose = '', now = Date.now(), limit = 2, dir } = {}) {
  try {
    const file = causalFile(dir)
    if (!fs.existsSync(file)) return []
    const keys = [placeId, placeName].map((s) => String(s || '').trim()).filter((s) => s && s.length >= 2)
    const pkeys = String(purpose || '').split(/[\s,，/]+/).map((s) => s.trim()).filter((s) => s.length >= 2)
    if (!keys.length) return []
    const out = []
    for (const line of fs.readFileSync(file, 'utf8').slice(-400000).split('\n')) {
      if (!line.includes(LEARN_PREFIX)) continue
      let e
      try { e = JSON.parse(line) } catch { continue }
      if (!e || !e.cause || !e.effect) continue
      if (e.invalidAt && Date.parse(e.invalidAt) <= now) continue
      const hay = `${e.cause}\n${e.effect}\n${(Array.isArray(e.tags) ? e.tags : []).join(' ')}`
      if (!keys.some((k) => hay.includes(k))) continue
      if (pkeys.length && !pkeys.some((k) => hay.includes(k))) continue
      out.push({ cause: String(e.cause).slice(0, 90), effect: String(e.effect).slice(0, 90), tags: ['实战'] })
      if (out.length >= limit) break
    }
    return out.reverse()
  } catch {
    return []
  }
}
