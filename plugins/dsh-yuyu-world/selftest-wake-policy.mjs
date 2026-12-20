// 2026-12-16 事件分级 + 安静时段（学鱼铃 eventModes）自测
import assert from 'node:assert/strict'
import { shouldWakeFor, inQuietHours, DEFAULT_MODES } from './lib/notify-kinds.mjs'

let pass = 0
const ok = (name, fn) => { fn(); pass++; console.log('  ✓', name) }
const bj = (h, m = 0) => Date.UTC(2026, 11, 16, h - 8, m)

ok('默认表：急事 wake，like/feed silent', () => {
  assert.equal(DEFAULT_MODES.talk, 'wake')
  assert.equal(DEFAULT_MODES.work, 'wake')
  assert.equal(DEFAULT_MODES.like, 'silent')
  assert.equal(DEFAULT_MODES.feed, 'silent')
})
ok('eventModes 可把急事改静默', () => {
  const v = shouldWakeFor({ kind: 'message' }, { now: bj(12), lastWakeAt: 0, gapMin: 7, modes: { message: 'silent' } })
  assert.equal(v.wake, false)
})
ok('eventModes 可把静默改叫醒', () => {
  const v = shouldWakeFor({ kind: 'like' }, { now: bj(12), lastWakeAt: 0, gapMin: 7, modes: { like: 'wake' } })
  assert.equal(v.wake, true)
})
ok('quiet 时段：不急的静默，work 照叫', () => {
  assert.equal(inQuietHours(bj(23, 30), { quietStart: '23:00', quietEnd: '07:00' }), true)
  assert.equal(inQuietHours(bj(12), { quietStart: '23:00', quietEnd: '07:00' }), false)
  const quiet = { quietStart: '23:00', quietEnd: '07:00' }
  assert.equal(shouldWakeFor({ kind: 'arrive' }, { now: bj(23, 30), ...quiet }).wake, false)
  assert.equal(shouldWakeFor({ kind: 'work' }, { now: bj(23, 30), ...quiet }).wake, true)
})
ok('不认识的 kind 仍跳过', () => {
  assert.equal(shouldWakeFor({ kind: 'weird' }, { now: bj(12) }).wake, false)
})
console.log(`\n通过 ${pass} 条`)
