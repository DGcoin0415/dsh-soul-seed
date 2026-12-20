import assert from 'node:assert'
import {
  parseBlockedUntil, isSigBlocked, gateAction, pickCandidate,
  nextCheckAt, freshness, stalePlugin, shadowTurn,
} from './lib/runner.mjs'

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + ' → ' + (e && e.message)) }
}

const now = new Date('2026-12-18T20:30:00+08:00').getTime()

ok('1 冷却中同一动作不选，换下一个', () => {
  const wake = { blocked: { 'world_do|{"id":"work"}': now + 10 * 60000 } }
  const pool = [{ action: { kind: 'do', id: 'work' } }, { action: { kind: 'do', id: 'eat-rice' } }]
  const r = pickCandidate(pool, { wake, now, allowedDo: ['work', 'eat-rice'] })
  assert.equal(r.picked.action.id, 'eat-rice')
  assert.equal(r.skipped[0].reason, '冷却中')
})

ok('2 「最早 HH:MM」解析成解禁点', () => {
  const t = parseBlockedUntil('人手够了（8/8），最早 18:00 有人下班', now)
  assert.equal(new Date(t).getHours(), 18)
  assert.ok(t > now)
})

ok('3 白名单外的动作一律拒', () => {
  const g = gateAction({ kind: 'do', id: 'feast' }, { allowedDo: ['work'] })
  assert.equal(g.ok, false)
  assert.match(g.reason, /白名单/)
})

ok('4 没白名单就整个拒（保守）', () => {
  assert.equal(gateAction({ kind: 'do', id: 'work' }, {}).ok, false)
})

ok('5 低电不许跑远处、回家可以', () => {
  assert.equal(gateAction({ kind: 'go', place: 'beach-n' }, { battery: 20 }).ok, false)
  assert.equal(gateAction({ kind: 'go', place: 'home' }, { battery: 20 }).ok, true)
})

ok('6 花钱超上限不发', () => {
  assert.equal(gateAction({ kind: 'do', id: 'buy-bait', cost: 30 }, { allowedDo: ['buy-bait'], spendToday: 110, maxSpend: 120 }).ok, false)
})

ok('7 状态过期要先重拉', () => {
  const wake = { lastCall: { at: now - 5 * 60000 } }
  const r = shadowTurn({ wake, pool: [], ctx: {}, now })
  assert.equal(r.needNow, true)
})

ok('8 候选全废给下次检查时间，且不会无限近', () => {
  const skip = [{ reason: '冷却中', until: now + 7 * 60000 }]
  assert.equal(nextCheckAt(skip, now), now + 7 * 60000)
  assert.equal(nextCheckAt([], now), now + 180000)
})

ok('9 插件比进程新 → 告警', () => {
  assert.equal(stalePlugin(now, now - 60000), true)
  assert.equal(stalePlugin(now - 60000, now), false)
})

console.log(fail ? `\n${pass} 通过 / ${fail} 失败` : `\n全部通过：${pass} 条`)
process.exit(fail ? 1 : 0)
