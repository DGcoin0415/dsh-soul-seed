/**
 * edges.mjs —— 边库读层合并（2026-12-05 master 定：因果 + 关联一起读，存储照旧分两个文件）
 *
 * 为什么不迁成一个文件：写入方各写各的、数据量还小；先在读层合并，查询一处拿全，
 * 等关联边攒多了再彻底迁移（那时给边加 type 字段）。
 *
 *   因果边：causal.jsonl（memory-index 目录；格式 {id,ts,cause,effect,tags,source}）
 *   关联边：assoc.jsonl（memory-index 目录；格式 {from,to,score,at}）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const ASSOC_FILE = path.join(INDEX_DIR, 'assoc.jsonl')

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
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

function causalRow(e) {
  return {
    kind: 'causal',
    from: String(e.cause || '').slice(0, 120),
    to: String(e.effect || '').slice(0, 120),
    ts: e.ts || '',
    tags: e.tags || [],
  }
}

function assocRow(e) {
  return { kind: 'assoc', from: String(e.from || ''), to: String(e.to || ''), score: Number(e.score) || 0, ts: e.at || '' }
}

/** 所有边（因果在前、关联在后），可按关键词过滤、按 type 过滤。 */
export function listEdges({ q = '', kind = '', limit = 50 } = {}) {
  const causal = readJsonl(CAUSAL_FILE).map(causalRow)
  const assoc = readJsonl(ASSOC_FILE).map(assocRow)
  let all = [...causal, ...assoc]
  if (kind === 'causal' || kind === 'assoc') all = all.filter((e) => e.kind === kind)
  const needle = String(q || '').trim()
  if (needle) {
    all = all.filter((e) => e.from.includes(needle) || e.to.includes(needle) || (e.tags || []).some((t) => String(t).includes(needle)))
  }
  all.sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
  return { ok: true, causal: causal.length, assoc: assoc.length, total: all.length, edges: all.slice(0, Math.max(1, Math.min(200, limit))) }
}

/** 分类型统计。 */
export function edgeStats() {
  const causal = readJsonl(CAUSAL_FILE).length
  const assoc = readJsonl(ASSOC_FILE).length
  return { ok: true, causal, assoc, total: causal + assoc, files: { causal: CAUSAL_FILE, assoc: ASSOC_FILE } }
}
