/**
 * causal-extract.mjs —— 夜间因果抽取（2026-12-05 master 定：时效性不重要，全放半夜）
 *
 * 用本地 Ollama 的 qwen2.5:1.5b（0 成本，慢点无所谓，半夜跑）从摘要条目里抽「因→果」，
 * 写进 causal.jsonl，跟 interact.mjs / slim-context 的因果标签同一个库。
 *
 * 只抽没抽过的（state/causal-extracted.json 记已处理 id）；抽不出就跳过，不硬编。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const OLLAMA = process.env.DSH_OLLAMA_URL || 'http://127.0.0.1:11434'
const GEN_MODEL = process.env.DSH_CAUSAL_MODEL || 'qwen2.5:1.5b'
const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(os.homedir(), '.dsh', 'im', 'shared', '索引', '摘要.jsonl')
const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')
const DONE_FILE = path.join(INDEX_DIR, 'causal-extracted.json')
const TIMEOUT_MS = 120000 // 1.5b 慢，给足两分钟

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
  } catch {
    // 写不了就下次重抽，幂等
  }
}

function keyOf(cause, effect) {
  return crypto.createHash('sha1').update(`${cause}\u0000${effect}`).digest('hex').slice(0, 16)
}

async function askModel(text) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const prompt =
      '从下面这段话里抽取因果关系。只输出 JSON 数组，每项 {"cause":"原因","effect":"结果"}；' +
      '没有明确因果就输出 []。不要解释。\n\n' + String(text || '').slice(0, 1200)
    const r = await fetch(`${OLLAMA}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: GEN_MODEL, prompt, stream: false, options: { temperature: 0.1, num_predict: 300 } }),
      signal: ctl.signal,
    })
    if (!r.ok) return null
    const j = await r.json()
    const raw = String(j.response || '')
    const m = raw.match(/\[[\s\S]*\]/)
    if (!m) return []
    const arr = JSON.parse(m[0])
    return Array.isArray(arr) ? arr : []
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 抽一轮：取最近 limit 条没抽过的摘要，逐条抽因果。
 * @param {{limit?:number}} opts
 */
export async function extractCausal(opts = {}) {
  const limit = Math.max(1, Math.min(80, Number(opts.limit) || 20))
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

  const existing = new Set(readJsonl(CAUSAL_FILE).map((e) => keyOf(e.cause || '', e.effect || '')))
  const added = []
  let failed = 0
  for (const item of todo) {
    const pairs = await askModel(item.text)
    if (pairs === null) {
      failed += 1
      continue // 模型不通，下次再抽
    }
    for (const p of pairs) {
      const cause = String(p?.cause || '').trim().slice(0, 200)
      const effect = String(p?.effect || '').trim().slice(0, 200)
      if (cause.length < 4 || effect.length < 4) continue
      const k = keyOf(cause, effect)
      if (existing.has(k)) continue
      existing.add(k)
      added.push({ id: `e-auto-${k}`, ts: new Date().toISOString(), cause, effect, tags: [], source: item.id, by: 'night-causal' })
    }
    done.add(item.id)
    if (added.length >= 200) break
  }
  if (added.length) {
    try {
      fs.mkdirSync(INDEX_DIR, { recursive: true })
      fs.appendFileSync(CAUSAL_FILE, added.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    } catch (e) {
      return { ok: false, error: `写 causal.jsonl 失败：${e?.message ?? e}`, added: 0 }
    }
  }
  saveDone(done)
  return { ok: true, scanned: todo.length, added: added.length, failed, model: GEN_MODEL }
}
