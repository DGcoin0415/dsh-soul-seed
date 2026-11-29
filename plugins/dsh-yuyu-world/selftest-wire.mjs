// dsh-yuyu-world 接线自测：把「任务清单 → planToday → buildPlannerWakeAt（mergePlanWakeAt）」
// 这一整条链路跑一遍。全程用临时目录 + 假 callTool，不联网、不碰 ~/.dsh/yuyu 真数据、不碰 schedule.json。
// 跑法：node selftest-wire.mjs   （退出码 0 = 全过）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-wire-'))
const home = path.join(tmp, 'yuyu')
const ws = path.join(tmp, 'im')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(ws, { recursive: true })
process.env.DSH_YUYU_HOME = home
process.env.DSH_YUYU_WORKSPACE = ws
process.env.DSH_YUYU_TASKS_FILE = path.join(tmp, 'tasks.json')
process.env.DSH_YUYU_TASKS = path.join(ws, '任务.md') // 任务.md 兜底也指到临时目录，别读真文件

const planner = await import('./planner.js')
const { planToday, loadPlannerConfig, plannerPaths, bjDateKey } = planner
// index.js 在建模块时就按环境变量定目录，所以必须在设好 DSH_YUYU_HOME 之后再动态 import
const index = await import('./index.js')
const { buildPlannerWakeAt } = index._internals

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL ${name}\n  ${e?.message || e}`)
  }
}

// 固定到北京时间 09:30，避开半夜 / 日期边界
const today = bjDateKey(Date.now())
const nowMs = Date.parse(`${today}T09:30:00+08:00`)
assert.ok(Number.isFinite(nowMs), '构造的 nowMs 不合法')

// 2 条今日任务 + 1 条固定社交段
fs.writeFileSync(
  process.env.DSH_YUYU_TASKS_FILE,
  JSON.stringify(
    {
      date: today,
      items: [
        { text: '去潮信渔具问老范鱼饵', place: '潮信渔具', area: '码头', estimateMin: 30 },
        { text: '去菜市场买两斤排骨', place: '菜市场', estimateMin: 25 },
        { text: '看看消息和邀请', kind: 'social' },
      ],
    },
    null,
    2,
  ),
  'utf8',
)

const callTool = async (tool) => {
  assert.equal(tool, 'world_find', '只该用 world_find 查营业时间')
  return '营业到 18:00，走路 8 分钟'
}

let planned = null

await test('planToday 排出今日计划（2 条任务都在）', async () => {
  const r = await planToday({ nowMs, callTool, force: true, log: () => {} })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.plan && Array.isArray(r.plan.items), '要有 plan.items')
  planned = r.plan
  const taskItems = r.plan.items.filter((x) => x.kind === 'task')
  assert.equal(taskItems.length, 2, `任务条目该 2 条，实际 ${taskItems.length}`)
  assert.ok(r.plan.socialMemo.length >= 1, '社交段该在 socialMemo 里')
})

await test('buildPlannerWakeAt：原条目保留、计划条目并入、睡觉条最后', async () => {
  assert.ok(planned, '前一步没排出计划')
  const pcfg = loadPlannerConfig(plannerPaths(process.env), { log: () => {} })
  const baseWakeAt = [
    { at: '07:30', text: '到早饭点了，找地方吃点' },
    { at: '23:00', text: '该回家了，回去睡觉' },
  ]
  const merged = buildPlannerWakeAt({ wakeAt: baseWakeAt, plan: planned, cfg: pcfg, nowMs })
  assert.ok(Array.isArray(merged) && merged.length > 0, '合并结果不能为空')

  // 1) 排程条目在，且文案是「到点提醒」
  const planEntries = merged.filter((x) => x.planId)
  assert.ok(planEntries.length >= 2, `计划条目该至少 2 条，实际 ${planEntries.length}`)
  for (const x of planEntries) {
    assert.match(String(x.text), new RegExp(`^${x.at} 到点：`), `文案没说到点：${x.text}`)
  }
  // 2) 社交段也在，且在睡觉条之前
  const socialIdx = merged.findIndex((x) => x.planId === 'social')
  assert.ok(socialIdx >= 0, '社交提醒没并进来')
  // 3) 原有条目照旧
  const breakfast = merged.find((x) => x.at === '07:30')
  assert.deepEqual(breakfast, { at: '07:30', text: '到早饭点了，找地方吃点' })
  // 4) 睡觉条在最后、时间不改、只有一条
  assert.deepEqual(merged[merged.length - 1], { at: '23:00', text: '该回家了，回去睡觉' })
  assert.equal(merged.filter((x) => x.at === '23:00').length, 1, '睡觉条只能有一条')
  assert.ok(socialIdx < merged.length - 1, '社交提醒得在睡觉条之前')
  // 5) 时间升序（睡觉条正好置底）
  const mins = merged.map((x) => {
    const [h, m] = String(x.at).split(':').map(Number)
    return h * 60 + m
  })
  const sorted = mins.slice().sort((a, b) => a - b)
  assert.deepEqual(mins, sorted, `到点表没按时间升序：${merged.map((x) => x.at).join(',')}`)
})

await test('计划条目都排在睡觉硬边界（23:00 减 20 分钟）之前', async () => {
  assert.ok(planned, '前一步没排出计划')
  const hardEnd = 23 * 60 - 20
  for (const it of planned.items) {
    assert.ok(it.endMin <= hardEnd, `${it.text} 结束 ${it.endMin} 越过硬边界 ${hardEnd}`)
  }
})

const failed = results.filter((x) => !x.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
try {
  fs.rmSync(tmp, { recursive: true, force: true })
} catch {}
process.exit(failed.length ? 1 : 0)
