// 2026-12-19 master 定（回话闸 B 方案）：回话里承诺要做的事 → 结构化落盘 → wake-tick 每拍由执行器直接补发，不靠模型再记得。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addIntent, activeIntent, dueIntents, dropIntent } from './intent-board.mjs'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'action-promises.json')

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { return [] }
}
function save(arr) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(arr, null, 1), 'utf8')
}

// 只做能确定的两类动作：上零工（world_do work）、去已知地点（world_go place）。拿不准一律返回 null，不猜。
export function extractAction(text) {
  const s = String(text || '')
  if (/(上零工|打零工|上个班|去打工|去上工)/.test(s) && /(这就去|现在去|下班就|等下|待会|回头|去上|去打工)/.test(s)) {
    return { tool: 'world_do', args: { id: 'work' } }
  }
  let ids = {}
  try { ids = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'place-ids.json'), 'utf8')) } catch { return null }
  const entries = []
  for (const [k, v] of Object.entries(ids)) {
    if (!v || !v.id) continue
    if (v.name) entries.push([String(v.name), String(v.id)])
    entries.push([String(k), String(v.id)])
  }
  entries.sort((a, b) => b[0].length - a[0].length)
  for (const [name, id] of entries) {
    if (!name || name.length < 2) continue
    let i = s.indexOf(name)
    while (i >= 0) {
      const before = s.slice(Math.max(0, i - 8), i)
      const flat = before.replace(/[，、\s]/g, '')
      const goVerb = /(去|到|回|动身|出发|往)$/.test(flat) || /(去|到|回|动身|出发|往)[^。！？\n]{0,4}$/.test(before)
      const neg = /(别|不要|不去|不用|甭)$/.test(flat)
      if (goVerb && !neg) return { tool: 'world_go', args: { place: id } }
      i = s.indexOf(name, i + 1)
    }
  }
  return null
}

export function addActionPromise({ text, at = Date.now() + 60 * 1000 } = {}) {
  const act = extractAction(text)
  if (!act) return null
  const list = load()
  const key = JSON.stringify(act)
  if (list.some((x) => x.status === 'pending' && JSON.stringify({ tool: x.tool, args: x.args }) === key)) return null
  const item = { id: 'ap-' + Date.now().toString(36), at, tool: act.tool, args: act.args, status: 'pending', text: String(text || '').slice(0, 80) }
  list.push(item)
  save(list)
  // 2026-12-19 统一意图台面：回话闸承诺也上台，跟 master/桥/轨道/日程比优先级
  try {
    const r = addIntent({ id: item.id, source: 'reply-gate', kind: 'world', tool: act.tool, args: act.args, dueAt: at, expiresAt: at + 10 * 60_000, reason: item.text })
    if (r && r.status === 'dropped') item.status = 'dropped'
  } catch {}
  return item
}

export async function runDueActionPromises(callMcpTool, now = Date.now(), log = () => {}) {
  const list = load()
  const due = list.filter((x) => x.status === 'pending' && Number(x.at) <= now)
  for (const it of due) {
    // 统一意图台面：台上最高优先级的不是这条 → 让路（被 master/桥顶掉就标 dropped，不抢发）
    try {
      const top = activeIntent(undefined, now)
      if (top && top.id !== it.id) {
        const mine = dueIntents(undefined, now).find((d) => d.id === it.id)
        if (!mine) { it.status = 'dropped'; it.doneAt = now; it.error = `让位给 ${top.source}:${top.tool}`; log(`回话闸执行器让位：${top.source}:${top.tool}（${top.reason || ''}）`); continue }
      }
    } catch {}
    try {
      const out = await callMcpTool(it.tool, it.args)
      it.status = 'done'
      it.doneAt = now
      it.result = String(out || '').slice(0, 120)
      try { dropIntent(it.id, 'done', '回话闸执行器补发成功') } catch {}
      log(`回话闸执行器补发：${it.tool} ${JSON.stringify(it.args)} → ${it.result.slice(0, 60)}`)
    } catch (e) {
      it.status = 'failed'
      it.doneAt = now
      it.error = String((e && e.message) || e).slice(0, 160)
      try { dropIntent(it.id, 'failed', it.error) } catch {}
      log(`回话闸执行器补发失败：${it.tool} ${JSON.stringify(it.args)} → ${it.error.slice(0, 80)}`)
    }
  }
  if (due.length) save(list)
  return due.length
}

export { FILE as ACTION_PROMISES_FILE }
