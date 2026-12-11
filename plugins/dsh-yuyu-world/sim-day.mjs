// 一天排程 · 闸的模拟过场（2026-12-06）
// 只调 guardCall，不发游戏命令；用来找出「哪一步会被误拦 / 该拦没拦」。
import { guardCall } from './lib/guard.mjs'

const NOW = (s) => `12-06 周日 ${s}`
const cases = [
  // [说明, tool, args, lastNowText, 期望(blocked)]
  ['08:00 起床', 'world_do', { id: 'wake' }, NOW('08:00') + '\n你在：家 · 卧室\n在做：睡觉', false],
  ['08:05 洗漱中发喝水', 'world_do', { id: 'drink' }, NOW('08:05') + '\n在做：洗脸刷牙', false],
  ['08:30 到菜园浇水（菜地没写缺水）', 'world_do', { id: 'water' }, NOW('08:30') + '\n在做：无\n菜地：北坡菜园 82 号（租到 12-25）', false],
  ['08:32 菜园捉虫（没写虫）', 'world_do', { id: 'bug' }, NOW('08:32') + '\n菜地：北坡菜园 82 号（租到 12-25）', true],
  ['08:34 菜园捉虫（写了虫）', 'world_do', { id: 'bug' }, NOW('08:34') + '\n菜地：北坡菜园 82 号（有虫）', false],
  ['10:40 吃饭时发去取车', 'world_go', { place: 'beipo-garden' }, NOW('10:40') + '\n在做：吃一碗卤米粉', true],
  ['10:56 到菜园下车', 'world_go', { place: 'beipo-garden' }, NOW('10:56') + '\n你在：北坡菜园（beipo-garden）\n在做：发呆', false],
  ['11:05 接外卖（车在身边）', 'world_do', { id: 'order-2384' }, NOW('11:05') + '\n电动车：停在你身边（电 78%）', false],
  ['11:06 接外卖（车在家）', 'world_do', { id: 'order-2384' }, NOW('11:06') + '\n电动车：停在家楼下（电 78%）', false],
  ['14:00 上零工', 'world_do', { id: 'work' }, NOW('14:00') + '\n打零工（world_do 填 work 上一班）：60 分钟 55 贝', false],
  ['16:00 钓鱼挂竿', 'world_do', { id: 'cast-bait-shrimp' }, NOW('16:00') + '\n在做：钓鱼', false],
  ['16:40 收竿后马上卖鱼', 'world_do', { id: 'sell-all' }, NOW('16:40') + '\n在做：钓鱼', false],
  ['19:00 说「咱馊了」', 'world_say', { fish: '阿饱#4847', text: '咱馊了，先回去洗澡' }, '', true],
  ['19:01 说「咱手机没电了」', 'world_say', { fish: '阿饱#4847', text: '咱手机没电了，回见' }, '', false],
  ['21:30 回家', 'world_go', { place: 'home' }, NOW('21:30') + '\n在做：无', false],
  ['23:00 睡觉', 'world_do', { id: 'sleep' }, NOW('23:00') + '\n在做：无', false],
]

let bad = 0
for (const [name, tool, args, lastNowText, want] of cases) {
  const r = guardCall(tool, args, { lastNowText, lastNowAt: Date.now(), now: Date.now() })
  const ok = Boolean(r.blocked) === want
  if (!ok) bad += 1
  console.log(`${ok ? 'OK ' : 'ERR'} ${name.padEnd(24)} 拦=${String(Boolean(r.blocked)).padEnd(5)} ${r.message || ''}`)
}
console.log(`\n结果：${cases.length - bad}/${cases.length} 符合预期`)
