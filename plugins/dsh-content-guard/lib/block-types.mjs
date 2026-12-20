/**
 * 块类型哨兵（2026-12-14 master 定）
 *
 * 干什么：
 *   每次送模型前扫一遍 messages 里所有 content 块的 `type`，
 *   跟「已确认见过」的白名单比：
 *     - 出现没见过的类型 → 记下来（首次时间 + 次数），算「新块」
 *     - 同一新类型越攒越多（>= HOT_COUNT 次）且距上次报告超过 HOT_GAP_MS → 算「要跟 master 说」
 *   目的：DSH 以后若加了新的块标签（不止 tool/system），咱的压缩是按 type 分支的，
 *   不认识就会当纯文本压、可能压坏结构。先在**入口**把新类型揪出来，别等压坏了才发现。
 *
 * 只读不改：本模块只看不改 messages，纯统计。
 * 容错：任何异常都不抛给调用方（返回空结果），绝不影响主流程。
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/** 已确认见过的块类型（其余一律当「新」）。2026-12-14 按实际日志确认。 */
export const KNOWN_TYPES = Object.freeze([
  'text',
  'tool-call',
  'tool-result',
  'tool-call-result',
  'tool-addition',
  'tool-removal',
  'image',
  'reasoning',
])

export const HOT_COUNT = 20 // 攒到 20 次就算「变多了」
export const HOT_GAP_MS = 6 * 60 * 60 * 1000 // 同一类型 6 小时内只提醒一次

export function isKnown(type) {
  return KNOWN_TYPES.includes(String(type || ''))
}

/**
 * 扫一遍 messages，返回 { counts: {type: n}, unknown: [type...] }。
 * 只认 content 是数组的；字符串/其它一律跳过（那是 content-guard 另一条线管的）。
 */
export function scanTypes(messages) {
  const counts = {}
  if (!Array.isArray(messages)) return { counts, unknown: [] }
  for (const m of messages) {
    const c = m && m.content
    if (!Array.isArray(c)) continue
    for (const b of c) {
      const t = b && typeof b === 'object' ? b.type : null
      if (!t) continue
      const k = String(t)
      counts[k] = (counts[k] || 0) + 1
    }
  }
  const unknown = Object.keys(counts).filter((t) => !isKnown(t))
  return { counts, unknown }
}

export function emptyState() {
  return { version: 1, types: {} }
}

export function readState(file) {
  try {
    const raw = readFileSync(file, 'utf8')
    const j = JSON.parse(raw)
    if (j && typeof j === 'object' && j.types && typeof j.types === 'object') return j
  } catch {
    /* 文件不在/坏了 → 当空账本，不报错 */
  }
  return emptyState()
}

export function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, file)
}

/**
 * 记一次扫描结果，落盘，并算出「新出现的」和「变多了要说的」。
 * @param {any} messages
 * @param {{ file: string, now?: number }} opts
 * @returns {{ isNew: string[], hot: Array<{type:string,count:number}>, counts: Record<string, number> }}
 */
export function recordTypes(messages, opts = {}) {
  const out = { isNew: [], hot: [], counts: {} }
  try {
    const file = opts.file
    if (!file) return out
    const now = Number(opts.now) || Date.now()
    const { counts, unknown } = scanTypes(messages)
    out.counts = counts
    if (!Object.keys(counts).length) return out

    const state = readState(file)
    for (const [t, n] of Object.entries(counts)) {
      const cur = state.types[t] || { firstSeen: now, count: 0 }
      if (!state.types[t]) out.isNew.push(t)
      cur.count = Number(cur.count || 0) + n
      // 一次请求里出现了多少块（「变多了」按这个判，不按累计——每轮都扫全史，累计会虚高）
      cur.maxPerScan = Math.max(Number(cur.maxPerScan || 0), n)
      cur.scans = Number(cur.scans || 0) + 1
      cur.lastSeen = now
      if (!cur.reportedAt) cur.reportedAt = 0
      state.types[t] = cur
    }
    for (const t of unknown) {
      const cur = state.types[t]
      if (!cur) continue
      if (Number(cur.maxPerScan || 0) >= HOT_COUNT && now - Number(cur.reportedAt || 0) >= HOT_GAP_MS) {
        cur.reportedAt = now
        out.hot.push({ type: t, count: Number(cur.maxPerScan || 0) })
      }
    }
    writeState(file, state)
  } catch {
    /* 统计失败绝不影响主流程 */
  }
  return out
}

/**
 * 给事实表用：把「新块类型」和「变多了的」拼成几行文字（没有就返回 []）。
 * @param {string} file
 * @param {{ now?: number }} [opts]
 */
export function describeTypes(file, opts = {}) {
  const lines = []
  try {
    const state = readState(file)
    const now = Number(opts.now) || Date.now()
    for (const [t, v] of Object.entries(state.types || {})) {
      if (isKnown(t)) continue
      const n = Number(v && v.count) || 0
      const first = Number(v && v.firstSeen) || 0
      const days = first ? Math.max(0, Math.round((now - first) / 86400000)) : 0
      const since = first ? new Date(first).toISOString().slice(5, 16).replace('T', ' ') : '?'
      if (n >= HOT_COUNT) lines.push(`新块类型「${t}」已出现 ${n} 次（首次 ${since}），该看要不要给它写压缩规则`)
      else lines.push(`新块类型「${t}」${n} 次（首次 ${since}${days ? `，${days} 天前` : ''}）`)
    }
  } catch {
    /* 读不出来就当没有 */
  }
  return lines
}
