/**
 * 鱼世界 · 接线自检（2026-12-09 master 定：别再一个个撞出「有决定没执行」）
 *
 * 做法：把 decide.mjs 里会产出的所有 kind 抠出来，对一遍 wake-tick 到底接没接。
 * 缺一个就报错——今天 delivery（去店里看单）就是产出了、没人接，白空转一上午。
 *
 * 用法：node wiring.mjs（或插件启动时调 checkWiring()）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// 决策 kind → 执行落点（写人话，改代码时对照）
export const EXECUTOR_MAP = {
  eat: 'actOnDecision.eat（找店/点餐/换店/回家吃）',
  delivery: 'wake-tick：开 findLoop 找单循环',
  order: 'wake-tick：开 findLoop（兼容旧名）',
  work: 'actOnDecision / 会话拍板（零工只提醒不动手，按规则）',
  task: 'world_do task-N（上班填活）',
  plan: '会话/planner 排程',
  trip: 'wake-tick 多站行程',
  home: 'auto-home 回家',
  sleep: 'auto-home 睡觉',
  nap: 'actOnDecision 小睡',
  rest: 'actOnDecision 歇着',
  wash: 'bodyCare 洗漱',
  laundry: 'bodyCare 洗衣',
  bath: 'bodyCare 洗澡',
  clothes: 'bodyCare 换衣',
  tidy: 'homeChores 整理',
  med: 'actOnDecision 吃药',
  cook: 'actOnDecision 做饭',
  gear: 'actOnDecision 备装备',
  fridge: 'actOnDecision 放冰箱',
  social: 'actOnDecision 应人',
  drink: 'actOnDecision 喝水',
  read: 'actOnDecision 看书',
  fun: 'fun.mjs 娱乐',
  errand: 'handleCityLife / 会话',
  save: 'actOnDecision 省钱（不花钱）',
  nearby: 'actOnDecision 就近',
  tight: 'actOnDecision 时间紧',
  charge: 'auto-job 充电',
  closed: '不执行：店关门，换点/等',
  'shift-short': '不执行：班次不够，换近的',
  indoor: 'bodyCare 躲雨',
  idle: '不执行：无事',
  // 2026-12-10：决策一条都产不出来时，「想一想来这是干啥的」推一句提示给会话——
  // 它不是可执行动作，没有落点是对的，别当漏接
  purpose: '不执行：提醒会话「今天还差什么 + 下一步」，由会话决定',
  fish: 'trip/fishing：去水边，到点自动补竿（cast-bait-*）',
  sell: 'autoSellStep（自动卖）+ 到站 sell-all',
  note: '只记日志（不执行）',
  // 未接线的（只提醒，会话拍板）
  school: '只提醒（报名/加练要花钱，等会话）',
  stock: '仅在有仓/在交易所时下单',
}

/** decide.mjs 源码里出现的所有 kind。 */
export function kindsInDecide() {
  const src = fs.readFileSync(path.join(HERE, 'decide.mjs'), 'utf8')
  const set = new Set()
  for (const m of src.matchAll(/\bkind:\s*'([a-z0-9-]+)'/g)) set.add(m[1])
  return [...set].sort()
}

/** 对照：decide 会产出的 kind，哪些没写执行落点。 */
export function checkWiring() {
  const kinds = kindsInDecide()
  const missing = kinds.filter((k) => !EXECUTOR_MAP[k])
  return { ok: missing.length === 0, kinds, missing }
}

if (process.argv[1] && process.argv[1].endsWith('wiring.mjs')) {
  const r = checkWiring()
  console.log(`决策 kind：${r.kinds.length} 个`)
  console.log(r.ok ? '接线全对上了' : `没接的：${r.missing.join('、')}`)
  process.exit(r.ok ? 0 : 1)
}
