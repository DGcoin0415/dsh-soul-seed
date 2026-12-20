/**
 * runner-pool.mjs —— 给 runner 喂数据（2026-12-18 补接，主代理接手写的）
 *
 * runner.mjs 只做判断，这个模块只准备两样东西：
 *  ①候选池：来自 wake.manualTasks（桥里待办，master/会话明确点过的 world_do / world_go）
 *  ②ctx：白名单（就用候选池里的 id，池子外的动作一律不放行）、电量、当天花钱
 *
 * 只读 wake、只追加 jsonl。不发任何世界动作，不打开 execute。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function shadowFile(dir) {
  return path.join(dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'yuyu'), 'runner-shadow.jsonl')
}

/** "重试：world_go|{...}" / "world_do|{...}" → 候选；认不出返回 null（宁缺勿猜） */
export function parseTaskText(text) {
  const s = String(text || '')
  const m = s.match(/(world_do|world_go)\s*\|\s*(\{[\s\S]*\})/)
  if (!m) return null
  let args
  try { args = JSON.parse(m[2]) } catch { return null }
  if (!args || typeof args !== 'object') return null
  if (m[1] === 'world_do') {
    if (!args.id) return null
    const cost = Number(args.cost || 0)
    return { kind: 'do', id: String(args.id), cost: Number.isFinite(cost) ? cost : 0 }
  }
  if (!args.place) return null
  return { kind: 'go', place: String(args.place) }
}

/** 从桥里待办攒候选（同 kind+id 去重） */
export function buildPool(wake) {
  const out = []
  const seen = new Set()
  const list = Array.isArray(wake && wake.manualTasks) ? wake.manualTasks : []
  for (const t of list) {
    if (!t || t.done) continue
    const a = parseTaskText(t.text)
    if (!a) continue
    const sig = a.kind === 'do' ? 'do:' + a.id : 'go:' + a.place
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(a)
  }
  return out
}

/**
 * 日常候选（2026-12-18 master 定「全弄成自动的」）：
 * 只放「在世界清单里真出现过、且在家能做」的低风险动作，按钟点开闸。
 * 不编 id；时间窗一到才进池子，池子外的动作仍然被白名单拦住。
 */
export const DAILY = [
  { id: 'stretch', from: 7 * 60, to: 22 * 60 + 30 },
  { id: 'wash-up', from: 21 * 60 + 30, to: 23 * 60 + 59 },
  { id: 'sleep', from: 22 * 60 + 30, to: 23 * 60 + 59 },
  { id: 'read-manche-duchuan', from: 8 * 60, to: 21 * 60 },
]

/** 是不是在家（只看 world_now 正文，不猜） */
export function atHome(wake) {
  const s = String((wake && wake.lastNowText) || '')
  return /你在：家/.test(s)
}

/** 这一拍该不该由日常补候选（在家、且没在做别的事） */
export function dailyPool(wake, now = Date.now()) {
  if (!atHome(wake)) return []
  const s = String((wake && wake.lastNowText) || '')
  if (/在做：/.test(s) && !/在做：空闲|在做：睡觉/.test(s)) return []
  const d = new Date(now)
  const mins = d.getHours() * 60 + d.getMinutes()
  const out = []
  for (const it of DAILY) {
    if (mins >= it.from && mins <= it.to) out.push({ kind: 'do', id: it.id, cost: 0, daily: true })
  }
  return out
}

/** 桥待办 + 日常 合池（同 kind+id 去重，日常排在后面） */
export function buildPoolAll(wake, now = Date.now()) {
  const out = buildPool(wake)
  const seen = new Set(out.map((a) => (a.kind === 'do' ? 'do:' + a.id : 'go:' + a.place)))
  for (const a of dailyPool(wake, now)) {
    const sig = 'do:' + a.id
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(a)
  }
  return out
}

/** 从 world_now 正文里读电量；读不到返回 null（不猜） */
export function batteryOf(wake) {
  const m = String((wake && wake.lastNowText) || '').match(/电还有\s*(\d+)%/)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) ? n : null
}

/** 白名单 = 候选池里出现过的 id / 地点（宁可少放行，也不凭记忆编） */
export function buildCtx(wake, pool) {
  const dos = []
  const places = []
  for (const a of Array.isArray(pool) ? pool : []) {
    if (a.kind === 'do' && !dos.includes(a.id)) dos.push(a.id)
    if (a.kind === 'go' && !places.includes(a.place)) places.push(a.place)
  }
  const battery = batteryOf(wake)
  return {
    allowedDo: dos,
    allowedPlaces: places.length ? places.concat(['home', 'charge']) : places,
    battery: battery == null ? 100 : battery,
    batteryKnown: battery != null,
    spendToday: 0,
    maxSpend: 120,
  }
}

export function buildRunnerInput(wake) {
  const pool = buildPool(wake)
  return { pool, ctx: buildCtx(wake, pool) }
}

/** 一拍一行追加到 runner-shadow.jsonl；写不了就静默返回 false，不影响主链 */
export function appendShadow(shadow, extra = {}, dir) {
  try {
    const row = {
      t: new Date().toISOString(),
      needNow: !!(shadow && shadow.needNow),
      picked: (shadow && shadow.picked) || null,
      skipped: ((shadow && shadow.skipped) || []).slice(0, 5),
      ...extra,
    }
    const f = shadowFile(dir)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, JSON.stringify(row) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}
