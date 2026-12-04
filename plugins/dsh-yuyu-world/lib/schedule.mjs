// 例行调度（2026-12-04 从 index.js 拆出）
// 职责：例行时刻计算与结果摘要——本轮/下一轮什么时候跑、跑成什么样。
// 纯函数，不摸游戏、不读文件；时间工具走 time.mjs。
import { atSlot, everySlotLatest, bjClock, bjDateKey } from './time.mjs'

function summarizeEntry(entry) {
  const parts = entry.steps.map((s) => `${s.tool}${s.ok ? '' : '（失败）'}`)
  return `${parts.join(' → ') || '（无步骤）'}｜${entry.ok ? '成功' : '有失败步骤'}`
}

function inWindow(when, now = Date.now()) {
  const spec = String(when || '').trim()
  if (!spec) return true
  const bj = new Date(now + 8 * 3600_000)
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
    if (!m) continue
    const from = Number(m[1]) * 60 + Number(m[2])
    const to = Number(m[3]) * 60 + Number(m[4])
    if (from <= to ? mins >= from && mins < to : mins >= from || mins < to) return true
  }
  return false
}

function dueSlot(routine, now) {
  if (!inWindow(routine.when, now)) return null
  if (routine.at) {
    const slot = atSlot(now, routine.at)
    if (slot != null && now >= slot) return slot
    return null
  }
  if (routine.every != null) return everySlotLatest(now, routine.every)
  return null
}

function describeNext(routine, now = Date.now()) {
  if (!routine.enabled) return '已停用'
  const due = dueSlot(routine, now)
  if (due != null) {
    const last = routine.lastRun ? Date.parse(routine.lastRun) : 0
    if (!(last >= due)) return `待跑（${bjClock(due)} 的槽）`
  }
  if (routine.at) {
    let slot = atSlot(now, routine.at)
    if (slot == null) return '时间格式错'
    if (slot <= now) slot += 86_400_000
    return `${bjDateKey(slot)} ${bjClock(slot)}`
  }
  const n = Number(routine.every)
  if (Number.isFinite(n) && n > 0) {
    const latest = everySlotLatest(now, n)
    if (latest == null) return '时间格式错'
    return `${bjDateKey(latest + n * 3600_000)} ${bjClock(latest + n * 3600_000)}`
  }
  return '未配置时间'
}

export { summarizeEntry, inWindow, dueSlot, describeNext }
