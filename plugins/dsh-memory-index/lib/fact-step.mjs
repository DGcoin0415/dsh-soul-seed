// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * fact-step.mjs —— 事实槽位夜间步骤（2026-12-08）
 *
 * 从摘要条目里抽事实（住址/手机/模型/端口/称呼/偏好…），写进 facts.jsonl：
 * 同槽位新值来了就把旧值标 superseded。纯正则、0 token。
 *
 * 只在夜里跑，白天不动；单条扫过就记进 fact-extracted.json，不重复扫。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { factCandidates, upsertFact } from './fact-slots.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'fact-extracted.json')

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

export async function runFactExtract({ limit = 400, who = '' } = {}) {
  const items = readJsonl(SUMMARY)
  const done = loadDone()
  let scanned = 0
  let added = 0
  let superseded = 0
  let noop = 0
  for (const item of items) {
    if (scanned >= limit) break
    const key = item && (item.id || item.key || `${item.file || ''}#${item.line || ''}`)
    if (key && done.has(key)) continue
    const text = String((item && (item.text || item.t || item.summary)) || '')
    if (!text) continue
    scanned++
    const cands = factCandidates(text, { who })
    for (const c of cands) {
      try {
        const r = upsertFact({ ...c, source: 'summary:' + (key || '') })
        if (r.ok && r.action === 'add') added++
        else if (r.ok && r.action === 'supersede') superseded++
        else if (r.ok && r.action === 'noop') noop++
      } catch {
        // 单条失败不影响整批
      }
    }
    if (key) done.add(key)
  }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(DONE_FILE, JSON.stringify({ done: [...done].slice(-40000) }, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/fact-step.mjs", e) }
  return { ok: true, scanned, added, superseded, noop }
}
