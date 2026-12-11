// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * interact-extract.mjs —— 夜间互动抽取（2026-12-05 master 定：时效性不高，跟夜间管道一起排队）
 *
 * 用本地 qwen2.5:1.5b 从摘要条目里抽「谁对什么做了什么、结果如何」，
 * 写进 interactions.jsonl（跟 interact.mjs add 同一个库），并落一条因果边。
 *
 * 只抽没抽过的（state/interact-extracted.json），抽不出就跳过。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const OLLAMA = process.env.DSH_OLLAMA_URL || 'http://127.0.0.1:11434'
const GEN_MODEL = process.env.DSH_CAUSAL_MODEL || 'qwen2.5:1.5b'
const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const INTERACT_FILE = path.join(INDEX_DIR, 'interactions.jsonl')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'interact-extracted.json')
const TIMEOUT_MS = 120000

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
    fs.writeFileSync(DONE_FILE, JSON.stringify({ done: [...set].slice(-20000) }, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/interact-extract.mjs", e) }
}

async function askModel(text) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const prompt =
      '从下面这段话里抽取人物/物品的互动。只输出 JSON 数组，每项 ' +
      '{"who":"谁","kind":"person|item|event|place","what":"对什么","action":"做了什么","result":"结果"}；' +
      '没有明确互动就输出 []。不要解释。\n\n' + String(text || '').slice(0, 1200)
    const r = await fetch(`${OLLAMA}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: GEN_MODEL, prompt, stream: false, options: { temperature: 0.1, num_predict: 300 } }),
      signal: ctl.signal,
    })
    if (!r.ok) return null
    const j = await r.json()
    const m = String(j.response || '').match(/\[[\s\S]*\]/)
    if (!m) return []
    const arr = JSON.parse(m[0])
    return Array.isArray(arr) ? arr : []
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 抽一轮：取最近 limit 条没抽过的摘要。 */
export async function extractInteractions(opts = {}) {
  const limit = Math.max(1, Math.min(80, Number(opts.limit) || 15))
  const rows = readJsonl(SUMMARY)
  if (!rows.length) return { ok: false, error: '摘要索引是空的' }
  const done = loadDone()
  const todo = []
  for (let i = rows.length - 1; i >= 0 && todo.length < limit; i -= 1) {
    const row = rows[i]
    const id = String(row.path || '') + '#' + String(row.line ?? i)
    if (done.has(id)) continue
    const text = [row.summary, row.conclusion, ...(row.heads || [])].filter(Boolean).join('。')
    if (text.trim().length < 20) {
      done.add(id)
      continue
    }
    todo.push({ id, text })
  }
  if (!todo.length) return { ok: true, scanned: 0, added: 0, note: '没有新条目要抽' }

  const added = []
  const edges = []
  let failed = 0
  for (const item of todo) {
    const arr = await askModel(item.text)
    if (arr === null) {
      failed += 1
      continue
    }
    for (const p of arr) {
      const who = String(p?.who || '').trim().slice(0, 60)
      const what = String(p?.what || '').trim().slice(0, 120)
      const action = String(p?.action || '').trim().slice(0, 80)
      const result = String(p?.result || '').trim().slice(0, 120)
      if (!who || !action) continue
      const kind = ['person', 'item', 'event', 'place'].includes(p?.kind) ? p.kind : 'event'
      const at = new Date().toISOString()
      added.push({ at, who, kind, what, action, result, source: item.id, by: 'night-interact' })
      edges.push({ id: `e-int-${crypto.createHash('sha1').update(who + what + action).digest('hex').slice(0, 12)}`, ts: at, cause: `${who}${what ? '对' + what : ''}${action}`, effect: result || '（无记录）', tags: [kind], source: item.id, by: 'night-interact' })
    }
    done.add(item.id)
    if (added.length >= 100) break
  }
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    if (added.length) fs.appendFileSync(INTERACT_FILE, added.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    if (edges.length) fs.appendFileSync(CAUSAL_FILE, edges.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  } catch (e) {
    return { ok: false, error: `写 interactions.jsonl 失败：${e?.message ?? e}`, added: 0 }
  }
  saveDone(done)
  return { ok: true, scanned: todo.length, added: added.length, edges: edges.length, failed, model: GEN_MODEL }
}
