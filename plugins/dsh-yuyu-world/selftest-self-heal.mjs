/**
 * 鱼世界插件 · 自愈白名单自测（2026-12-16）
 * 跑法：node selftest-self-heal.mjs （在插件目录下）
 * 纯本地：全用注入 IO，不读真 wake.json / schedule.json / owner.json，不发请求。
 */
import assert from 'node:assert/strict'
import {
  decideWakePatch,
  expireStaleRetries,
  decideAuthDiag,
  decideOwnerFallback,
  wakeUpAtFromSchedule,
  classifyAuthError,
  runSelfHeal,
} from './lib/self-heal.mjs'

let pass = 0
let fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('  ok  ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + '\n       ' + (e?.message || e))
  }
}

const NOW = Date.parse('2026-12-16T08:30:00+08:00')
const schedule = { routines: [{ id: 'wake-up', at: '07:30' }] }
const sleepingText = '你在：家 客厅\n在做：睡觉（23:00 结束）'
const awakeText = '你在：去望屿渡口的路上\n在做：送外卖'
const makeLogs = () => []

// ---------- 1) 补叫醒 ----------
await test('白名单1：该补叫醒会补（world_do wake 一次 + 记账 + 日志）', async () => {
  const now = Date.parse('2026-12-16T08:30:00+08:00')
  const wake = { lastNowText: sleepingText, selfHeal: {} }
  const calls = []
  const logs = []
  let saved = 0
  const out = await runSelfHeal({
    wake,
    now: () => now,
    nowText: sleepingText,
    schedule,
    callMcpTool: async (tool, args) => { calls.push({ tool, args }); return '好的，你醒来了' },
    saveWake: () => { saved++ },
    appendLog: (e) => logs.push(e),
    reloadKey: () => '',
    owner: null,
    probeAgent: null,
  })
  assert.equal(out.wakePatch?.action, 'world_do wake')
  assert.equal(out.wakePatch?.result, 'sent')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { tool: 'world_do', args: { id: 'wake' } })
  assert.equal(wake.selfHeal.wakePatchDay, '2026-12-16')
  assert.ok(saved >= 1)
  assert.equal(logs.length, 1)
  assert.equal(logs[0].type, 'wake-patch')
  assert.equal(logs[0].result, 'sent')
})

await test('白名单1：已补过当天不重复', async () => {
  const now = Date.parse('2026-12-16T09:00:00+08:00')
  const wake = { lastNowText: sleepingText, selfHeal: { wakePatchDay: '2026-12-16' } }
  const calls = []
  const logs = []
  await runSelfHeal({
    wake,
    now: () => now,
    nowText: sleepingText,
    schedule,
    callMcpTool: async (tool, args) => { calls.push({ tool, args }); return 'ok' },
    appendLog: (e) => logs.push(e),
  })
  assert.equal(calls.length, 0)
  assert.equal(logs.length, 0)
  assert.equal(decideWakePatch({ nowText: sleepingText, schedule, wake, now }).reason, 'already-patched')
})

await test('白名单1：时间窗外（未到点 / 超过 2 小时 / 不在睡觉）都不动', async () => {
  const before = Date.parse('2026-12-16T07:00:00+08:00')
  const late = Date.parse('2026-12-16T10:00:00+08:00')
  const wake = { lastNowText: sleepingText, selfHeal: {} }
  assert.equal(decideWakePatch({ nowText: sleepingText, schedule, wake, now: before }).reason, 'before-wake-up')
  assert.equal(decideWakePatch({ nowText: sleepingText, schedule, wake, now: late }).reason, 'outside-window')
  assert.equal(decideWakePatch({ nowText: awakeText, schedule, wake, now: NOW }).reason, 'not-sleeping')
  // 2 小时边界内仍算窗内（07:30 + 2h = 09:30）
  const edge = Date.parse('2026-12-16T09:30:00+08:00')
  assert.equal(decideWakePatch({ nowText: sleepingText, schedule, wake, now: edge }).action, 'wake')
  // 缺 schedule / 没有 wake-up 例行走默认 07:30
  assert.equal(wakeUpAtFromSchedule(null), '07:30')
  assert.equal(wakeUpAtFromSchedule({ routines: [] }), '07:30')
  const calls = []
  await runSelfHeal({
    wake,
    now: () => late,
    nowText: sleepingText,
    schedule,
    callMcpTool: async (tool, args) => { calls.push({ tool, args }); return 'ok' },
  })
  assert.equal(calls.length, 0)
})

// ---------- 2) 清过期重试 ----------
await test('白名单2：过期重试会清（>30 分钟 retry 才清，普通待办不动）', async () => {
  const now = Date.parse('2026-12-16T08:30:00+08:00')
  const wake = {
    selfHeal: {},
    manualTasks: [
      { id: 'old-retry', retry: true, done: false, stage: '', createdAt: now - 31 * 60_000 },
      { id: 'fresh-retry', retry: true, done: false, stage: '', createdAt: now - 29 * 60_000 },
      { id: 'old-normal', retry: false, done: false, stage: '', createdAt: now - 40 * 60_000 },
    ],
  }
  assert.equal(expireStaleRetries(wake, now), 1)
  assert.equal(wake.manualTasks[0].done, true)
  assert.equal(wake.manualTasks[0].stage, 'expired')
  assert.equal(wake.manualTasks[1].done, false)
  assert.equal(wake.manualTasks[2].done, false)

  // runSelfHeal 每拍清一次并写日志；下一拍没得清就不重复写
  const wake2 = {
    selfHeal: {},
    manualTasks: [{ id: 'old-retry', retry: true, done: false, stage: '', createdAt: now - 45 * 60_000 }],
  }
  const logs = []
  const out1 = await runSelfHeal({
    wake: wake2,
    now: () => now,
    nowText: awakeText,
    schedule,
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out1.staleRetry, 1)
  assert.equal(logs.length, 1)
  assert.equal(logs[0].type, 'stale-retry')
  const out2 = await runSelfHeal({
    wake: wake2,
    now: () => now,
    nowText: awakeText,
    schedule,
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out2.staleRetry, 0)
  assert.equal(logs.length, 1)
})

// ---------- 3) 鉴权/搬家错只诊断 ----------
await test('白名单3：鉴权错只记诊断+重读 fw.env，不盲改规则/URL，不重复记', async () => {
  const now = Date.parse('2026-12-16T08:30:00+08:00')
  const fakeKey = 'SECRET_KEY_SHOULD_NOT_LEAK'
  assert.equal(classifyAuthError('鱼的世界 HTTP 401：unauthorized'), 'auth')
  assert.equal(classifyAuthError('HTTP 403 forbidden'), 'auth')
  assert.equal(classifyAuthError('鱼的世界工具执行失败：[E_MOVED] 已搬新址'), 'moved')
  assert.equal(classifyAuthError('库存里的密钥不够'), 'auth')
  assert.equal(classifyAuthError('[E_RULE] 你已经在路上了'), '')

  const scheduleBefore = JSON.stringify(schedule)
  const wake = {
    selfHeal: {},
    lastFail: { sig: 'world_go|{}', at: now - 1000, err: '鱼的世界 HTTP 401：unauthorized' },
  }
  const logs = []
  const calls = []
  let reloads = 0
  const out = await runSelfHeal({
    wake,
    now: () => now,
    nowText: awakeText,
    schedule,
    callMcpTool: async (tool, args) => { calls.push({ tool, args }); return 'ok' },
    reloadKey: () => { reloads++; return fakeKey },
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out.auth?.kind, 'auth')
  assert.equal(out.auth?.result, 'reloaded-key-present')
  assert.equal(reloads, 1)
  assert.equal(calls.length, 0)
  assert.equal(logs.length, 1)
  assert.equal(logs[0].type, 'auth-diagnose')
  assert.equal(logs[0].action, 'reload-fw.env')
  assert.equal(JSON.stringify(logs).includes(fakeKey), false, '日志不能泄露密钥')
  assert.equal(JSON.stringify(schedule), scheduleBefore, '不能改规则/schedule')
  assert.equal(wake.lastFail.err.includes('401'), true, '不改原错误记录')

  // 同一条 lastFail 第二拍只认已诊断、不再重读/再写日志
  const out2 = await runSelfHeal({
    wake,
    now: () => now,
    nowText: awakeText,
    schedule,
    reloadKey: () => { reloads++; return fakeKey },
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out2.auth, null)
  assert.equal(reloads, 1)
  assert.equal(logs.length, 1)
  // 纯决策也认得 E_MOVED
  assert.equal(decideAuthDiag({ lastFail: { at: now, err: '[E_MOVED] 搬家了' }, selfHeal: {} })?.kind, 'moved')
})

// ---------- 4) owner 掉线 ----------
await test('白名单4：owner 判不了只诊断，不瞎认领/不回落', async () => {
  const now = Date.parse('2026-12-16T08:30:00+08:00')
  const owner = { sessionId: 'session-owner', at: now - 3600_000 }
  const ownerSnapshot = JSON.stringify(owner)
  const wake = {
    selfHeal: {},
    learnedAgentId: 'session-other',
    learnedAt: now - 60_000,
    recentAgents: { 'session-other': now - 60_000 },
  }
  const logs = []
  const out = await runSelfHeal({
    wake,
    now: () => now,
    nowText: awakeText,
    schedule,
    owner,
    probeAgent: () => null, // 拿不到可靠存活判据
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out.owner?.action, 'diagnose')
  assert.equal(out.owner?.reason, 'liveness-unknown')
  assert.equal(logs.length, 1)
  assert.equal(logs[0].type, 'owner-offline')
  assert.equal(logs[0].action, 'diagnose')
  assert.equal(logs[0].result, 'liveness-unknown')
  assert.equal(JSON.stringify(owner), ownerSnapshot, '不自动改 owner.json')
  assert.equal(wake.owner, undefined, '不在 wake 里乱认领 owner')
  // 没有 probeAgent 时同样只能诊断
  const wakeNoProbe = { selfHeal: {}, recentAgents: { 'session-other': now - 10_000 } }
  assert.equal(decideOwnerFallback({ owner, ownerAlive: null, wake: wakeNoProbe, now }).action, 'diagnose')
})

await test('白名单4：有可靠判据才回落最近活跃会话并记修复日志', async () => {
  const now = Date.parse('2026-12-16T08:30:00+08:00')
  const owner = { sessionId: 'session-owner', at: now - 3600_000 }
  const wake = {
    selfHeal: {},
    recentAgents: { 'session-old': now - 120_000, 'session-recent': now - 10_000 },
  }
  const logs = []
  const out = await runSelfHeal({
    wake,
    now: () => now,
    nowText: awakeText,
    schedule,
    owner,
    probeAgent: (id) => id !== 'session-owner',
    appendLog: (e) => logs.push(e),
  })
  assert.equal(out.owner?.action, 'fallback')
  assert.equal(out.owner?.candidateId, 'session-recent')
  assert.equal(logs.length, 1)
  assert.equal(logs[0].type, 'owner-offline')
  assert.equal(logs[0].action, 'fallback-to-recent')
  // 候选也判不出活着时只诊断
  const dec = decideOwnerFallback({ owner, ownerAlive: false, wake: { recentAgents: { 'session-x': now - 1000 } }, now })
  assert.equal(dec.action, 'fallback')
  assert.equal(dec.candidateId, 'session-x')
})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
