/**
 * sleep-consolidate.mjs —— 睡醒整理（2026-12-05，学海马体「睡眠重放」：优先重放弱的记忆）
 *
 * 只读：向量索引（~/.dsh/memory-index/vector-index.json）+ 摘要文本
 * 只写：~/.dsh/memory-index/sleep-report.json（一份建议报告）
 *
 * 它不动任何记忆，只做三件事：
 *   1. 重复候选：和别的条目相似度很高（≥ dup），可并入旧条目
 *   2. 孤岛：和谁都挨不着（最高相似度 < orphan），可能该沉底
 *   3. 其余：正常，标「加固」
 *
 * 抽样取「最新建的 sample 条」，不扫全量，跑得快。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildAssociations } from './assoc.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const VECTOR_FILE = path.join(INDEX_DIR, 'vector-index.json')
const REPORT_FILE = path.join(INDEX_DIR, 'sleep-report.json')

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

/**
 * 跑一轮睡醒整理。
 * @param {{sample?:number, dup?:number, orphan?:number}} opts
 */
export async function sleepConsolidate(opts = {}) {
  const sample = Math.max(10, Math.min(1000, Number(opts.sample) || 300))
  const dup = Number(opts.dup) || 0.78
  const orphan = Number(opts.orphan) || 0.5

  let idx
  try {
    idx = JSON.parse(fs.readFileSync(VECTOR_FILE, 'utf8'))
  } catch {
    return { ok: false, error: `读不到向量索引：${VECTOR_FILE}` }
  }
  const items = Array.isArray(idx?.items) ? idx.items : []
  if (!items.length) return { ok: false, error: '向量索引是空的，先跑 memory_vector build' }
  if (idx.model !== undefined && idx.model !== 'bge-m3') {
    return { ok: false, error: `索引模型是 ${idx.model}，不是 bge-m3，先重建` }
  }

  // 只抽最新建的 sample 条，和全量比
  const recent = items.slice(-sample)
  const merge = []
  const island = []
  let keep = 0

  for (const it of recent) {
    let best = 0
    let bestId = ''
    for (const other of items) {
      if (other.id === it.id) continue
      const s = cosine(it.vec, other.vec)
      if (s > best) {
        best = s
        bestId = other.id
      }
    }
    const row = {
      id: it.id,
      text: String(it.text || '').slice(0, 90),
      with: bestId,
      score: Number(best.toFixed(3)),
    }
    if (best >= dup) merge.push(row)
    else if (best < orphan) island.push(row)
    else keep += 1
  }

  // 时间漂移扫描（2026-12-05，学 CognitiveCanvas 的 temporal drift audit 轻量版）：
  // 条目里带日期的，超过 30 天就标「待核」——老对话里的 API/版本/状态可能已经过时。
  const STALE_DAYS = 30
  const now = Date.now()
  const stale = []
  for (const it of recent) {
    const text = String(it.text || '')
    const m = text.match(/(20\d{2})[-\/.](\d{1,2})[-\/.](\d{1,2})/)
    if (!m) continue
    const t = Date.parse(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`)
    if (!Number.isFinite(t)) continue
    const days = Math.round((now - t) / 86400000)
    if (days > STALE_DAYS) stale.push({ id: it.id, text: text.slice(0, 80), date: m[0], days })
  }

  // 顺手建关联边（2026-12-05，学 A-MEM 的写入时连边）：给最近条目补「相关」边，纯本地算
  let assoc = { linked: 0, scanned: 0 }
  try {
    assoc = await buildAssociations({ limit: 300, min: 0.66, top: 3 })
  } catch {
    // 建边失败不影响报告
  }

  const report = {
    at: new Date().toISOString(),
    triggeredAt: new Date().toISOString(),
    model: idx.model,
    total: items.length,
    sampled: recent.length,
    thresholds: { dup, orphan },
    merge: merge.sort((a, b) => b.score - a.score).slice(0, 50),
    island: island.slice(0, 50),
    keep,
    stale: stale.slice(0, 50),
    assoc: { scanned: assoc.scanned || 0, linked: assoc.linked || 0, total: assoc.total || 0 },
  }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8')
  } catch (e) {
    return { ok: false, error: `写报告失败：${e?.message ?? e}`, summary: summarize(report) }
  }
  return { ok: true, report: REPORT_FILE, ...summarize(report) }
}

function summarize(r) {
  return {
    at: r.at,
    total: r.total,
    sampled: r.sampled,
    merge: r.merge.length,
    island: r.island.length,
    stale: (r.stale || []).length,
    assocLinked: r.assoc?.linked || 0,
    keep: r.keep,
    note:
      '只出建议，不动记忆；判定标准：merge=相似度≥' +
      r.thresholds.dup +
      '，island=最高相似度<' +
      r.thresholds.orphan +
      '，stale=带日期超过 30 天待核',
  }
}

export function readSleepReport() {
  try {
    return JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8'))
  } catch {
    return null
  }
}
