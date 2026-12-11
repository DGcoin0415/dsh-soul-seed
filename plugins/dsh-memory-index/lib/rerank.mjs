/**
 * rerank.mjs —— 交叉编码精排 + 弱证据弃答（2026-12-08，借鉴「棱镜」插件的 rerank / denyGuard）
 *
 * 两个能力：
 *  1) rerank：对「问句 ↔ 命中」逐对打分，不只靠词面重合。
 *     本地实现两条路：① Ollama rerank 端点（若可用）② 词面+位置+长度启发式（永远可用、0 依赖）。
 *     heuristic 分不是「相似度」，只用于把「字面重合多、位置靠前、长度合适」的排上来。
 *  2) denyGuard：弱证据弃答判定——证据太弱时明确说「没把握」，不许用一句「没记清」覆盖整题。
 *
 * 纯本地、不联网（Ollama 走 127.0.0.1）。失败一律退回启发式，不影响检索可用性。
 */
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434'
const RERANK_MODEL = process.env.DSH_RERANK_MODEL || ''

/** 中文二元组 + 英文词，和 hybrid.tokenize 保持一致的取词口径（但这里不看 IDF）。 */
function grams(text) {
  const s = String(text || '').toLowerCase()
  const out = new Set()
  for (const m of s.matchAll(/[\u4e00-\u9fa5]+/g)) {
    const run = m[0]
    if (run.length === 1) out.add(run)
    for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2))
  }
  for (const m of s.matchAll(/[a-z0-9][a-z0-9._-]*/g)) out.add(m[0])
  return out
}

/**
 * 启发式精排分（0–1）。四项：bigram 覆盖率、bigram Jaccard、汉字单字重合（补「搬家/搬到」这类错位）、位置。
 * 明确不是语义相似度，只用于相对排序。
 */
export function heuristicScore(query, text) {
  const q = grams(query)
  const d = grams(text)
  if (!q.size || !d.size) return 0
  let inter = 0
  for (const g of q) if (d.has(g)) inter += 1
  const cover = inter / q.size
  const jacc = inter / (q.size + d.size - inter || 1)
  // 单字重合：bigram 对不上但字对得上时给一点基础分（中文里「搬家」vs「搬到」这种）
  const qs = String(query || '').toLowerCase()
  const ds = String(text || '').toLowerCase()
  const qChars = new Set([...qs].filter((c) => /[\u4e00-\u9fa5]/.test(c)))
  const charHit = qChars.size ? [...qChars].filter((c) => ds.includes(c)).length / qChars.size : 0
  // 位置：命中的词越靠前越好
  const s = String(text || '')
  const first = [...q].map((g) => s.toLowerCase().indexOf(g)).filter((i) => i >= 0)
  const posBoost = first.length ? 1 - Math.min(1, Math.min(...first) / Math.max(40, s.length)) : 0
  // 长度：太短没信息、太长是噪声
  const len = s.length
  const lenPenalty = len < 8 ? 0.5 : len > 600 ? 0.75 : 1
  const raw = 0.42 * cover + 0.2 * jacc + 0.23 * charHit + 0.15 * posBoost
  return Math.max(0, Math.min(1, raw * lenPenalty))
}

/** 尝试 Ollama 的 rerank（模型存在才用）；不可用返回 null，调用方退启发式。 */
export async function ollamaRerank(query, candidates, { timeoutMs = 4000 } = {}) {
  if (!RERANK_MODEL) return null
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: RERANK_MODEL, input: [query, ...candidates.map((c) => String(c.text || ''))] }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return null
    const j = await res.json()
    const vecs = j?.embeddings
    if (!Array.isArray(vecs) || vecs.length !== candidates.length + 1) return null
    const cos = (a, b) => {
      let dot = 0
      let na = 0
      let nb = 0
      for (let i = 0; i < a.length; i += 1) {
        dot += a[i] * b[i]
        na += a[i] * a[i]
        nb += b[i] * b[i]
      }
      return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
    }
    const qv = vecs[0]
    return candidates.map((c, i) => ({ ...c, rerank: cos(qv, vecs[i + 1]) }))
  } catch {
    return null
  }
}

/**
 * 精排入口：优先 Ollama，失败退启发式。返回按分降序的新数组（不修改入参）。
 * @param {string} query
 * @param {Array<{text:string}>} candidates
 */
export async function rerank(query, candidates, { useOllama = true } = {}) {
  const list = Array.isArray(candidates) ? candidates : []
  if (!list.length) return []
  if (useOllama) {
    const viaOllama = await ollamaRerank(query, list)
    if (viaOllama) {
      return [...viaOllama].sort((a, b) => (Number(b.rerank) || 0) - (Number(a.rerank) || 0)).map((c) => ({ ...c, rerankSource: 'ollama' }))
    }
  }
  return list
    .map((c) => ({ ...c, rerank: heuristicScore(query, c.text), rerankSource: 'heuristic' }))
    .sort((a, b) => b.rerank - a.rerank)
}

/**
 * 弱证据弃答：给精排后的候选，判断「够不够答」。
 * 返回 { answerable, reason, best, strongCount }。
 * 口径（保守）：最高分 < minBest 且强命中数 < minStrong → 不可答。
 */
export function denyGuard(items, { minBest = 0.28, minStrong = 0.42, minStrongCount = 2 } = {}) {
  const list = Array.isArray(items) ? items : []
  if (!list.length) return { answerable: false, reason: '一条候选都没有', best: 0, strongCount: 0 }
  const scores = list.map((i) => Number(i.rerank) || 0)
  const best = Math.max(...scores)
  const strongCount = scores.filter((s) => s >= minStrong).length
  if (best < minBest) return { answerable: false, reason: `最高分 ${best.toFixed(2)} 低于 ${minBest}`, best, strongCount }
  if (best < minStrong && strongCount < minStrongCount) {
    return { answerable: false, reason: `没有强命中（最高 ${best.toFixed(2)}，强 ${strongCount} 条）`, best, strongCount }
  }
  return { answerable: true, reason: `最高 ${best.toFixed(2)}，强命中 ${strongCount} 条`, best, strongCount }
}
