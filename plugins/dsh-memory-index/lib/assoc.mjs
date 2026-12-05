/**
 * assoc.mjs —— 关联边（2026-12-05，学 A-MEM 的「写入时连边」：把「相关」也存下来）
 *
 * 跟因果边分开：
 *   - 因果边（causal.jsonl）：A 导致 B，有方向、有先后
 *   - 关联边（assoc.jsonl）：A 和 B 语义相关，无方向，只用于检索时顺着跳
 *
 * 只读向量索引算相似度，不调模型、不进上下文。
 * 边存 ~/.dsh/memory-index/assoc.jsonl，一行一条：{from,to,score,at}
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const VECTOR_FILE = path.join(INDEX_DIR, 'vector-index.json')
const ASSOC_FILE = path.join(INDEX_DIR, 'assoc.jsonl')

function cosine(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / Math.sqrt(na * nb)
}

function loadIndex() {
  try {
    return JSON.parse(fs.readFileSync(VECTOR_FILE, 'utf8'))
  } catch {
    return null
  }
}

function loadAssoc() {
  const map = new Map()
  try {
    const lines = fs.readFileSync(ASSOC_FILE, 'utf8').split('\n').filter(Boolean)
    for (const line of lines) {
      try {
        const e = JSON.parse(line)
        if (e?.from && e?.to) map.set(`${e.from}\u0000${e.to}`, e)
      } catch {
        // 跳过坏行
      }
    }
  } catch {
    // 没有就空
  }
  return map
}

function appendAssoc(edges) {
  fs.mkdirSync(INDEX_DIR, { recursive: true })
  const lines = edges.map((e) => JSON.stringify(e)).join('\n')
  if (lines) fs.appendFileSync(ASSOC_FILE, lines + '\n', 'utf8')
}

/**
 * 给一条文本找最相关的已有条目并连边。
 * @param {string} text 要连边的文本（或条目 id）
 * @param {{top?:number, min?:number, dryRun?:boolean}} opts
 */
export async function linkAssociations(text, opts = {}) {
  const top = Math.max(1, Math.min(10, Number(opts.top) || 3))
  const min = Number(opts.min) || 0.65
  const idx = loadIndex()
  if (!idx || !Array.isArray(idx.items) || !idx.items.length) {
    return { ok: false, error: '向量索引是空的，先跑 memory_vector build' }
  }
  const { embedText } = await import('./embed.mjs')
  const qv = await embedText(String(text || ''))
  if (!qv) return { ok: false, error: '嵌入失败（Ollama/bge-m3 不通）' }

  const scored = []
  for (const it of idx.items) {
    const s = cosine(qv, it.vec)
    if (s >= min) scored.push({ id: it.id, text: String(it.text || '').slice(0, 60), score: Number(s.toFixed(3)) })
  }
  scored.sort((a, b) => b.score - a.score)
  const hits = scored.slice(0, top)

  if (!hits.length) return { ok: true, linked: 0, hits: [], note: `没有相似度 ≥${min} 的条目，不连边` }
  if (opts.dryRun) return { ok: true, linked: 0, hits, dryRun: true }

  const now = new Date().toISOString()
  const edges = hits.map((h) => ({ from: `q:${String(text).slice(0, 40)}`, to: h.id, score: h.score, at: now }))
  appendAssoc(edges)
  return { ok: true, linked: edges.length, hits }
}

/** 批量给摘要索引里的条目补关联边（跳过已有的，按需跑）。 */
export async function buildAssociations(opts = {}) {
  const idx = loadIndex()
  if (!idx || !Array.isArray(idx.items) || !idx.items.length) {
    return { ok: false, error: '向量索引是空的' }
  }
  const top = Math.max(1, Math.min(5, Number(opts.top) || 3))
  const min = Number(opts.min) || 0.7
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 200))
  const existing = loadAssoc()
  const items = idx.items.slice(-limit)
  const edges = []
  const now = new Date().toISOString()
  let scanned = 0
  for (const it of items) {
    scanned += 1
    const scored = []
    for (const other of idx.items) {
      if (other.id === it.id) continue
      const s = cosine(it.vec, other.vec)
      if (s >= min) scored.push({ id: other.id, score: s })
    }
    scored.sort((a, b) => b.score - a.score)
    for (const h of scored.slice(0, top)) {
      const key = `${it.id}\u0000${h.id}`
      const rev = `${h.id}\u0000${it.id}`
      if (existing.has(key) || existing.has(rev)) continue
      existing.set(key, true)
      edges.push({ from: it.id, to: h.id, score: Number(h.score.toFixed(3)), at: now })
    }
    if (edges.length >= 2000) break // 一次别写太多
  }
  if (edges.length) appendAssoc(edges)
  return { ok: true, scanned, linked: edges.length, total: existing.size }
}

/** 查一条的关联（1 跳，可选 2 跳）。 */
export function findAssociations(id, opts = {}) {
  const depth = opts.depth === 2 ? 2 : 1
  const map = loadAssoc()
  const seen = new Set([id])
  let frontier = [id]
  const out = []
  for (let d = 0; d < depth; d += 1) {
    const next = []
    for (const cur of frontier) {
      for (const e of map.values()) {
        if (e.from === cur && !seen.has(e.to)) {
          seen.add(e.to)
          next.push(e.to)
          out.push({ ...e, depth: d + 1 })
        } else if (e.to === cur && !seen.has(e.from)) {
          seen.add(e.from)
          next.push(e.from)
          out.push({ ...e, depth: d + 1 })
        }
      }
    }
    frontier = next
    if (!next.length) break
  }
  out.sort((a, b) => b.score - a.score)
  return { ok: true, id, depth, count: out.length, edges: out.slice(0, 50) }
}

export function assocStatus() {
  const map = loadAssoc()
  return { file: ASSOC_FILE, edges: map.size }
}

/**
 * 联想补强（memory_related 用，2026-12-05 恢复）：从相似句里抽跟 query 共现的关键词，
 * 让模型看到「这条线索还牵着谁」。纯字符串统计，不调模型。
 * @param {string[]} texts 相似句
 * @param {string} query 查询词
 */
export function assocFromLines(texts, query) {
  const q = String(query || '').trim()
  if (!Array.isArray(texts) || !texts.length || !q) return null
  const freq = new Map()
  for (const t of texts) {
    const s = String(t || '')
    if (!s) continue
    for (const p of s.split(/[。！？；\n]/)) {
      const line = p.trim()
      if (!line || !line.includes(q)) continue
      for (const c of line.split(/[，,、：:（）()《》【】\s]+/)) {
        const term = c.trim()
        if (term.length < 2 || term.length > 12) continue
        if (term === q || term.includes(q) || /^\d+$/.test(term)) continue
        freq.set(term, (freq.get(term) || 0) + 1)
      }
    }
  }
  const related = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([term, count]) => ({ term, count }))
  return related.length ? { query: q, related } : null
}
