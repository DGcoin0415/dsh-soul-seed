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
import { objectsInText } from './objects.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const ASSOC_FILE = path.join(INDEX_DIR, 'assoc.jsonl')
const VECTOR_FILE = path.join(INDEX_DIR, 'vector-index.json')

// 关联边的两端是条目 id（#115 这种），不是文字；查之前先解成文字，
// 否则按关键词查关联永远查不到（2026-12-08 修）。
let idTextCache = null
let idTextAt = 0
function idTextMap() {
  const now = Date.now()
  if (idTextCache && now - idTextAt < 60_000) return idTextCache
  const m = new Map()
  try {
    const j = JSON.parse(fs.readFileSync(VECTOR_FILE, 'utf8'))
    for (const it of j.items || []) {
      if (it && it.id) m.set(String(it.id), String(it.text || '').slice(0, 80))
    }
    for (const it of j.soul || []) {
      if (it && it.id) m.set(String(it.id), String(it.text || '').slice(0, 80))
    }
  } catch {
    // 读不到就只显示 id，不影响别的
  }
  idTextCache = m
  idTextAt = now
  return m
}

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
  // 2026-12-08：原先只白名单了 8 个字段，把 id / rel / derived / confidence / objs /
  // invalidAt 这些**推理要用的**全丢了——多跳遍历拿不到边 id，推断边认不出，过期边滤不掉。
  return {
    kind: 'causal',
    id: String(e.id || ''),
    from: String(e.cause || '').slice(0, 120),
    to: String(e.effect || '').slice(0, 120),
    ts: e.ts || '',
    tags: e.tags || [],
    who: String(e.who || ''),
    whoId: String(e.whoId || ''),
    what: String(e.what || ''),
    place: String(e.place || ''),
    // 推理/时间线要用的
    rel: String(e.rel || ''),
    connective: String(e.connective || ''),
    quote: String(e.quote || ''),
    validAt: e.validAt || '',
    invalidAt: e.invalidAt || null,
    derived: e.derived === true,
    rule: String(e.rule || ''),
    via: Array.isArray(e.via) ? e.via : [],
    confidence: typeof e.confidence === 'number' ? e.confidence : null,
    objs: Array.isArray(e.objs) ? e.objs : [],
  }
}

function assocRow(e) {
  const map = idTextMap()
  const f = String(e.from || '')
  const t = String(e.to || '')
  return {
    kind: 'assoc',
    from: f,
    to: t,
    // 2026-12-08：id 解成文字，查关键词时能命中
    fromText: map.get(f) || '',
    toText: map.get(t) || '',
    score: Number(e.score) || 0,
    ts: e.at || '',
  }
}

/** 所有边（因果在前、关联在后），可按关键词过滤、按 type 过滤。 */
export function listEdges({ q = '', kind = '', limit = 50, direction = '', tag = '', excludeTag = '', obj = '' } = {}) {
  const causal = readJsonl(CAUSAL_FILE).map(causalRow)
  const assoc = readJsonl(ASSOC_FILE).map(assocRow)
  let all = [...causal, ...assoc]
  if (kind === 'causal' || kind === 'assoc') all = all.filter((e) => e.kind === kind)
  // 2026-12-08：按 tag 过滤。逆推时最要紧的一条——1840 条里 1162 条是 sequence（先A后B），
  // 不是因果；不排掉就会把「先做A再做B」当成「A 导致 B」。
  const tagHit = (e, t) => (e.tags || []).some((x) => String(x).toLowerCase() === String(t).toLowerCase())
  if (tag) all = all.filter((e) => tagHit(e, tag))
  if (excludeTag) all = all.filter((e) => !tagHit(e, excludeTag))
  // 2026-12-08：按物过滤（三路交汇用）。边里认物名/别名，认到就算。
  if (obj) {
    const names = objectsInText(String(obj)).flatMap((o) => [o.name, o.matched])
    const want = [...new Set([String(obj), ...names].filter(Boolean))]
    all = all.filter((e) => want.some((w) => String(e.from).includes(w) || String(e.to).includes(w)))
  }
  const needle = String(q || '').trim()
  if (needle) {
    if (direction === 'up') all = all.filter((e) => e.kind === 'causal' && e.to.includes(needle))
    else if (direction === 'down') all = all.filter((e) => e.kind === 'causal' && e.from.includes(needle))
    else {
      all = all.filter(
        (e) =>
          e.from.includes(needle) ||
          e.to.includes(needle) ||
          (e.fromText || '').includes(needle) ||
          (e.toText || '').includes(needle) ||
          (e.who || '').includes(needle) ||
          (e.what || '').includes(needle) ||
          (e.tags || []).some((t) => String(t).includes(needle)),
      )
    }
  }
  all.sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
  // 2026-12-08：内部上限从 200 提到 5000。多跳遍历和推断要拿**全量**边，
  // 200 条一截，前面的历史边（比如「上下文或费用涨过线」那批）就永远查不到，
  // path 会报「没找到节点」——实测踩过。
  return { ok: true, causal: causal.length, assoc: assoc.length, total: all.length, edges: all.slice(0, Math.max(1, Math.min(5000, limit))) }
}

/** 分类型统计。 */
export function edgeStats() {
  const causal = readJsonl(CAUSAL_FILE).length
  const assoc = readJsonl(ASSOC_FILE).length
  return { ok: true, causal, assoc, total: causal + assoc, files: { causal: CAUSAL_FILE, assoc: ASSOC_FILE } }
}
