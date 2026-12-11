// 鱼世界 · 闸的回归套件（2026-12-06，覆盖两层闸）
//   guard.mjs   ：参数/地点/物品/主语/菜园/关门这些硬规则
//   inprogress  ：「正在做事」闸（洗澡、上班、送单、钓鱼时不能再发别的）
// 跑法：node sim-suite.mjs
import { guardCall } from './lib/guard.mjs'
import { busyBlock } from './lib/inprogress.mjs'
import { nextStep } from './lib/next-step.mjs'

const snap = (t, where, doing = '', extra = '') =>
  `12-06 周日 ${t}\n你在：${where}\n在做：${doing || '无'}\n${extra}`.trim()

// 一条用例：kind = guard | busy
const cases = [
  ['08:00 起床', 'guard', 'world_do', { id: 'wake' }, snap('08:00', '家', ''), false],
  ['洗漱时发别的（小事，放行）', 'busy', 'world_do', { id: 'drink' }, snap('08:05', '家', '洗脸刷牙'), false],
  ['到菜园浇水', 'guard', 'world_do', { id: 'water' }, snap('08:30', '北坡菜园', '', '菜地：82 号（租到 12-25）'), false],
  ['菜园没虫去捉虫', 'guard', 'world_do', { id: 'bug' }, snap('08:32', '北坡菜园', '', '菜地：82 号（租到 12-25）'), true],
  ['菜园有虫去捉虫', 'guard', 'world_do', { id: 'bug' }, snap('08:34', '北坡菜园', '', '菜地：82 号（有虫）'), false],
  ['车在身边接单', 'guard', 'world_do', { id: 'order-1' }, snap('11:05', '枫岭米粉', '', '电动车：停在你身边（电 90%）'), false],
  ['车在家接单', 'guard', 'world_do', { id: 'order-1' }, snap('11:06', '枫岭米粉', '', '电动车：停在家楼下（电 90%）'), false], // 说明书 delivery：怎么去你自己选，车不在身边也能接
  ['送单途中接第二单', 'busy', 'world_do', { id: 'order-2' }, snap('11:20', '路上', '送外卖'), true], // 说明书 delivery：一次只能带一单
  ['上班时去别处', 'busy', 'world_go', { place: 'home' }, snap('14:10', '海鲜排档', '上班'), true],
  ['钓鱼时接单', 'busy', 'world_do', { id: 'order-4' }, snap('16:05', '海边·北堤', '钓鱼'), false], // 说明书没禁止钓鱼时接单（手上没单）
  ['钓鱼时接着甩', 'busy', 'world_do', { id: 'cast-bait-worm' }, snap('16:06', '海边·北堤', '钓鱼'), false],
  ['伸展时换衣', 'busy', 'world_update', { outfit: 'acc-hat-navy' }, snap('16:10', '家', '伸展身体'), false],
  ['读书时接下一段', 'busy', 'world_do', { id: 'read-chaojiandai' }, snap('21:00', '家', '读《潮间带手记》'), false],
  ['去没列过的地方', 'guard', 'world_go', { place: 'nowhere-x' }, snap('17:00', '家'), true],
  ['说话主语错', 'guard', 'world_say', { fish: '阿饱#4847', text: '锅里都塞不下了' }, '', true],
  ['说话正常', 'guard', 'world_say', { fish: '阿饱#4847', text: '咱吃撑了，下回再涮' }, '', false],
  ['咱手机没电了（人话）', 'guard', 'world_say', { fish: '阿饱#4847', text: '咱手机没电了，回见' }, '', false],
  ['咱真馊了（错位）', 'guard', 'world_say', { fish: '阿饱#4847', text: '咱真馊了' }, '', true],
]

let bad = 0
for (const [name, kind, tool, args, text, want] of cases) {
  const r = kind === 'guard'
    ? guardCall(tool, args, { lastNowText: text, now: Date.now() })
    : busyBlock({ nowText: text, toolName: tool, id: String(args.id || ''), lastNowAt: Date.now() })
  const ok = Boolean(r.blocked) === want
  if (!ok) bad += 1
  console.log(`${ok ? 'OK ' : 'ERR'} ${name.padEnd(22)} [${kind}] 拦=${String(Boolean(r.blocked)).padEnd(5)} ${r.message || ''}`)
}
console.log(`\n== C. 被拦之后第一步 ==`)
// 每条被拦的用例，都该给出一句「马上干什么」，而且不许是原地重试
for (const [name, kind, tool, args, text, want] of cases) {
  if (!want) continue
  const r = kind === 'guard'
    ? guardCall(tool, args, { lastNowText: text, now: Date.now() })
    : busyBlock({ nowText: text, toolName: tool, id: String(args.id || ''), lastNowAt: Date.now() })
  if (!r.blocked) continue
  const n = nextStep({ reason: r.message, nowText: text })
  const ok = n.kind !== 'replan'
  console.log(`${ok ? 'OK ' : '?? '} ${name.padEnd(22)} → [${n.kind}] ${n.text}`)
}
console.log('\n注：kind=replan 表示没对上专门规则，走的是兜底「换一条路」。')
