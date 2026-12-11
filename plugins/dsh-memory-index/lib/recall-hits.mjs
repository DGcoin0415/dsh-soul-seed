// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * recall-hits.mjs —— 召回命中记录（2026-12-05 master 定：按召回记录决定裁谁）
 *
 * memory-index 这边记：哪些文本片段被搜到过（memory_sessions / dropped / memory_search）。
 * slim-context 裁剪时读：裁候选轮次前先看「这轮被搜到过没有」，搜到过的留着。
 *
 * 文件：~/.dsh/memory-index/recall-hits.jsonl，一行一条 {at,q,src,hash,text}
 * 封顶 5000 条（超了从头删，只留最近的）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const HITS_FILE = path.join(INDEX_DIR, 'recall-hits.jsonl')
const MAX_LINES = 5000

/** 文本指纹：前 80 字 sha1 前 16 位。 */
export function textHash(text) {
  return crypto.createHash('sha1').update(String(text || '').slice(0, 80)).digest('hex').slice(0, 16)
}

/** 记一条命中（幂等：同 hash 同 q 4 小时内不重复记）。 */
export function recordHit({ q, src, text }) {
  const hash = textHash(text)
  if (!hash) return { ok: false, reason: '空文本' }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    const now = Date.now()
    const line = JSON.stringify({ at: new Date(now).toISOString(), q: String(q || '').slice(0, 40), src: String(src || ''), hash, text: String(text || '').slice(0, 120) })
    // 简单去重：读最后 200 行，看同 hash+q 有没有 4 小时内的
    try {
      const tail = fs.readFileSync(HITS_FILE, 'utf8').split('\n').filter(Boolean).slice(-200)
      for (const l of tail) {
        const e = JSON.parse(l)
        if (e.hash === hash && e.q === String(q || '').slice(0, 40) && now - Date.parse(e.at) < 4 * 3600 * 1000) return { ok: true, deduped: true }
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/recall-hits.mjs", e) }
    fs.appendFileSync(HITS_FILE, line + '\n', 'utf8')
    // 封顶
    try {
      const lines = fs.readFileSync(HITS_FILE, 'utf8').split('\n').filter(Boolean)
      if (lines.length > MAX_LINES) fs.writeFileSync(HITS_FILE, lines.slice(-MAX_LINES).join('\n') + '\n', 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/recall-hits.mjs", e) }
    return { ok: true }
  } catch {
    return { ok: false, reason: '写不进去' }
  }
}

/** 读全部命中（slim-context 用）。 */
export function loadHits() {
  try {
    return fs
      .readFileSync(HITS_FILE, 'utf8')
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

/** 这轮文本有没有被搜到过（slim-context 裁剪前问）。 */
export function wasRecalled(text) {
  const h = textHash(text)
  if (!h) return false
  return loadHits().some((e) => e.hash === h)
}

export function hitsStatus() {
  return { file: HITS_FILE, count: loadHits().length }
}
