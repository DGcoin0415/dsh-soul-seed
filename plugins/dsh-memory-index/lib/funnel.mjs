/**
 * funnel.mjs —— 沙漏检索（2026-12-16，master 定）
 *
 * 参考论文：
 *   - HippoRAG 2：知识图谱 + Personalized PageRank 多跳加权 → 因果边扩展
 *   - A-MEM：写入新记忆时就自动挂链接/因果边，不等事后补 → autoLinkRecords
 *   - Memory in the Age of AI Agents 综述：显式记忆分层，不塞权重
 *
 * 三段：
 *   A 粗筛：词表扩词 + 因果边 tags/cause/effect 命中词作扩词与加权（matchCausalSeedTerms）
 *   B 精排：向量相似度 + 因果命中/邻接加分 + 失效/被取代降权（scoreCandidates）
 *   C 扩展：精排前几名作种子，沿因果边多跳（depth 1–2、衰减、PPR 式加权传播），
 *          把因/果上下游补进结果，标 via:'causal-hop'（causalExpand）
 *
 * 纯本地、纯函数；无因果边时所有函数都能优雅退化（返回空/原分）。
 */
import { tokenize } from './hybrid.mjs'

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

export function normTerm(s) {
  return String(s == null ? '' : s)
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

// 节点对齐用：去掉空白和标点，只看字面主体
export function normNode(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[\s，。；：、！？,.;:!?（）()【】\[\]"'“”‘’…—\-_/\\]+/g, '')
}

export function activeEdges(edges) {
  return (Array.isArray(edges) ? edges : []).filter((e) => e && !e.invalidAt)
}

function keywordHits(text, terms) {
  const low = normTerm(text)
  if (!low) return 0
  let hits = 0
  for (const t of terms || []) {
    const n = normTerm(t)
    if (n && low.includes(n)) hits += 1
  }
  return hits
}

/**
 * A 粗筛：用词表扩出来的词去命中因果边（tags/cause/effect），
 * 再拿命中边上的 tags 当额外扩词（交给关键词路），并返回命中的边作加权因子。
 */
export function matchCausalSeedTerms(edges, terms) {
  const list = activeEdges(edges)
  const ts = (Array.isArray(terms) ? terms : []).map(normTerm).filter(Boolean)
  const matched = []
  const extra = new Set()
  if (!list.length || !ts.length) return { matched, extraTerms: [] }
  for (const e of list) {
    const tags = (e.tags || []).map(normTerm).filter(Boolean)
    const hay = `${normTerm(e.cause)} ${normTerm(e.effect)} ${tags.join(' ')}`
    const hitTerms = ts.filter((t) => hay.includes(t))
    if (!hitTerms.length) continue
    let score = 0
    for (const t of hitTerms) score += tags.some((g) => g.includes(t) || t.includes(g)) ? 1.5 : 1
    matched.push({ edge: e, score: round3(score), hitTerms })
    for (const g of tags) if (g.length >= 2) extra.add(g)
  }
  matched.sort((a, b) => b.score - a.score)
  return { matched, extraTerms: [...extra].slice(0, 12) }
}

function edgeMatchesText(edge, textNorm) {
  const c = normNode(edge.cause)
  const d = normNode(edge.effect)
  if (c.length >= 2 && textNorm.includes(c)) return true
  if (d.length >= 2 && textNorm.includes(d)) return true
  const tags = (edge.tags || []).map(normNode).filter((t) => t.length >= 2)
  return tags.some((t) => textNorm.includes(t))
}

/** B 精排用：候选文本命中的活跃因果边（因果命中/邻接加分）。 */
export function causalBoostForText(text, edges) {
  const n = normNode(text)
  const ids = []
  if (!n) return { count: 0, edgeIds: ids }
  for (const e of activeEdges(edges)) {
    if (edgeMatchesText(e, n)) ids.push(String(e.id || `${e.cause}→${e.effect}`))
  }
  return { count: ids.length, edgeIds: ids }
}

/** B 精排用：候选文本命中的失效（invalidAt）因果边 —— 用来降权。 */
export function retiredPenaltyForText(text, edges) {
  const n = normNode(text)
  if (!n) return 0
  let count = 0
  for (const e of Array.isArray(edges) ? edges : []) {
    if (e && e.invalidAt && edgeMatchesText(e, n)) count += 1
  }
  return count
}

/**
 * B 精排：在候选集合里合成最终分。
 * candidates: [{ text, rrf?, rerank?, vecScore?, status?, meta? }]
 *   0.42 向量相似度 + 0.18 词表命中 + 0.25 因果命中/邻接 + 0.15 RRF 名次
 *   减去：失效边命中（每条 -0.1，封顶 -0.3）+ 旧值被取代（-0.2）
 * vecScore 为空（嵌入不通）时按 0 算，其余几路仍能排序。
 */
export function scoreCandidates(candidates, { edges = [], expanded = [] } = {}) {
  const active = activeEdges(edges)
  const retired = (Array.isArray(edges) ? edges : []).filter((e) => e && e.invalidAt)
  const list = Array.isArray(candidates) ? candidates : []
  let maxRrf = 0
  for (const c of list) maxRrf = Math.max(maxRrf, Number(c.rrf) || 0)
  const out = list.map((c) => {
    const text = String(c.text || '')
    const vec = Number.isFinite(c.vecScore) ? Math.max(0, Math.min(1, Number(c.vecScore))) : null
    const hits = keywordHits(text, expanded)
    const lex = expanded.length ? Math.min(1, hits / Math.min(4, expanded.length)) : 0
    const cb = causalBoostForText(text, active)
    const causal = Math.min(1, cb.count / 2)
    const retiredHits = retired.length ? retiredPenaltyForText(text, retired) : 0
    const superseded = c.status === 'superseded' || (c.meta && c.meta.status === 'superseded')
    const rrfNorm = maxRrf > 0 ? Math.min(1, (Number(c.rrf) || 0) / maxRrf) : 0
    const penalty = Math.min(0.3, retiredHits * 0.1) + (superseded ? 0.2 : 0)
    const raw = 0.42 * (vec == null ? 0 : vec) + 0.18 * lex + 0.25 * causal + 0.15 * rrfNorm - penalty
    return {
      ...c,
      vecScore: vec,
      lexScore: round3(lex),
      causalBoost: cb.count,
      causalEdgeIds: cb.edgeIds.slice(0, 6),
      retiredHits,
      funnelScore: round3(Math.max(0, raw)),
      scoreParts: {
        vec: round3(vec == null ? 0 : vec),
        lex: round3(lex),
        causal: round3(causal),
        rrf: round3(rrfNorm),
        penalty: round3(penalty),
      },
    }
  })
  out.sort((a, b) => b.funnelScore - a.funnelScore || String(a.key || '').localeCompare(String(b.key || '')))
  return out
}

/**
 * C 扩展：以精排前几名为种子，沿因果边多跳（depth 1–2、每跳乘 decay），
 * PPR 式加权传播（多跳、多路可累加，但节点不重复入选）。
 * 返回因/果上下游节点，带 via:'causal-hop'、hop、direction、edgeId、fromSeed。
 */
export function causalExpand({ seeds = [], edges = [], depth = 2, decay = 0.5, limit = 8 } = {}) {
  const active = activeEdges(edges)
  if (!active.length || !Array.isArray(seeds) || !seeds.length) return []
  const d = Math.max(1, Math.min(2, Number(depth) || 2))
  const dec = Math.max(0.05, Math.min(1, Number(decay) || 0.5))

  const label = new Map()
  for (const e of active) {
    const a = normNode(e.cause)
    const b = normNode(e.effect)
    if (a && !label.has(a)) label.set(a, String(e.cause || '').trim())
    if (b && !label.has(b)) label.set(b, String(e.effect || '').trim())
  }
  if (!label.size) return []

  const maxSeed = Math.max(...seeds.map((s) => Number(s.score) || 0), 0.1)
  const seedWeights = new Map()
  const seedInfo = new Map()
  for (const s of seeds) {
    const st = normNode(s.text)
    if (!st) continue
    const w = Math.max(0.05, (Number(s.score) || 0.1) / maxSeed)
    for (const [k, lbl] of label) {
      const kn = normNode(lbl)
      if (!kn || kn.length < 2) continue
      if (st.includes(k) || k.includes(st) || st.includes(kn) || kn.includes(st)) {
        seedWeights.set(k, Math.max(seedWeights.get(k) || 0, w))
        if (!seedInfo.has(k)) seedInfo.set(k, String(s.text || lbl))
      }
    }
  }
  if (!seedWeights.size) return []

  const seedKeys = new Set(seedWeights.keys())
  const total = new Map(seedWeights)
  const origin = new Map(seedInfo)
  const best = new Map()
  let frontier = new Map(seedWeights)

  for (let hop = 1; hop <= d; hop++) {
    const next = new Map()
    const nextOrigin = new Map()
    for (const e of active) {
      const a = normNode(e.cause)
      const b = normNode(e.effect)
      if (!a || !b || a === b) continue
      const wa = frontier.get(a) || 0
      const wb = frontier.get(b) || 0
      if (wa) {
        const add = wa * dec
        next.set(b, (next.get(b) || 0) + add)
        if (!nextOrigin.has(b)) nextOrigin.set(b, origin.get(a) || '')
        const cur = best.get(b)
        if (!cur || add > cur.score) {
          best.set(b, { score: add, hop, direction: 'downstream', edgeId: String(e.id || ''), fromSeed: origin.get(a) || '' })
        }
      }
      if (wb) {
        const add = wb * dec
        next.set(a, (next.get(a) || 0) + add)
        if (!nextOrigin.has(a)) nextOrigin.set(a, origin.get(b) || '')
        const cur = best.get(a)
        if (!cur || add > cur.score) {
          best.set(a, { score: add, hop, direction: 'upstream', edgeId: String(e.id || ''), fromSeed: origin.get(b) || '' })
        }
      }
    }
    if (!next.size) break
    for (const [k, v] of next) {
      total.set(k, (total.get(k) || 0) + v)
      if (!origin.has(k)) origin.set(k, nextOrigin.get(k) || '')
    }
    frontier = next
  }

  const out = []
  for (const [k, info] of best) {
    if (seedKeys.has(k)) continue
    out.push({
      text: label.get(k) || k,
      via: 'causal-hop',
      hop: info.hop,
      direction: info.direction,
      edgeId: info.edgeId,
      fromSeed: info.fromSeed,
      score: round3(Math.max(0, Math.min(1, info.score))),
      causalScore: round3(total.get(k) || 0),
    })
  }
  out.sort((a, b) => b.causalScore - a.causalScore || a.text.localeCompare(b.text))
  return out.slice(0, Math.max(1, Math.min(20, Number(limit) || 8)))
}

/**
 * A-MEM 写入时自动挂边：拿新写入文本跟旧因果边做词表/字面相似度匹配。
 * 只返回匹配结果；纯函数，不读写文件。
 */
export function autoLinkMatches({ text, matchText, tags = [], edges = [], min = 0.3, top = 2 } = {}) {
  const src = String(matchText || text || '')
  if (!src.trim()) return []
  const newToks = new Set(tokenize(`${src} ${(tags || []).join(' ')}`))
  if (!newToks.size) return []
  const newTags = new Set((tags || []).map(normTerm).filter(Boolean))
  const newKey = normNode(text)
  const out = []
  for (const e of activeEdges(edges)) {
    const eText = `${e.cause || ''} ${e.effect || ''} ${(e.tags || []).join(' ')}`
    const etoks = new Set(tokenize(eText))
    if (!etoks.size) continue
    let inter = 0
    for (const t of newToks) if (etoks.has(t)) inter += 1
    if (!inter) continue
    const jac = inter / (newToks.size + etoks.size - inter)
    const cov = inter / Math.min(newToks.size, etoks.size)
    const sharedTags = [...newTags].filter((t) => (e.tags || []).map(normTerm).includes(t))
    const score = Math.min(1, 0.5 * jac + 0.5 * cov + Math.min(0.2, sharedTags.length * 0.1))
    if (score < min) continue
    if (newKey && (normNode(e.cause) === newKey || normNode(e.effect) === newKey)) continue
    out.push({ edge: e, score: round3(score), sharedTags })
  }
  out.sort((a, b) => b.score - a.score)
  return out.slice(0, Math.max(1, Math.min(5, Number(top) || 2)))
}

/**
 * A-MEM 写入时自动挂边：产出待追加到 causal.jsonl 的边记录。
 * 带 derived:true / auto:true / rel:'auto-assoc'（标明是自动关联，不是人写的因果判断），
 * 按 cause+effect 去重；失败由调用方 try/catch 兜住，不影响原写入。
 */
export function autoLinkRecords({ text, matchText, tags = [], edges = [], idPrefix = 'auto', now, min = 0.3, top = 2 } = {}) {
  const cause = String(text == null ? '' : text).trim()
  if (!cause) return []
  const matches = autoLinkMatches({ text: cause, matchText, tags, edges, min, top })
  if (!matches.length) return []
  const ts = now || new Date().toISOString()
  const existing = new Set()
  for (const e of Array.isArray(edges) ? edges : []) {
    if (!e) continue
    existing.add(`${normNode(e.cause)}\u0000${normNode(e.effect)}`)
  }
  // 防成环：自动挂边也不能往有向图里加回边（跟 memory_edge 的 DAG 保证一致）
  const adj = new Map()
  const addAdj = (a, b) => {
    if (!a || !b) return
    if (!adj.has(a)) adj.set(a, [])
    adj.get(a).push(b)
  }
  for (const e of Array.isArray(edges) ? edges : []) addAdj(normNode(e?.cause), normNode(e?.effect))
  const canReach = (fromKey, toKey) => {
    if (!fromKey || !toKey) return false
    const seen = new Set([fromKey])
    const stack = [fromKey]
    while (stack.length) {
      const cur = stack.pop()
      if (cur === toKey) return true
      for (const next of adj.get(cur) || []) {
        if (!seen.has(next)) {
          seen.add(next)
          stack.push(next)
        }
      }
    }
    return false
  }
  const records = []
  for (const m of matches) {
    const effect = String(m.edge.cause || m.edge.effect || '').trim()
    if (!effect) continue
    const key = `${normNode(cause)}\u0000${normNode(effect)}`
    if (existing.has(key)) continue
    if (canReach(normNode(effect), normNode(cause))) continue // 会成环，跳过这条
    existing.add(key)
    addAdj(normNode(cause), normNode(effect))
    records.push({
      id: `${idPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      ts,
      validAt: ts,
      invalidAt: null,
      cause,
      effect,
      tags: m.sharedTags.length ? m.sharedTags : (tags || []).map(normTerm).filter(Boolean).slice(0, 6),
      source: 'auto-link',
      derived: true,
      auto: true,
      rel: 'auto-assoc',
      confidence: m.score,
      via: m.edge.id ? [m.edge.id] : [],
      rule: 'a-mem-auto-link',
    })
  }
  return records
}
