// 2026-12-19 master 定「统一意图台面」：各调度器（master 交代、桥待办、回话闸承诺、轨道预排、日程变量、自动任务）
// 都往这一张台上登记意图，只有最高优先级的 active 那条能发出去，低的标 superseded，不再各跑各的互相拉扯。
// 文件：~/.dsh/yuyu/state/intent-board.json —— { intents: [...] }
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const BOARD_FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'intent-board.json')

// 优先级：master 当场交代 > 桥待办 > 回话闸承诺 > 轨道预排 > 日程变量 > 自动任务
export const PRIORITY = { master: 100, bridge: 80, 'reply-gate': 60, track: 40, schedule: 30, auto: 20, var: 10 }

export function loadBoard(file = BOARD_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (j && Array.isArray(j.intents)) return j
  } catch {}
  return { intents: [] }
}

export function saveBoard(board, file = BOARD_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(board), 'utf8')
    return true
  } catch { return false }
}

export function priorityOf(source = '', explicit = undefined) {
  if (Number.isFinite(explicit)) return explicit
  return PRIORITY[source] ?? 10
}

const sameAction = (a, b) => a && b && a.tool === b.tool && JSON.stringify(a.args || {}) === JSON.stringify(b.args || {})

// 登记一条意图：同动作去重；有更高优先级 active 时新条被 dropped；否则把低优先级的 active 顶成 superseded
export function addIntent(intent, { file = BOARD_FILE, now = Date.now() } = {}) {
  const board = loadBoard(file)
  const p = priorityOf(intent.source, intent.priority)
  const next = {
    id: String(intent.id || ('in-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6))),
    source: String(intent.source || 'auto'),
    kind: String(intent.kind || 'world_do'),
    tool: String(intent.tool || 'world_do'),
    args: intent.args && typeof intent.args === 'object' ? intent.args : {},
    priority: p,
    dueAt: Number(intent.dueAt ?? now),
    expiresAt: Number(intent.expiresAt ?? (now + 10 * 60_000)),
    status: 'active',
    reason: String(intent.reason || ''),
    createdAt: now,
    updatedAt: now,
  }
  // 同动作的旧 active 直接合并
  const dup = board.intents.find((x) => x.status === 'active' && sameAction(x, next))
  if (dup) {
    dup.updatedAt = now
    dup.dueAt = Math.min(Number(dup.dueAt || now), next.dueAt)
    dup.expiresAt = Math.max(Number(dup.expiresAt || 0), next.expiresAt)
    if (next.priority > Number(dup.priority || 0)) { dup.priority = next.priority; dup.source = next.source }
    saveBoard(board, file)
    return dup
  }
  const higher = board.intents.find((x) => x.status === 'active' && Number(x.priority || 0) > p && Number(x.expiresAt || 0) > now)
  if (higher) {
    next.status = 'dropped'
    next.reason = `被更高优先级「${higher.source}:${higher.tool}」顶掉`
    board.intents.push(next)
    saveBoard(board, file)
    return next
  }
  for (const x of board.intents) {
    if (x.status === 'active' && Number(x.priority || 0) < p && Number(x.expiresAt || 0) > now) {
      x.status = 'superseded'
      x.reason = `被「${next.source}:${next.tool}」顶掉`
      x.updatedAt = now
    }
  }
  board.intents.push(next)
  saveBoard(board, file)
  return next
}

export function activeIntent(file = BOARD_FILE, now = Date.now()) {
  const board = loadBoard(file)
  const list = board.intents.filter((x) => x.status === 'active' && Number(x.expiresAt || 0) > now)
  if (!list.length) return null
  return list.sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0) || Number(a.dueAt || 0) - Number(b.dueAt || 0))[0]
}

export function dueIntents(file = BOARD_FILE, now = Date.now()) {
  const board = loadBoard(file)
  return board.intents.filter((x) => x.status === 'active' && Number(x.expiresAt || 0) > now && Number(x.dueAt || 0) <= now)
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0))
}

export function dropIntent(id, status = 'done', note = '', { file = BOARD_FILE, now = Date.now() } = {}) {
  const board = loadBoard(file)
  const x = board.intents.find((i) => i.id === id)
  if (!x) return null
  x.status = status
  x.reason = note || x.reason
  x.updatedAt = now
  saveBoard(board, file)
  return x
}

// 2026-12-19 接入：桥待办（~/.dsh/yuyu/tasks.json 里没做完的）也上台面。
// 只登记「有这么一条活、优先级 80」，不给执行器当动作跑（tool 留 '(notice)'），
// 作用是把桥里的活摆到变量/自动任务前面，别再被低优先级的提示插话。
export const TASKS_FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json')

export function syncBridge({ file = BOARD_FILE, tasksFile = TASKS_FILE, now = Date.now() } = {}) {
  let tasks = []
  try {
    const j = JSON.parse(fs.readFileSync(tasksFile, 'utf8'))
    tasks = Array.isArray(j) ? j : (Array.isArray(j.tasks) ? j.tasks : [])
  } catch { return [] }
  const out = []
  for (const t of tasks) {
    if (!t || t.done === true || String(t.status || '') === 'done') continue
    const id = 'br-' + String(t.id || t.at || t.text || '').slice(0, 40)
    out.push(addIntent({
      id, source: 'bridge', kind: 'bridge', tool: '(notice)',
      args: { text: String(t.text || t.title || t.command || '').slice(0, 120) },
      dueAt: Number(t.at || now), expiresAt: now + 30 * 60_000,
      reason: '桥待办', priority: PRIORITY.bridge,
    }, { file, now }))
  }
  return out
}

// 轨道当前那一步也摆上台面（只做优先级占位，不替代轨道自己的执行）
export function syncTrack(track = [], { file = BOARD_FILE, now = Date.now() } = {}) {
  const cur = (Array.isArray(track) ? track : []).find((s) => s && (s.state === 'running' || s.state === 'pending'))
  if (!cur) return null
  return addIntent({
    id: 'tk-' + String(cur.i ?? cur.at ?? cur.text ?? '').slice(0, 30),
    source: 'track', kind: 'track', tool: '(notice)',
    args: { text: String(cur.text || '').slice(0, 120) },
    dueAt: now, expiresAt: now + 30 * 60_000, reason: '轨道当前步',
  }, { file, now })
}
