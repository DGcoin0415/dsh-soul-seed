/**
 * dropped-recall.mjs —— 在 slim-context 的 dropped-*.jsonl 里搜被裁掉的原文
 *
 * 2026-12-05 master 定：裁剪时归档的片段当场能查，不用等下一轮摘要索引重建。
 * 只读，不改任何归档文件。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = process.env.USERPROFILE || os.homedir()
const SLIM_DIR = process.env.DSH_SLIM_DIR || path.join(HOME, '.dsh', 'slim-context')

/**
 * 搜 dropped-*.jsonl。
 * @param {{query:string, limit?:number, raw?:boolean}} opts
 */
export function droppedRecall(opts = {}) {
  const query = String(opts.query || '').trim()
  if (!query) return { query, files: 0, hits: 0, results: [], error: 'query 不能为空' }
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 5))
  const raw = Boolean(opts.raw)
  const q = query.toLowerCase()

  let files = []
  try {
    files = fs
      .readdirSync(SLIM_DIR)
      .filter((f) => /^dropped-\d{8}\.jsonl$/.test(f))
      .sort()
      .reverse()
  } catch {
    return { query, files: 0, hits: 0, results: [], error: '读不到 slim-context 归档目录' }
  }

  const results = []
  let totalHits = 0
  for (const file of files) {
    let lines = []
    try {
      lines = fs.readFileSync(path.join(SLIM_DIR, file), 'utf8').split('\n').filter(Boolean)
    } catch {
      continue
    }
    let hits = 0
    for (const line of lines) {
      if (hits >= limit) break
      if (!line.toLowerCase().includes(q)) continue
      hits += 1
      totalHits += 1
      let row = null
      try {
        row = JSON.parse(line)
      } catch {
        // 坏行直接用原文
      }
      const text = row && row.message ? JSON.stringify(row.message) : line
      results.push({
        file,
        ts: row?.ts || '',
        sessionId: row?.sessionId || '',
        seq: row?.seq,
        reason: row?.reason || '',
        snippet: raw ? text : text.slice(0, 200),
      })
    }
  }
  return { query, files: files.length, hits: totalHits, results: results.slice(0, limit * 6) }
}
