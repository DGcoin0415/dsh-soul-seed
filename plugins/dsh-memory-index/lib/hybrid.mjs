/**
 * 混合检索（2026-12-05 master 定）：BM25 + 稠密向量 RRF 融合 + 确定性后处理
 *
 * 纯本地、不调模型（向量那一路由调用方给），负责：
 *  1) tokenize：中文二元组 + 英文/数字单词
 *  2) bm25Rank：给一组文本按 BM25 打分
 *  3) rrfFuse：把「语义命中」「关键词命中」两路按排名融合（RRF，k=60）
 *  4) stateFilter：旧状态降权/剔除（superseded、invalidAt 过期、lastVerified 太旧）
 *  5) stitchContext：多轮拼接（关键字命中给相邻行上下文）
 *  6) prune：去重 + 截断
 */
import fs from 'node:fs'
import path from 'node:path'

const K1 = 1.2
const B = 0.75
const RRF_K = 60

export function tokenize(text) {
  const s = String(text || '').toLowerCase()
  const out = []
  for (const m of s.matchAll(/[\u4e00-\u9fa5]+/g)) {
    const run = m[0]
    if (run.length === 1) out.push(run)
    for (let i = 0; i < run.length - 1; i += 1) out.push(run.slice(i, i + 2))
  }
  for (const m of s.matchAll(/[a-z0-9][a-z0-9._-]*/g)) out.push(m[0])
  return out
}

/** BM25 打分：docs=[{text}] → [{index, score}] 按分降序。 */
export function bm25Rank(query, docs, { k1 = K1, b = B } = {}) {
  const qTokens = [...new Set(tokenize(query))]
  if (!qTokens.length || !docs.length) return []
  const docToks = docs.map((d) => tokenize(d.text || d))
  const N = docs.length
  const avgdl = docToks.reduce((s, t) => s + t.length, 0) / N || 1
  const df = new Map()
  docToks.forEach((toks) => {
    const seen = new Set(toks)
    for (const t of qTokens) if (seen.has(t)) df.set(t, (df.get(t) || 0) + 1)
  })
  const out = []
  for (let i = 0; i < docs.length; i += 1) {
    const toks = docToks[i]
    const tf = new Map()
    for (const t of toks) if (qTokens.includes(t)) tf.set(t, (tf.get(t) || 0) + 1)
    let score = 0
    for (const [t, f] of tf) {
      const n = df.get(t) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * toks.length) / avgdl)))
    }
    if (score > 0) out.push({ index: i, score })
  }
  out.sort((a, b2) => b2.score - a.score)
  return out
}

/** 文本归一化 key：去空白/标点，取前 80 字，用来去重和融合对齐。 */
export function textKey(text) {
  return String(text || '').replace(/[\s，。；：、！？,.;:!?（）()【】[\]"'“”‘’]/g, '').slice(0, 80)
}

/**
 * RRF 融合：lists = [{ source, hits: [{key, text, ...}] }]
 * 同一 key 在多个列表出现，分数累加 1/(k+rank)。
 */
export function rrfFuse(lists, { k = RRF_K } = {}) {
  const map = new Map()
  for (const { source, hits } of lists) {
    (hits || []).forEach((h, i) => {
      const key = h.key || textKey(h.text)
      if (!key) return
      const cur = map.get(key) || { key, text: h.text, sources: new Set(), rrf: 0, bestRank: Infinity, meta: h.meta || h }
      cur.rrf += 1 / (k + i + 1)
      cur.sources.add(source)
      cur.bestRank = Math.min(cur.bestRank, i)
      if (!cur.meta) cur.meta = h.meta || h
      // 保留信息更全的那条
      if (!cur.text || (h.text && String(h.text).length > String(cur.text).length)) {
        cur.text = h.text
        cur.meta = h.meta || h
      }
      map.set(key, cur)
    })
  }
  return [...map.values()].sort((a, b) => b.rrf - a.rrf || a.bestRank - b.bestRank)
}

const OLD_STATUS = /superseded|retired|deprecated|old|过期|已废|作废/i

/** 旧状态过滤：明显过期的直接剔除；有更新时间的老条目降权（乘 0.6）。 */
export function stateFilter(items, { now = Date.now(), staleDays = 90 } = {}) {
  const out = []
  for (const it of items) {
    const m = it.meta || {}
    const status = String(m.status || it.status || '')
    if (OLD_STATUS.test(status)) continue
    if (m.invalidAt && Date.parse(m.invalidAt) <= now) continue
    if (m.supersededBy) continue
    let factor = 1
    const at = Date.parse(m.updatedAt || m.at || m.ts || '')
    if (Number.isFinite(at) && now - at > staleDays * 86400_000) factor = 0.6
    out.push({ ...it, stateFactor: factor })
  }
  return out
}

/** 多轮拼接：给带 file+line 的命中补相邻行（±1），拼成一段上下文。 */
export function stitchContext(hit, { radius = 1, base = '' } = {}) {
  try {
    const raw = hit.meta?.file
    const line = Number(hit.meta?.line)
    if (!raw || !Number.isFinite(line)) return hit
    let abs = raw
    if (!fs.existsSync(abs) && base) abs = path.join(base, raw)
    if (!fs.existsSync(abs)) return hit
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/)
    const from = Math.max(0, line - 1 - radius)
    const to = Math.min(lines.length, line + radius)
    return { ...hit, context: lines.slice(from, to).map((l) => l.trim()).filter(Boolean).join(' / ').slice(0, 300) }
  } catch {
    return hit
  }
}

/** 剪枝：按 key 去重、应用旧状态降权、截断。 */
export function pruneFused(items, { limit = 6, now = Date.now() } = {}) {
  const filtered = stateFilter(items, { now })
  filtered.sort((a, b) => (b.rrf * (b.stateFactor ?? 1)) - (a.rrf * (a.stateFactor ?? 1)))
  return filtered.slice(0, Math.max(1, limit))
}
