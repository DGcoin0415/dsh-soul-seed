// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

// 夜间关系抽取（2026-12-07）：纯本地正则，从摘要条目抽「约定/称呼/时间/承诺/拒绝/偏好/关系/周期/地点/变更/修正」边
// 用法：node relation-extract.mjs [--limit 200] [--dry]
// 写进 ~/.dsh/memory-index/causal.jsonl（与因果边同库），已处理的 id 记 state/relation-extracted.json
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { extractRelations } from './lib/relation-rules.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'relation-extracted.json')

const args = process.argv.slice(2)
const limitArg = args.find((a) => a.startsWith('--limit'))
const limit = limitArg ? Number(limitArg.split('=')[1] || args[args.indexOf(limitArg) + 1]) || 200 : 200
const dry = args.includes('--dry')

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
function saveDone(set) {
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(DONE_FILE, JSON.stringify({ done: [...set].slice(-30000) }, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/relation-extract.mjs", e) }
}
function idOf(cause, effect, who) {
  return 'r-' + crypto.createHash('sha1').update(`${cause}\u0000${effect}\u0000${who}`).digest('hex').slice(0, 14)
}

const items = readJsonl(SUMMARY)
const done = loadDone()
let wrote = 0
let seen = 0
const edges = []
for (const item of items) {
  if (wrote >= limit) break
  const key = item && (item.id || item.key)
  if (key && done.has(key)) continue
  const text = String((item && (item.text || item.t || item.summary)) || '')
  if (!text) continue
  seen++
  const rels = extractRelations(text, { source: 'summary:' + (key || '') })
  for (const r of rels) {
    if (String(r.effect || '').trim().length < 2) continue
    const edge = {
      id: idOf(r.cause, r.effect, r.who),
      ts: new Date().toISOString(),
      validAt: new Date().toISOString(),
      invalidAt: null,
      cause: r.cause.slice(0, 120),
      effect: r.effect.slice(0, 120),
      tags: [...new Set(r.tags)],
      source: r.source || ('summary:' + (key || '')),
      who: r.who,
      what: r.what,
      place: r.place,
    }
    edges.push(edge)
    wrote++
  }
  if (key) done.add(key)
  if (wrote >= limit) break
}

if (dry) {
  console.log(JSON.stringify({ scanned: seen, edges: edges.length, sample: edges.slice(0, 3) }, null, 2))
} else {
  if (edges.length) {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.appendFileSync(CAUSAL_FILE, edges.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  }
  saveDone(done)
  console.log(`关系抽取：扫 ${seen} 条，写 ${edges.length} 条边`)
}
