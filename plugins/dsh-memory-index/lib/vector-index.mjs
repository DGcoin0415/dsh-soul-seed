/**
 * vector-index.mjs —— 摘要索引的向量检索（2026-12-04，master 定：memory-index 接 bge-m3）
 * 数据源：shared/索引/摘要.jsonl（每行一条摘要）
 * 索引：~/.dsh/memory-index/vector-index.json（model + 条目 id/text/vec）
 * 特性：增量建（已有 id 跳过）、每 50 条落盘一次、换模型自动重建判据
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { embedBatch, embedText, cosine, EMBED_MODEL } from './embed.mjs'

export const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
export const VECTOR_FILE = path.join(INDEX_DIR, 'vector-index.json')
const SUMMARY_FILE = process.env.DSH_MEMORY_SUMMARY
  || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } })
      .filter(Boolean)
  } catch { return [] }
}

function loadIndex() {
  try {
    const j = JSON.parse(fs.readFileSync(VECTOR_FILE, 'utf8'))
    if (j && Array.isArray(j.items)) return j
  } catch { /* 没建过 */ }
  return { model: '', dim: 0, at: null, items: [] }
}

function saveIndex(idx) {
  fs.mkdirSync(INDEX_DIR, { recursive: true })
  const tmp = `${VECTOR_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(idx), 'utf8')
  fs.renameSync(tmp, VECTOR_FILE)
}

/**
 * 摘要行的稳定 id（2026-12-08 修）：
 * 摘要.jsonl 的字段是 path/name/line/lineEnd，**没有 id/file 字段**；
 * 旧写法 `row.id || row.key || row.sid || ${row.file||''}#${row.line||i}` 里 row.file 恒为空，
 * 于是 id 退化成 `#${line}`，不同文件同号行全撞在一起（实测 6909 行只剩 2764 个唯一 id，
 * 单个 id 最多重复 84 次）。id 一撞，向量检索和关联边就全乱了。
 */
function rowId(row, i) {
  const direct = row.id || row.key || row.sid
  if (direct) return String(direct)
  const file = row.path || row.file || row.name || ''
  const line = row.line ?? row.lineEnd ?? i
  return `${file}#${line}#${i}`
}

function rowText(row) {
  // 摘要页正文在 summary / conclusion 里；顺序保持原有，conclusion 追加在后面，
  // 这样已建好的向量还能按 text 对上，不必整份重嵌（2026-12-08）
  return [row.text, row.title, row.summary, row.snippet, row.note, row.conclusion]
    .filter(Boolean)
    .join(' ')
    .slice(0, 1200)
}

/**
 * 建索引（增量）。
 * @param {{limit?:number, onProgress?:(done:number,total:number)=>void}} opts
 */
export async function buildVectorIndex(opts = {}) {
  const rows = readJsonl(SUMMARY_FILE)
  if (!rows.length) return { ok: false, error: `摘要索引是空的：${SUMMARY_FILE}` }
  const idx = loadIndex()
  if (idx.model && idx.model !== EMBED_MODEL) {
    idx.items = [] // 换模型要整份重建（维度不同混着算全是错数）
  }
  idx.model = EMBED_MODEL
  const have = new Set(idx.items.map((it) => it.id))
  const todo = opts.limit ? rows.slice(0, opts.limit) : rows
  const pending = []
  for (let i = 0; i < todo.length; i += 1) {
    const id = rowId(todo[i], i)
    if (have.has(id)) continue
    const text = rowText(todo[i])
    if (!text) continue
    pending.push({ id, text })
  }
  let done = 0
  for (let i = 0; i < pending.length; i += 50) {
    const batch = pending.slice(i, i + 50)
    const vecs = await embedBatch(batch.map((b) => b.text))
    if (!vecs) return { ok: false, error: '嵌入失败（Ollama/bge-m3 不通），索引没动', built: idx.items.length, pending: pending.length }
    for (let k = 0; k < batch.length; k += 1) {
      idx.items.push({ id: batch[k].id, text: batch[k].text, vec: vecs[k] })
      if (!idx.dim) idx.dim = vecs[k].length
    }
    done += batch.length
    idx.at = new Date().toISOString()
    saveIndex(idx)
    if (opts.onProgress) opts.onProgress(done, pending.length)
  }
  idx.at = new Date().toISOString()
  saveIndex(idx)
  return { ok: true, built: idx.items.length, added: done, model: EMBED_MODEL, dim: idx.dim }
}

/**
 * 语义搜：返回 [{id, text, score}]。
 */
export async function searchVector(query, k = 5) {
  const idx = loadIndex()
  if (!idx.items.length) return { ok: false, error: '向量索引是空的，先跑 buildVectorIndex()' }
  if (idx.model !== EMBED_MODEL) {
    return { ok: false, error: `索引是 ${idx.model} 建的，现在是 ${EMBED_MODEL}，整份重建` }
  }
  const qv = await embedText(query)
  if (!qv) return { ok: false, error: 'query 嵌入失败（Ollama/bge-m3 不通）' }
  const scored = idx.items.map((it) => ({ id: it.id, text: it.text, score: cosine(qv, it.vec) }))
  scored.sort((a, b) => b.score - a.score)
  return { ok: true, hits: scored.slice(0, k), model: EMBED_MODEL, total: idx.items.length }
}

/** 索引状态：条目数、模型、最后更新时间。 */
export function vectorIndexStatus() {
  const idx = loadIndex()
  return { file: VECTOR_FILE, items: idx.items.length, model: idx.model || '(没建)', dim: idx.dim, at: idx.at }
}
