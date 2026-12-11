// slim-context · 压缩账本（2026-12-06 master 定：不许重启就清零）
// 落盘到 ~/.dsh/slim-context/stats.json，按会话分开记，也能加总。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const file = () => path.join(os.homedir(), '.dsh', 'slim-context', 'stats.json')

export function load() {
  try {
    const o = JSON.parse(fs.readFileSync(file(), 'utf8'))
    if (!o || typeof o !== 'object') return { sessions: {}, updatedAt: 0 }
    if (!o.sessions || typeof o.sessions !== 'object') o.sessions = {}
    return o
  } catch {
    return { sessions: {}, updatedAt: 0 }
  }
}

function save(o) {
  try {
    const f = file()
    fs.mkdirSync(path.dirname(f), { recursive: true })
    const tmp = `${f}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(o, null, 2), 'utf8')
    fs.renameSync(tmp, f)
  } catch { /* 写不进去不影响压缩 */ }
}

/** 记一笔：sid 会话 id（完整或末 8 位都行）、chars 腾出字数、dropped 扔掉的条数 */
export function bump({ sid = '', chars = 0, dropped = 0, trims = 1 } = {}) {
  const o = load()
  const key = String(sid || 'unknown')
  const cur = o.sessions[key] || { trims: 0, dropped: 0, chars: 0, lastAt: 0 }
  cur.trims += trims
  cur.dropped += dropped
  cur.chars += chars
  cur.lastAt = Date.now()
  o.sessions[key] = cur
  o.updatedAt = Date.now()
  o.total = Object.values(o.sessions).reduce(
    (a, v) => ({ trims: a.trims + v.trims, dropped: a.dropped + v.dropped, chars: a.chars + v.chars }),
    { trims: 0, dropped: 0, chars: 0 },
  )
  save(o)
  return o.total
}

export function summary() {
  const o = load()
  const rows = Object.entries(o.sessions || {})
    .map(([sid, v]) => ({ sid, ...v }))
    .sort((a, b) => b.chars - a.chars)
  const total = rows.reduce(
    (a, v) => ({ trims: a.trims + v.trims, dropped: a.dropped + v.dropped, chars: a.chars + v.chars }),
    { trims: 0, dropped: 0, chars: 0 },
  )
  return { rows, total, updatedAt: o.updatedAt || 0 }
}
