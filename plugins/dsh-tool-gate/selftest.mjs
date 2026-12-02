// dsh-tool-gate 自检：闲置收回的三条核心语义 + 开关/缺省值。
// 跑法：node selftest.mjs（不联网、不启动 DSH、不写 ~/.dsh/im）
import assert from 'node:assert/strict'
import { minutesForGroup, normalizeIdle, shouldIdleClose } from './index.js'

const MIN = 60000
const NOW = Date.UTC(2026, 10, 30, 4, 0, 0)
const def = normalizeIdle(null, null)

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`  FAIL ${name}`)
    console.error(`       ${err.message}`)
    process.exitCode = 1
  }
}
const close = (usedAgoMs, usedTurn, turn, cfg = def, busy = false) =>
  shouldIdleClose(NOW - usedAgoMs, usedTurn, NOW, turn, cfg, busy)

console.log('dsh-tool-gate selftest')

// —— 用例 1：刚用完立刻检查，绝不关 ——
ok('刚用完（0 秒，同一轮）不关', () => assert.equal(close(0, 7, 7), false))
ok('刚用完（10 秒，差 1 轮）不关', () => assert.equal(close(10e3, 7, 8), false))
ok('29 分 59 秒不关（没到 30 分钟）', () => assert.equal(close(30 * MIN - 1000, 3, 9), false))

// —— 用例 2：超过 30 分钟才关 ——
ok('超过 30 分钟（31 分、隔了 2 轮）才关', () => assert.equal(close(31 * MIN, 3, 5), true))
ok('正好 30 分钟就关', () => assert.equal(close(30 * MIN, 3, 6), true))
ok('idleMinutes 调成 5 后 6 分钟就关', () =>
  assert.equal(close(6 * MIN, 3, 6, normalizeIdle({ minutes: 5 })), true))

// —— 用例 3：正在用的组不关 ——
ok('超过 30 分钟但本轮刚用过，不关', () => assert.equal(close(40 * MIN, 9, 9), false))
ok('超过 30 分钟但上一轮刚用过，不关', () => assert.equal(close(40 * MIN, 9, 10), false))
ok('超过 30 分钟但别的会话/子代理刚用过，不关', () => assert.equal(close(40 * MIN, 1, 20, def, true), false))

// —— 开关与缺省值 ——
ok('autoClose:false 永不自动关', () => assert.equal(close(999 * MIN, 0, 99, normalizeIdle(null, { autoClose: false })), false))
ok('老配置 idle.enabled:false 仍兼容', () => assert.equal(close(999 * MIN, 0, 99, normalizeIdle({ enabled: false, minutes: 1 })), false))
ok('缺省 autoClose=true、idleMinutes=30', () => {
  assert.equal(def.autoClose, true)
  assert.equal(def.idleMinutes, 30)
})
ok('顶层 idleMinutes 优先于老 idle.minutes', () =>
  assert.equal(normalizeIdle({ minutes: 60 }, { idleMinutes: 5 }).idleMinutes, 5))
ok('非法 idleMinutes 回退 30', () =>
  assert.equal(normalizeIdle({ minutes: -5 }).idleMinutes, 30))
// —— 按组的闲置时间 ——
ok('组内配置生效：修图 15 分钟就关', () =>
  assert.equal(shouldIdleClose(NOW - 16 * MIN, 0, NOW, 99, def, false, '修图'), true))
ok('组内配置生效：修图 14 分钟不关', () =>
  assert.equal(shouldIdleClose(NOW - 14 * MIN, 0, NOW, 99, def, false, '修图'), false))
ok('组内配置生效：后台任务 45 分钟不关、61 分钟才关', () => {
  assert.equal(shouldIdleClose(NOW - 45 * MIN, 0, NOW, 99, def, false, '后台任务'), false)
  assert.equal(shouldIdleClose(NOW - 61 * MIN, 0, NOW, 99, def, false, '后台任务'), true)
})
ok('没配的组走默认 30 分钟', () => {
  assert.equal(shouldIdleClose(NOW - 29 * MIN, 0, NOW, 99, def, false, '没列到的组'), false)
  assert.equal(shouldIdleClose(NOW - 31 * MIN, 0, NOW, 99, def, false, '没列到的组'), true)
})
ok('minutesForGroup：组里有配置用组里的，没配用顶层 idleMinutes', () => {
  assert.equal(minutesForGroup(def, '修图'), 15)
  assert.equal(minutesForGroup(def, '乱七八糟'), 30)
  assert.equal(minutesForGroup(normalizeIdle(null, { idleMinutes: 12 }), '乱七八糟'), 12)
  assert.equal(minutesForGroup(normalizeIdle(null, { idleMinutesByGroup: { 修图: 90 } }), '修图'), 90)
})
ok('lastUsedMs 坏掉时不关（不误伤）', () =>
  assert.equal(shouldIdleClose(NaN, 0, NOW, 99, def), false))
ok('时间倒退（now < lastUsed）不关', () =>
  assert.equal(shouldIdleClose(NOW + MIN, 0, NOW, 99, def), false))

const total = passed + (process.exitCode ? 1 : 0)
console.log(process.exitCode ? 'selftest 失败' : `selftest 通过：${passed} 条用例`)
void total
