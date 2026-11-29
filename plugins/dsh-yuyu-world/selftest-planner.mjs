/**
 * dsh-yuyu-world / selftest-planner.mjs — planner.js 离线自测（不联网、不调模型、不碰真实数据）
 * 跑法：node selftest-planner.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  parseHHMM,
  minToClock,
  bjDateKey,
  normalizeConfig,
  DEFAULT_PLANNER_CONFIG,
  parseTasksDocument,
  parseTaskMarkdown,
  extractPlace,
  parseBusinessText,
  computePlan,
  planWakeEntries,
  mergePlanWakeAt,
  makePlanKey,
  plannerHealth,
  plannerStatusLine,
  plannerPaths,
} from './planner.js'

let pass = 0
const fails = []

function check(name, cond, detail) {
  if (cond) {
    pass++
    return
  }
  fails.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

// 固定的“现在”：2026-11-29 16:00 北京时间
const NOW = Date.UTC(2026, 10, 29, 8, 0, 0)
const TODAY = '2026-11-29'

// ---------------------------------------------------------------- 时间工具
check('parseHHMM 正常', parseHHMM('16:40') === 1000)
check('parseHHMM 单位数', parseHHMM('9:05') === 545)
check('parseHHMM 非法返回 null', parseHHMM('25:00') === null && parseHHMM('abc') === null)
check('minToClock 跨天回绕', minToClock(1445) === '00:05' && minToClock(-5) === '23:55')
check('bjDateKey 东八区', bjDateKey(NOW) === TODAY)

// ---------------------------------------------------------------- 配置
const cfg = normalizeConfig({})
check('配置缺省 sleepAt/dayStart', cfg.sleepAt === DEFAULT_PLANNER_CONFIG.sleepAt && cfg.dayStart === DEFAULT_PLANNER_CONFIG.dayStart)
const cfgBad = normalizeConfig({ sleepAt: '乱写', bufferMin: -3, maxItems: 0, fillers: 'x' })
check('配置坏值回落缺省', cfgBad.sleepAt === '23:00' && cfgBad.bufferMin === 10 && cfgBad.maxItems === 3 && Array.isArray(cfgBad.fillers))
const cfgCustom = normalizeConfig({ sleepAt: '22:30', dayStart: '06:40', bufferMin: 5 })
check('配置可改 sleepAt/dayStart', cfgCustom.sleepAt === '22:30' && cfgCustom.dayStart === '06:40' && cfgCustom.bufferMin === 5)

// ---------------------------------------------------------------- 任务解析（tasks.json）
const doc = parseTasksDocument(
  {
    date: TODAY,
    items: [
      { id: 'a', text: '去铁马修车铺问周师傅收不收学徒', place: '铁马修车铺', area: '大学城', priority: 1 },
      { id: 'b', text: '图书馆看书', place: '大学城图书馆', area: '大学城', priority: 2, estimateMin: 60 },
      { id: 'c', text: '早春包子铺买肉包', place: '早春包子铺', priority: 4 },
      { id: 's', kind: 'social', text: '回鲸鲸的私信' },
      { id: 'x', text: '  ' },
      { id: 'y', text: '明天的事', date: '2026-11-30' },
    ],
  },
  TODAY,
  cfg,
)
check('tasks.json 条数（空/未来剔除，社交保留）', doc.ok && doc.items.length === 4, JSON.stringify(doc.items.map((i) => i.id)))
check('tasks.json 社交条目标出 kind', doc.items.some((i) => i.kind === 'social'))
check('tasks.json 过期/未来日期跳过', !doc.items.some((i) => i.id === 'y'))
const docOld = parseTasksDocument({ date: '2026-11-28', items: [{ text: '旧清单' }] }, TODAY, cfg)
check('tasks.json 昨天的不排', docOld.ok && docOld.items.length === 0 && /不是今天/.test(docOld.error))
const docBad = parseTasksDocument([1, 2, 3], TODAY, cfg)
check('tasks.json 坏顶层降级', docBad.ok === false && docBad.items.length === 0)

// ---------------------------------------------------------------- 任务解析（任务.md 兜底）
const md = [
  '# 任务',
  '- [ ] [2026-11-28] 去车行问周师傅能不能跟着学修车',
  '- 今天 图书馆看书',
  '- 明天 去菜市场买围巾',
  '- [x] 已完成的事',
  '1. 北堤把剩的饵钓完',
].join('\n')
const mdDoc = parseTaskMarkdown(md, TODAY, cfg)
check('任务.md 收今天+逾期的 3 条', mdDoc.items.length === 3, JSON.stringify(mdDoc.items.map((i) => i.text)))
check('任务.md 逾期优先级最高', mdDoc.items[0].priority === 1)
check('任务.md 跳过明天和已完成', !mdDoc.items.some((i) => /菜市场|已完成/.test(i.text)))
check('extractPlace 抽 @ 地点', extractPlace('去@北堤 钓鱼') === '北堤')
check('extractPlace 抽动词后地点', extractPlace('去车行问学徒') === '车行')

// ---------------------------------------------------------------- 营业时间 / 路程
const biz = parseBusinessText('铁马修车铺 · 大学城 · 营业到 19:00 · 步行 3 分钟 · 全天开放'.replace('全天开放', ''))
check('营业时间抽取', biz.closesMin === 19 * 60 && biz.travelMin === 3 && biz.travelMode === '步行')
check('关门识别', parseBusinessText('小卖部 · 现在关着').closed === true)
check('全天开放识别', parseBusinessText('全家便利店 · 全天开放').allDay === true)

// ---------------------------------------------------------------- 排程核心
const business = {
  铁马修车铺: { closesMin: 19 * 60, travelMin: 3, travelText: '步行 3 分钟' },
  大学城图书馆: { closesMin: 21 * 60, travelMin: 6, travelText: '步行 6 分钟' },
  早春包子铺: { closed: true },
}
const plan = computePlan({ nowMs: NOW, tasks: doc.items, business, config: cfg })

check('关门店不排', plan.dropped.some((d) => d.place === '早春包子铺' && /关着|关门/.test(d.reason)), JSON.stringify(plan.dropped))
check('社交只备忘不排时间', plan.socialMemo.length === 1 && !plan.items.some((i) => i.kind === 'social'))
check('排上 2 件正经活', plan.items.filter((i) => i.kind === 'task').length === 2, plan.planText)
check('开始时间不写死（从“现在”16:00 起）', plan.items[0].startMin >= 960)
check('第一件 16:00 出发', plan.items[0].startMin === 960)
check('路程取自 world_find', plan.items[0].travelMin === 3 && plan.items[0].startMin + 3 === plan.items[0].arriveMin)
check('条目按时间排序', plan.items.every((it, i) => i === 0 || plan.items[i - 1].startMin <= it.startMin))
check('不忘睡觉边界', plan.items.every((i) => i.endMin <= 23 * 60 - cfg.homeBufferMin))

const tight = computePlan({
  nowMs: NOW,
  tasks: [
    { id: 't1', text: '去北坡包子铺买包子', place: '北坡包子铺', priority: 1 },
    { id: 't2', text: '去北坡菜园浇水', place: '北坡菜园', priority: 2 },
  ],
  business: { 北坡包子铺: { closesMin: 17 * 60, travelMin: 10 } },
  config: cfg,
})
const tightItem = tight.items.find((i) => i.id === 't1')
check('关门截断或裁掉（来不及的留明天）', tight.dropped.some((d) => /留明天/.test(d.reason)) || (tightItem && tightItem.endMin <= 17 * 60), JSON.stringify(tight.dropped))

const sleepy = computePlan({
  nowMs: NOW,
  tasks: [{ id: 'long', text: '看一整天书', place: '大学城图书馆', estimateMin: 500 }],
  business: { 大学城图书馆: { closesMin: 23 * 60 + 30, travelMin: 6 } },
  config: cfg,
})
check('睡觉硬边界挡掉超长活（空档只能垫 filler）', sleepy.items.filter((i) => i.kind === 'task').length === 0 && sleepy.dropped.some((d) => /睡觉/.test(d.reason)))
check('睡觉边界值 = sleepAt - homeBuffer', sleepy.hardEnd === 23 * 60 - cfg.homeBufferMin)

const socialOnly = computePlan({
  nowMs: NOW,
  tasks: [{ kind: 'social', text: '傍晚看看有没有人约' }],
  config: cfg,
})
check('只有社交时也排得出（备忘列出）', socialOnly.socialMemo.length === 1)
check('planText 有内容', typeof socialOnly.planText === 'string' && socialOnly.planText.length > 0)

// ---------------------------------------------------------------- 唤醒接线
const wake = planWakeEntries(plan)
check('计划转提醒条目', wake.length === plan.items.length && wake.every((x) => parseHHMM(x.at) != null))
check('提醒不晚于睡觉点', wake.every((x) => parseHHMM(x.at) < plan.sleepMin))

const merged = mergePlanWakeAt(
  [
    { at: '12:00', text: '中午了，吃饭' },
    { at: '23:00', text: '该回家睡觉了，回去睡觉' },
  ],
  plan,
  cfg.sleepAt,
)
check('睡觉条置底且只一条', merged.filter((x) => x.at === '23:00').length === 1 && merged[merged.length - 1].at === '23:00')
check('原有条目保留', merged.some((x) => x.at === '12:00'))
check('合并后时间升序', merged.every((x, i) => i === 0 || parseHHMM(merged[i - 1].at) <= parseHHMM(x.at)))
const mergedNoSleepCfg = mergePlanWakeAt([{ at: '12:00', text: '吃饭' }], plan, '22:00')
check('配置改睡觉点也守得住', mergedNoSleepCfg[mergedNoSleepCfg.length - 1].at === '22:00')
check('重复合并幂等', JSON.stringify(mergePlanWakeAt(merged, plan, cfg.sleepAt)) === JSON.stringify(merged))

// ---------------------------------------------------------------- 幂等 key
const k1 = makePlanKey({ dateKey: TODAY, tasksMtimeMs: 1, tasksText: 'x', config: cfg })
const k2 = makePlanKey({ dateKey: TODAY, tasksMtimeMs: 1, tasksText: 'x', config: cfg })
const k3 = makePlanKey({ dateKey: TODAY, tasksMtimeMs: 2, tasksText: 'x', config: cfg })
check('同输入同 key', k1 === k2)
check('清单变了 key 就变', k1 !== k3)

// ---------------------------------------------------------------- 路径 / 健康检查（临时目录）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-planner-test-'))
const env = { ...process.env, DSH_YUYU_HOME: tmp }
try {
  fs.writeFileSync(path.join(tmp, 'tasks.json'), JSON.stringify({ date: TODAY, items: [{ text: '去菜市场买菜' }] }), 'utf8')
  const paths = plannerPaths(env)
  check('环境变量可改数据目录', paths.dir === path.resolve(tmp) && paths.tasksJson.startsWith(path.resolve(tmp)))
  const health = plannerHealth({ nowMs: NOW, env, log: () => {} })
  check('health 没计划时给原因', health && health.ok === false && /计划|关闭/.test(health.detail), JSON.stringify(health))
  fs.writeFileSync(
    path.join(tmp, 'today-plan.json'),
    JSON.stringify({ date: TODAY, key: 'k', generatedAt: NOW, items: [], dropped: [], sleepMin: 1380 }),
    'utf8',
  )
  const health2 = plannerHealth({ nowMs: NOW, env, log: () => {} })
  check('有当天计划时 health ok', health2.ok === true, JSON.stringify(health2))
  const line = plannerStatusLine({ nowMs: NOW, env })
  check('状态行是字符串', typeof line === 'string' && line.length > 0)
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {}
}

// ---------------------------------------------------------------- 结果
const total = pass + fails.length
if (fails.length) {
  console.log(`✗ planner 自测失败 ${fails.length}/${total}`)
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
console.log(`✓ planner 自测通过 ${pass}/${total}`)
