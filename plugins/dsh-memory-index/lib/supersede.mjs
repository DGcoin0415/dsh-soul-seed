/**
 * supersede.mjs —— 边的有效期（2026-12-08）
 *
 * 学 graphiti 的双时态：一条事实有「从何时为真」和「何时失效」。
 * 冲突时**不删旧边，只标 invalidAt**，这样历史能追溯、能答「当时是怎么记的」。
 *
 * 判「冲突」的规则（保守，宁可不标也不误标）：
 *   ① 同一个主语 + 同一个属性，值不同
 *      例：「住址是南昌」「住址是北京」→ 前一条标失效
 *   ② 同一个事件状态，前后相反
 *      例：「翻身已完成」「翻身还没做」→ 按时间，晚的为准
 *
 * 用法：
 *   node supersede.mjs --dry     看会标哪些，不写
 *   node supersede.mjs           真标（自动备份）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INDEX = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const FILE = process.env.DSH_MEMORY_INDEX_CAUSAL || path.join(INDEX, 'causal.jsonl')

/** 属性类词：出现这些，说明在讲「某个东西是什么」 */
const ATTR_WORDS = /(是|为|叫|位于|住在|在|等于|有|没有|成为|变成)/
/** 状态相反的词对。
 *  2026-12-08 踩过：一开始拿孤立的「成功/失败」判互斥，结果「推送成功」和「自检失败」
 *  这两件毫不相干的事被判成冲突，一口气误标了 18 条边（已全量还原）。
 *  教训：**互斥词必须能指向同一件事**。做法：除了词对，还要求「主语部分重合」——
 *  两句里除互斥词外，至少有一个 ≥2 字的公共片段。 */
const OPPOSITE = [
  ['已完成', '还没做'],
  ['已完成', '未完成'],
  ['做完了', '没做完'],
  ['有电', '没电'],
  ['开着', '关着'],
  ['生效了', '没生效'],
  ['生成了', '没生成'],
  ['存在', '不存在'],
]

/** 两句除了互斥词，还有没有共同主语（≥2 字公共片段） */
function sharesSubject(a, b, dropWords) {
  let x = String(a)
  let y = String(b)
  for (const w of dropWords) {
    if (w) {
      x = x.split(w).join('□')
      y = y.split(w).join('□')
    }
  }
  // 取较短的片段集，找 2 字以上重叠
  const grams = new Set()
  for (const run of x.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i + 2 <= run.length; i += 1) grams.add(run.slice(i, i + 2))
  }
  for (const run of y.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i + 2 <= run.length; i += 1) if (grams.has(run.slice(i, i + 2))) return true
  }
  return false
}

function readJsonl(f) {
  try {
    return fs
      .readFileSync(f, 'utf8')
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

/** 抽「主语 + 值」：把 effect 拆成 (subject, value)。拆不出返回 null。 */
export function parseAttribute(text) {
  const t = String(text || '').trim()
  if (!t || !ATTR_WORDS.test(t)) return null
  // 「X 是 Y」「X 为 Y」「X 住在 Y」
  const m = t.match(/^(.{2,30}?)\s*(?:是|=|为|住在|叫|位于|等于)\s*(.{1,40})$/)
  if (m) return { subject: m[1].trim(), value: m[2].trim() }
  return null
}

/**
 * 找冲突对：同主语、不同值。
 * @returns {Array<{old, newer, subject, reason}>}
 */
export function findConflicts(edges) {
  const list = (Array.isArray(edges) ? edges : []).filter((e) => e && !e.invalidAt && !e.derived)
  const groups = new Map() // subject → [条目]
  for (const e of list) {
    const a = parseAttribute(e.effect) || parseAttribute(e.cause)
    if (!a) continue
    if (!groups.has(a.subject)) groups.set(a.subject, [])
    groups.get(a.subject).push({ edge: e, value: a.value })
  }
  const out = []
  for (const [subject, items] of groups) {
    if (items.length < 2) continue
    // 按时间排，晚的为准
    const sorted = items.slice().sort((x, y) => String(x.edge.ts || '').localeCompare(String(y.edge.ts || '')))
    const last = sorted[sorted.length - 1]
    for (const it of sorted.slice(0, -1)) {
      if (it.value === last.value) continue // 值一样不算冲突
      out.push({
        subject,
        old: it.edge,
        newer: last.edge,
        reason: `同一「${subject}」先后记为「${it.value}」和「${last.value}」`,
      })
    }
  }
  // 状态相反的（要求两句除互斥词外还有共同主语，避免「推送成功」vs「自检失败」这种误判）
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = `${list[i].cause || ''} ${list[i].effect || ''}`
      const b = `${list[j].cause || ''} ${list[j].effect || ''}`
      for (const [x, y] of OPPOSITE) {
        const aHasX = a.includes(x) && !a.includes(y)
        const bHasY = b.includes(y) && !b.includes(x)
        const aHasY = a.includes(y) && !a.includes(x)
        const bHasX = b.includes(x) && !b.includes(y)
        if (!((aHasX && bHasY) || (aHasY && bHasX))) continue
        // 关键闸：两句必须有共同主语（去掉互斥词后还剩 2 字重叠）
        if (!sharesSubject(a, b, [x, y])) continue
        const [older, newer] = String(list[i].ts || '') <= String(list[j].ts || '') ? [list[i], list[j]] : [list[j], list[i]]
        if (older.id === newer.id) continue
        out.push({ subject: '(状态相反)', old: older, newer: newer, reason: `同一件事「${x}」与「${y}」互斥` })
      }
    }
  }
  return out
}

/** 给旧边打 invalidAt（只改内存对象） */
export function applyInvalidation(conflicts, { reason = true } = {}) {
  let n = 0
  const when = new Date().toISOString()
  for (const c of conflicts) {
    if (!c.old || c.old.invalidAt) continue
    c.old.invalidAt = when
    if (reason) c.old.invalidReason = c.reason
    if (c.newer?.id) c.old.supersededBy = c.newer.id
    n += 1
  }
  return n
}

export function saveEdges(edges, file = FILE) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, edges.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

export { readJsonl, FILE }
