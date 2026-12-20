/**
 * slim-context · 归档全文检索（2026-12-05 master 定）
 *
 * 被裁掉的原文都在 <archiveDir>/dropped-YYYYMMDD.jsonl（7 天前的会压成 .zst，Node 自带 zlib 能解）。
 * 本地全文检索：中文按二元组、英文按单词切分，按 BM25 打分排序（k1=1.2, b=0.75）；
 * 不调模型、不加依赖。原话子串命中的额外加权，保证「搜整句」仍然排前面。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const SNIPPET_RADIUS = 80
const K1 = 1.2
const B = 0.75

function readArchiveText(file) {
  try {
    let buf = fs.readFileSync(file)
    if (file.endsWith('.zst')) {
      if (typeof zlib.zstdDecompressSync !== 'function') return ''
      buf = zlib.zstdDecompressSync(buf)
    }
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

function messageText(msg) {
  if (!msg) return ''
  if (typeof msg === 'string') return msg
  const blocks = Array.isArray(msg.content) ? msg.content : []
  let text = ''
  for (const b of blocks) if (b && typeof b.text === 'string') text += b.text
  return text
}

/** 中文二元组 + 英文数字单词；返回词数组。 */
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

function snippetOf(body, query) {
  const q = String(query || '').toLowerCase()
  const idx = body.toLowerCase().indexOf(q)
  const i = idx >= 0 ? idx : 0
  const from = Math.max(0, i - SNIPPET_RADIUS)
  const to = Math.min(body.length, i + (idx >= 0 ? q.length : 0) + SNIPPET_RADIUS)
  return (from > 0 ? '…' : '') + body.slice(from, to).replace(/\s+/g, ' ') + (to < body.length ? '…' : '')
}

/**
 * @param {{dir:string, query:string, limit?:number}} p
 * @returns {{query:string, hits:Array<{file:string, seq:number, ts:string, snippet:string, score:number}>, scanned:number}}
 */
export function searchDropped({ dir = '', query = '', limit = 5 } = {}) {
  const out = { query: String(query || ''), hits: [], scanned: 0 }
  const q = String(query || '').trim()
  if (!dir || !q) return out
  let names = []
  try {
    names = fs.readdirSync(dir).filter((n) => /^dropped-.*\.(jsonl|zst)$/.test(n)).sort().reverse()
  } catch {
    return out
  }
  const max = Math.max(1, Math.min(20, Number(limit) || 5))
  const qLower = q.toLowerCase()
  const qTokens = [...new Set(tokenize(q))]
  if (!qTokens.length) return out
  const docs = []
  for (const name of names) {
    const text = readArchiveText(path.join(dir, name))
    if (!text) continue
    for (const line of text.split('\n')) {
      if (!line || !line.includes('{')) continue
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      const body = messageText(row?.message)
      if (!body) continue
      out.scanned += 1
      const lower = body.toLowerCase()
      // 候选：整句命中，或任意查询词在正文里出现
      const exact = lower.includes(qLower)
      if (!exact && !qTokens.some((t) => lower.includes(t))) continue
      const toks = tokenize(body)
      if (!toks.length) continue
      docs.push({
        file: name,
        sessionId: String(row?.sessionId || ''),
        seq: Number(row?.seq) || 0,
        ts: String(row?.ts || ''),
        body,
        exact,
        toks,
      })
    }
  }
  if (!docs.length) return out
  // 文档频率
  const df = new Map()
  for (const d of docs) {
    const seen = new Set(d.toks)
    for (const t of qTokens) if (seen.has(t)) df.set(t, (df.get(t) || 0) + 1)
  }
  const N = docs.length
  const avgdl = docs.reduce((s, d) => s + d.toks.length, 0) / N || 1
  for (const d of docs) {
    const tf = new Map()
    for (const t of d.toks) if (qTokens.includes(t)) tf.set(t, (tf.get(t) || 0) + 1)
    let score = 0
    for (const [t, f] of tf) {
      const n = df.get(t) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.toks.length) / avgdl)))
    }
    if (d.exact) score += 10 // 整句命中额外加权
    d.score = Math.round(score * 100) / 100
  }
  docs.sort((a, b) => b.score - a.score || b.seq - a.seq)
  out.hits = docs.slice(0, max).map((d) => ({
    file: d.file,
    sessionId: d.sessionId,
    seq: d.seq,
    ts: d.ts,
    score: d.score,
    snippet: snippetOf(d.body, q),
  }))
  return out
}
