// 突发意外 · 闸的模拟过场（2026-12-06 追加）
// 说明：这里只测 guard.mjs 这一层的闸；「到站提醒」「关门店」「做完没动作」等在 index.js / wake-tick 里，不在此脚本。
import { guardCall } from './lib/guard.mjs'

const NOW = (s) => `12-06 周日 ${s}`
const at = (s, where, extra = '') => `${NOW(s)}\n你在：${where}\n在做：无\n${extra}`

const cases = [
  // 车没电 / 车不在
  ['车没电（5%）去接外卖', 'world_do', { id: 'order-2384' }, at('15:00', '红汤记', '电动车：停在身边（电 5%）'), false],
  ['车在家去接外卖', 'world_do', { id: 'order-2384' }, at('15:00', '红汤记', '电动车：停在家楼下（电 90%）'), false],

  // 生病 / 受伤去干活
  ['生病还去上零工', 'world_do', { id: 'work' }, at('15:10', '海鲜排档', '身体：有点不舒服，头疼'), false],
  ['受伤去钓鱼', 'world_do', { id: 'cast-bait-shrimp' }, at('15:20', '海边·北堤', '身体：手上有伤'), false],

  // 包满
  ['包满还要买饵', 'world_do', { id: 'buy-bait-worm' }, at('15:30', '潮信渔具', '身上带着：小东西 12 样（满）；中件 5 件（满）'), false],

  // 菜园意外
  ['菜地没写虫去捉虫', 'world_do', { id: 'bug' }, at('08:30', '北坡菜园', '菜地：北坡菜园 82 号（租到 12-25）'), true],
  ['菜地写有虫去捉虫', 'world_do', { id: 'bug' }, at('08:30', '北坡菜园', '菜地：北坡菜园 82 号（有虫）'), false],

  // 说话意外
  ['跟人说话主语错（锅塞不下）', 'world_say', { fish: '阿饱#4847', text: '锅里都塞不下了' }, '', true],
  ['跟人说话正常', 'world_say', { fish: '阿饱#4847', text: '咱吃撑了，下回再涮' }, '', false],

  // 地点不在最近状态里
  ['去没列过的地方', 'world_go', { place: 'somewhere-unknown' }, at('16:00', '家'), true],
]

let bad = 0
for (const [name, tool, args, lastNowText, want] of cases) {
  const r = guardCall(tool, args, { lastNowText, now: Date.now() })
  const ok = Boolean(r.blocked) === want
  if (!ok) bad += 1
  console.log(`${ok ? 'OK ' : 'ERR'} ${name.padEnd(26)} 拦=${String(Boolean(r.blocked)).padEnd(5)} ${r.message || ''}`)
}
console.log(`\n结果：${cases.length - bad}/${cases.length} 符合预期`)
