// 2026-12-15 事故回归：人在家、车在家楼下在充电时，guard 不能把「车在家楼下」当成车在身边。
// 同一天 travel-by 出过一次（walk 被改成骑走充电的车），guard 这里是同类的第二处。
import { guardCall } from './lib/guard.mjs'

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok   ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

const now = Date.UTC(2026, 11, 15, 2, 0, 0) // 北京 10:00（午饭窗口内）
const base = [
  '12-15 周二 09:57 · 阴 -4°C',
  '你在：家 · 客厅',
  '身体：没感到饿 · 精力充沛',
  '电动车：停在家楼下（电还有 47%，在充电）',
].join('\n')
const ctx = { now, lastNowText: base, lastNowAt: now }
const ctxOld = { now, lastNowText: base.replace('在充电', '').replace('47%', '80%'), lastNowAt: now }

// 1) 看单闸：车在家楼下在充电 → 拦（不许「取车」跑出去）
const r1 = guardCall('world_go', { place: 'canteen', by: 'ebike' }, ctx)
ok(r1 && r1.blocked === true, `车在家楼下在充电 + 去食堂看单 → 拦，实际 ${JSON.stringify(r1).slice(0, 120)}`)

// 2) 接单闸：车在充电时接单也要拦
const r2 = guardCall('world_do', { id: 'order-1' }, ctx)
ok(r2 && r2.blocked === true && /充电/.test(r2.message || ''), `车在充电接单 → 拦住且提示充电，实际 ${JSON.stringify(r2).slice(0, 140)}`)

// 3) 回家/回客厅这类不算跑单，不拦
const r3 = guardCall('world_go', { place: 'home', by: 'walk' }, ctx)
ok(!(r3 && r3.blocked === true), `回家不该被拦，实际 ${JSON.stringify(r3).slice(0, 120)}`)

// 4) 电够、没在充电时仍放行接单（别把正常路堵死）
const r4 = guardCall('world_do', { id: 'order-1' }, ctxOld)
ok(!(r4 && r4.blocked === true), `车 80% 没在充 + 接单 → 不拦，实际 ${JSON.stringify(r4).slice(0, 120)}`)

console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
