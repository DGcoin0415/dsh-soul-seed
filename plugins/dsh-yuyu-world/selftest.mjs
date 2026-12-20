// dsh-yuyu-world 自测：纯本地，不联网、不发唤醒、不碰 ~/.dsh/yuyu 真文件（全用临时目录）。
// 跑法：node selftest.mjs   （退出码 0 = 全过）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  parseTasksDocument,
  parseTaskMarkdown,
  computePlan,
  mergePlanWakeAt,
  planToday,
  bjDateKey,
  plannerHealth,
  normalizeConfig,
} from './planner.js'
import { fnv1a, fingerprintOf, filterFresh, backlogHint } from './lib/wake-policy.mjs'
import { resolveTravelBy, bikeIsHere } from './lib/travel-by.mjs'

const results = []
function test(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL ${name}\n  ${e?.message || e}`)
  }
}
async function testAsync(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL ${name}\n  ${e?.message || e}`)
  }
}

// 北京 2026-11-29 16:00
const NOW = Date.UTC(2026, 10, 29, 8, 0, 0)
const TODAY = bjDateKey(NOW)

test('tasks.json 解析：只收今天和逾期，明天跳过', () => {
  const r = parseTasksDocument(
    {
      date: TODAY,
      items: [
        { text: '去修车铺问学徒', place: '修车铺' },
        { text: '明天去图书馆', date: '2026-11-30' },
        { text: '给鱼玉米回消息', kind: 'social' },
      ],
    },
    TODAY,
  )
  assert.equal(r.ok, true)
  assert.equal(r.items.length, 2)
  assert.equal(r.items[1].kind, 'social')
})

test('tasks.json 坏输入不抛，降级空计划', () => {
  const r = parseTasksDocument([], TODAY)
  assert.equal(r.ok, false)
  assert.equal(r.items.length, 0)
  assert.equal(parseTasksDocument(null, TODAY).items.length, 0)
})

test('任务.md 兜底：收待办、跳过明天、跳过已勾', () => {
  const md = ['# 任务', '- 去北堤钓鱼', '- [x] 已经办了的', '- 明天再说的事', '1. 去车行问学徒'].join('\n')
  const r = parseTaskMarkdown(md, TODAY)
  assert.equal(r.ok, true)
  assert.ok(r.items.length >= 2, JSON.stringify(r.items.map((x) => x.text)))
  assert.ok(!r.items.some((x) => x.text.includes('已经办了')))
  assert.ok(!r.items.some((x) => x.text.includes('明天')))
})

test('关门时间截断：赶不上关门就裁掉剩下的时间', () => {
  const tasks = [{ text: '去修车铺问学徒', place: '修车铺', estimateMin: 120 }]
  const business = { 修车铺: { travelMin: 10, closesMin: 17 * 60, closed: false, travelText: '步行 10 分钟' } }
  const plan = computePlan({ nowMs: NOW, tasks, business })
  const it = plan.items.find((x) => x.kind === 'task')
  assert.ok(it, '应该排上一条')
  assert.equal(it.truncated, true)
  assert.equal(it.closesMin, 17 * 60)
  assert.ok(it.endMin <= 17 * 60, `结束 ${it.endMin} 不能晚于关门`)
})

test('已经关门：直接裁掉留明天', () => {
  const tasks = [{ text: '去北坡菜园浇水', place: '北坡菜园' }]
  const business = { 北坡菜园: { travelMin: 10, closesMin: 12 * 60, closed: false } }
  const plan = computePlan({ nowMs: NOW, tasks, business })
  assert.equal(plan.items.filter((x) => x.kind === 'task').length, 0)
  assert.ok(plan.dropped.length >= 1)
  assert.match(plan.dropped[0].reason, /关门|来不及/)
})

test('睡觉硬边界：结束不能过 23:00 - 20 分钟', () => {
  const cfg = normalizeConfig({})
  assert.equal(cfg.sleepAt, '23:00')
  const tasks = [{ text: '通宵干大活', estimateMin: 600 }]
  const plan = computePlan({ nowMs: NOW, tasks, config: cfg })
  assert.equal(plan.items.filter((x) => x.kind === 'task').length, 0)
  assert.ok(plan.dropped.some((d) => /睡觉/.test(d.reason)))
  assert.ok(plan.hardEnd <= 23 * 60 - 20)
})

test('空清单不崩：只填空档、不超上限', () => {
  const cfg = normalizeConfig({})
  const plan = computePlan({ nowMs: NOW, tasks: [], config: cfg })
  // 没活时可填空档（跑外卖/打零工），但有上限、且都标成 filler
  assert.ok(plan.items.length <= cfg.maxFillers, `filler 超上限：${plan.items.length}`)
  assert.ok(plan.items.every((x) => x.kind === 'filler'))
  assert.equal(typeof plan.planText, 'string')
})

test('wakeAt 合并：睡觉条目置底、时间不被改', () => {
  const wakeAt = [
    { at: '12:00', text: '中午了，吃饭' },
    { at: '23:00', text: '该回家了，回去睡觉' },
  ]
  const plan = computePlan({ nowMs: NOW, tasks: [{ text: '去修车铺问学徒', place: '修车铺' }] })
  const merged = mergePlanWakeAt(wakeAt, plan, '23:00')
  assert.deepEqual(merged[merged.length - 1], { at: '23:00', text: '该回家了，回去睡觉' })
  const times = merged.map((x) => x.at)
  const sorted = [...times].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  assert.deepEqual(times, sorted, '除睡觉外必须按时间升序')
  assert.equal(merged.filter((x) => x.at === '23:00').length, 1)
})

test('wakeAt 合并：没有睡觉条目时补一条', () => {
  const merged = mergePlanWakeAt([], null, '23:30')
  assert.equal(merged.length, 1)
  assert.equal(merged[0].at, '23:30')
})

await testAsync('planToday dry-run：写 today-plan.json、幂等缓存', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-plan-'))
  const env = {
    DSH_YUYU_HOME: tmp,
    DSH_YUYU_WORKSPACE: tmp,
    DSH_YUYU_TASKS_FILE: path.join(tmp, 'tasks.json'),
    DSH_YUYU_TASKS: path.join(tmp, '任务.md'),
  }
  fs.writeFileSync(env.DSH_YUYU_TASKS_FILE, JSON.stringify({ date: TODAY, items: [{ text: '去修车铺问学徒', place: '修车铺' }] }))
  const first = await planToday({ nowMs: NOW, env })
  assert.equal(first.ok, true)
  assert.ok(first.plan && Array.isArray(first.plan.items))
  assert.ok(fs.existsSync(path.join(tmp, 'today-plan.json')))
  const second = await planToday({ nowMs: NOW, env })
  assert.equal(second.cached, true)
  const h = plannerHealth({ nowMs: NOW, env })
  assert.equal(h.ok, true, h.detail)
})

await testAsync('planToday 兜底：清单文件缺失也返回空计划不抛', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-plan-empty-'))
  const env = {
    DSH_YUYU_HOME: tmp,
    DSH_YUYU_WORKSPACE: tmp,
    DSH_YUYU_TASKS_FILE: path.join(tmp, 'nope.json'),
    DSH_YUYU_TASKS: path.join(tmp, 'nope.md'),
  }
  const r = await planToday({ nowMs: NOW, env })
  assert.equal(r.ok, true)
  assert.equal(Array.isArray(r.plan?.items), true)
})

// ---- 钓鱼补甩（autoRecast）：全假数据，不连网、不碰真目录 ----
// index.js 在 import 时按 DSH_YUYU_HOME 定目录，所以先指到临时目录再动态 import
const recastHome = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-recast-'))
process.env.DSH_YUYU_HOME = recastHome
process.env.DSH_YUYU_WORKSPACE = recastHome
const { _internals: I } = await import('./index.js')
const RECAST_CFG = { enabled: true, baitId: 'cast-bait-shrimp', minGapMs: 360000, maxCastsPerHour: 40 }
const recastLog = () => {
  const lines = []
  return { lines, log: (m) => lines.push(String(m)) }
}
const fishingItem = (text, time = '2026-11-29T11:20:00Z', kind = 'note') => ({ kind, time, text })

test('autoRecast 配置缺省：开、shrimp 饵、6 分钟冷却（每竿等 5 分钟）、一小时 40 竿', () => {
  const c = I.normalizeAutoRecast(null)
  assert.equal(c.enabled, true)
  assert.equal(c.baitId, 'cast-bait-shrimp')
  assert.equal(c.minGapMs, 360000)
  assert.equal(c.maxCastsPerHour, 40)
  // 坏值补默认，显式关能关
  const d = I.normalizeAutoRecast({ enabled: false, baitId: '  ', minGapMs: 'x', maxCastsPerHour: 0 })
  assert.equal(d.enabled, false)
  assert.equal(d.baitId, 'cast-bait-shrimp')
  assert.equal(d.minGapMs, 360000)
  assert.equal(d.maxCastsPerHour, 1)
})

test('autoRecast 识别：五个钓鱼关键词命中，别的文本不命中', () => {
  for (const text of [
    '钓鱼：夜里的海面黑黑的',
    '还没等到鱼咬钩就收回了竿',
    '钓上来一条虾虎鱼，0.17 斤',
    '空竿，收回来重甩',
    '收竿回家了',
  ]) {
    assert.equal(I.isFishingEvent(fishingItem(text)), true, text)
  }
  assert.equal(I.isFishingEvent(fishingItem('到了潮信渔具')), false)
  assert.equal(I.isFishingEvent(fishingItem('有人跟你打招呼')), false)
  assert.equal(I.isFishingEvent(null), false)
  assert.equal(I.isFishingEvent({}), false)
})

await testAsync('autoRecast 补甩：假 notify「钓上来」直接 world_do，冷却/回放都拦住', async () => {
  I.resetAutoRecastRuntime()
  const { lines, log } = recastLog()
  const calls = []
  const callTool = async (tool, args) => {
    calls.push([tool, args])
    return { ok: true }
  }
  const t0 = NOW
  const r1 = await I.runAutoRecast({ items: [fishingItem('钓上来一条虾虎鱼')], state: null, now: t0, log, cfg: RECAST_CFG, callTool })
  assert.equal(r1.action, 'cast')
  assert.deepEqual(calls, [['world_do', { id: 'cast-bait-shrimp' }]])
  assert.ok(lines.some((l) => /自动补甩：成功/.test(l)), lines.join('\n'))

  // 同一事件不重放
  const r2 = await I.runAutoRecast({ items: [fishingItem('钓上来一条虾虎鱼')], state: null, now: t0 + 5000, log, cfg: RECAST_CFG, callTool })
  assert.equal(r2.action, 'no-event')
  assert.equal(calls.length, 1)

  // 新事件但冷却没到
  const r3 = await I.runAutoRecast({ items: [fishingItem('又钓上来一条')], state: null, now: t0 + 5000, log, cfg: RECAST_CFG, callTool })
  assert.equal(r3.action, 'cooldown')
  assert.equal(calls.length, 1)

  // 冷却过了再补（2026-12-06：冷却改成 6 分钟，这里跟着放到 7 分钟后）
  const r4 = await I.runAutoRecast({ items: [fishingItem('再钓上来一条')], state: null, now: t0 + 7 * 60_000, log, cfg: RECAST_CFG, callTool })
  assert.equal(r4.action, 'cast')
  assert.equal(calls.length, 2)
  assert.equal(I.autoRecastHealth().name, 'autoRecast')
  assert.match(I.autoRecastHealth().detail, /开｜上次补甩/)
})

await testAsync('autoRecast 上限：一小时最多 maxCastsPerHour 竿', async () => {
  I.resetAutoRecastRuntime()
  const { log } = recastLog()
  const calls = []
  const callTool = async () => {
    calls.push(1)
  }
  const cfg = { enabled: true, baitId: 'cast-bait-shrimp', minGapMs: 0, maxCastsPerHour: 2 }
  const run = (text, now) => I.runAutoRecast({ items: [fishingItem(text)], state: null, now, log, cfg, callTool })
  assert.equal((await run('钓上来一', NOW + 1000)).action, 'cast')
  assert.equal((await run('钓上来二', NOW + 2000)).action, 'cast')
  assert.equal((await run('钓上来三', NOW + 3000)).action, 'hour-limit')
  assert.equal(calls.length, 2)
})

await testAsync('autoRecast 失败吞掉：没饵记「饵用完，需要买」，别的错记失败，不抛', async () => {
  I.resetAutoRecastRuntime()
  const { lines, log } = recastLog()
  const throwNoBait = async () => {
    throw new Error('竿上没饵了，去渔具店买')
  }
  const r1 = await I.runAutoRecast({ items: [fishingItem('钓上来一条')], state: null, now: NOW, log, cfg: RECAST_CFG, callTool: throwNoBait })
  assert.equal(r1.ok, false)
  assert.equal(r1.action, 'cast-failed')
  assert.match(I.autoRecastHealth().detail, /饵用完，需要买/)
  assert.ok(lines.some((l) => /饵用完，需要买/.test(l)))

  I.resetAutoRecastRuntime()
  const throwOther = async () => {
    throw new Error('还在等鱼咬钩，稍后再试')
  }
  const r2 = await I.runAutoRecast({ items: [fishingItem('空竿')], state: null, now: NOW, log, cfg: RECAST_CFG, callTool: throwOther })
  assert.equal(r2.action, 'cast-failed')
  assert.match(I.autoRecastHealth().detail, /失败（还在等鱼咬钩/)

  // 关掉开关：一发不补
  let called = 0
  const r3 = await I.runAutoRecast({ items: [fishingItem('钓上来一条')], state: null, now: NOW, log, cfg: { ...RECAST_CFG, enabled: false }, callTool: async () => { called += 1 } })
  assert.equal(r3.action, 'disabled')
  assert.equal(called, 0)
})

await testAsync('autoRecast 弱校验：睡着/在干别的跳过，拿不到状态放行', async () => {
  assert.equal(I.stateAllowsRecast(null).ok, true)
  assert.equal(I.stateAllowsRecast(undefined).ok, true)
  assert.equal(I.stateAllowsRecast({ figure: { asleep: true } }, NOW).ok, false)
  assert.equal(I.stateAllowsRecast({ doing: { id: 'work-shift', title: '在上班', until: new Date(NOW + 3600_000).toISOString() } }, NOW).ok, false)
  assert.equal(I.stateAllowsRecast({ doing: { id: 'fishing', title: '在钓鱼', until: new Date(NOW + 3600_000).toISOString() } }, NOW).ok, true)

  I.resetAutoRecastRuntime()
  const { log } = recastLog()
  let called = 0
  const r = await I.runAutoRecast({
    items: [fishingItem('钓上来一条')],
    state: { figure: { asleep: true } },
    now: NOW,
    log,
    cfg: RECAST_CFG,
    callTool: async () => {
      called += 1
    },
  })
  assert.equal(r.action, 'state-skip')
  assert.equal(called, 0)
})

// 唤醒策略（2026-12-03 并入 fishworld-reminder 的三条设计）
// 2026-12-04 改：指纹加入正文（数字归一化），同一句重复推只算一条；不同正文/不同人才算新事件。
test('wake-policy 指纹：同天同人同正文相等（不同分钟不重复），正文或人变化才不等', () => {
  const a = { kind: 'talk', time: '15:52', t: Date.UTC(2026, 11, 3, 7, 52), from: '小汐#7116', text: '穿衣巡检：外面热，脱一层' }
  const b = { ...a }
  const c = { ...a, time: '15:53', t: Date.UTC(2026, 11, 3, 7, 53) }
  const d = { ...a, from: '另一个人#1' }
  const e = { ...a, text: '穿衣巡检：外面冷，加一件' }
  assert.equal(fingerprintOf(a), fingerprintOf(b))
  assert.equal(fingerprintOf(a), fingerprintOf(c))
  assert.notEqual(fingerprintOf(a), fingerprintOf(d))
  assert.notEqual(fingerprintOf(a), fingerprintOf(e))
})

test('wake-policy 指纹不随正文变长而变（累计快照不重复叫）', () => {
  const base = { kind: 'talk', time: '16:00', t: Date.UTC(2026, 11, 3, 8, 0), from: '小鲸#7794' }
  assert.equal(fingerprintOf({ ...base, text: '说了 17 句话' }), fingerprintOf({ ...base, text: '说了 18 句话' }))
})

test('wake-policy filterFresh：seen 挡住重推，同批重复只留一条', () => {
  const item = { kind: 'work', time: '16:27', t: Date.UTC(2026, 11, 3, 8, 27), text: '班上来活了' }
  const first = filterFresh([item, item], new Set())
  assert.equal(first.fresh.length, 1)
  const second = filterFresh([item], first.seen)
  assert.equal(second.fresh.length, 0)
  assert.equal(fnv1a('abc'), fnv1a('abc'))
})

test('wake-policy backlogHint：额度到顶有提示，0 条不提示', () => {
  assert.match(backlogHint(3), /3 条攒着/)
  assert.equal(backlogHint(0), '')
})

// 2026-12-08 加：出行方式定夺（策略与命令共用同一个函数，防止「算对了但没接上」）
// 2026-12-08 加：车在不在身边——全库统一函数，车停当前这家店也算在身边
test('车在身边：停在你身边', () => {
  assert.equal(bikeIsHere('你在：红汤记麻辣烫\n电动车：停在你身边（电 99%）'), true)
})
test('车在身边：车停当前这家店（不止一家）', () => {
  assert.equal(bikeIsHere('你在：红汤记麻辣烫\n电动车：停在红汤记麻辣烫（电 99%；车筐坏了）'), true)
  assert.equal(bikeIsHere('你在：潮信渔具\n电动车：停在潮信渔具（电 80%）'), true)
})
test('车不在身边：停在家楼下、人在别处', () => {
  assert.equal(bikeIsHere('你在：红汤记麻辣烫\n电动车：停在家楼下（电 99%）'), false)
})

test('出行 by：车在身边电够 → 骑车', () => {
  const d = resolveTravelBy({ nowText: '电动车：停在你身边（电还有 88%）', requestedBy: '', place: 'canteen' })
  assert.equal(d.by, 'ebike')
  assert.equal(d.fetchFirst, false)
})
test('出行 by：车在家楼下电够、不是回家 → 先回家取车', () => {
  const d = resolveTravelBy({ nowText: '电动车：停在家楼下（电还有 90%，在充电）', requestedBy: 'walk', place: 'canteen' })
  assert.equal(d.fetchFirst, true)
})
test('出行 by：目的地是家 → 不先取车', () => {
  const d = resolveTravelBy({ nowText: '电动车：停在家楼下（电还有 90%）', requestedBy: '', place: 'home' })
  assert.equal(d.fetchFirst, false)
})
// 2026-12-13 master 定：电不够不是不能走——说明书说「只能推着走」，车在身边就照发 ebike
test('出行 by：电不够 + 车在身边 → 推着走（不降步行）', () => {
  const d = resolveTravelBy({ nowText: '电动车：停在你身边（电还有 12%）', requestedBy: 'ebike', place: 'canteen' })
  assert.equal(d.by, 'ebike')
  assert.equal(d.pushing, true)
})
test('出行 by：车在别处拿不准 → 要了骑车也改走', () => {
  const d = resolveTravelBy({ nowText: '电动车：停在海边北堤（电还有 70%）', requestedBy: 'ebike', place: 'canteen' })
  assert.equal(d.by, 'walk')
  assert.equal(d.fetchFirst, false)
})

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length) {
  console.log('失败：' + failed.map((r) => r.name).join('、'))
  process.exit(1)
}
process.exit(0)
