// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 关系边夜间步骤（2026-12-07）：纯正则 0 token，从摘要条目抽约定/称呼/时间/承诺/拒绝/偏好/关系/周期/地点/变更/修正
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { extractRelations } from './relation-rules.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'relation-extracted.json')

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
function loadDone() {
  try {
    const j = JSON.parse(fs.readFileSync(DONE_FILE, 'utf8'))
    return new Set(Array.isArray(j.done) ? j.done : [])
  } catch {
    return new Set()
  }
}
function idOf(cause, effect, who) {
  return 'r-' + crypto.createHash('sha1').update(`${cause}\u0000${effect}\u0000${who}`).digest('hex').slice(0, 14)
}

export async function runRelationExtract({ limit = 300 } = {}) {
  const items = readJsonl(SUMMARY)
  const done = loadDone()
  const edges = []
  let seen = 0
  for (const item of items) {
    if (edges.length >= limit) break
    const key = item && (item.id || item.key)
    if (key && done.has(key)) continue
    const text = String((item && (item.text || item.t || item.summary)) || '')
    if (!text) continue
    seen++
    const rels = extractRelations(text, { source: 'summary:' + (key || '') })
    for (const r of rels) {
      if (String(r.effect || '').trim().length < 3) continue
      edges.push({
        id: idOf(r.cause, r.effect, r.who),
        ts: new Date().toISOString(),
        validAt: new Date().toISOString(),
        invalidAt: null,
        cause: String(r.cause).slice(0, 120),
        effect: String(r.effect).slice(0, 120),
        tags: [...new Set(r.tags)],
        source: r.source || 'summary',
        who: r.who || '',
        what: String(r.what || '').slice(0, 80),
        place: r.place || '',
      })
      if (edges.length >= limit) break
    }
    if (key) done.add(key)
    if (edges.length >= limit) break
  }
  if (edges.length) {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    const existing = new Set()
    try {
      for (const l of fs.readFileSync(CAUSAL_FILE, 'utf8').split('\n').filter(Boolean)) {
        try {
          const j = JSON.parse(l)
          if (j.id) existing.add(j.id)
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/relation-step.mjs", e) }
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/relation-step.mjs", e) }
    const fresh = edges.filter((e) => !existing.has(e.id))
    if (fresh.length) fs.appendFileSync(CAUSAL_FILE, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(DONE_FILE, JSON.stringify({ done: [...done].slice(-30000) }, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/relation-step.mjs", e) }
  return { ok: true, scanned: seen, edges: edges.length }
}
