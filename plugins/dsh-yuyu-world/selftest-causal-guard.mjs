// 2026-12-19 自测：动前因果闸（causal-guard.mjs）
import { causalGuard } from './lib/causal-guard.mjs'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) pass += 1; else { fail += 1; console.log('FAIL', name) } }
const at = (h, m) => h * 60 + m

const charge = '电动车：停在青禾超市（电还有 57%，在充电）'
const full = '电动车：停在青禾超市（电还有 88%，在充电）'
// 1. 电不到六成且在充电 → 要去看单被拦（送外卖骑车充不了电，先把电等够/就地干活）
const a = causalGuard({ tool: 'world_go', args: { place: 'milk-tea', by: 'ebike' }, nowText: charge, minuteOfDay: at(14, 47) })
ok(a.block === true && a.code === 'CAUSAL_CHARGE_SPOT', '电 57% 在充电 + 去看单 → 拦（一样看单）')
// 「一样看单」：去贴单店看单也要拦，上面 place=milk-tea 是贴单店
// 2. 电 ≥ 六成 → 放行
const b = causalGuard({ tool: 'world_go', args: { place: 'library', by: 'ebike' }, nowText: full, minuteOfDay: at(14, 47) })
ok(b.block === false, '电 88% → 放行')
// 3. 没在充电 → 不套这条
const c = causalGuard({ tool: 'world_go', args: { place: 'library', by: 'ebike' }, nowText: '电动车：停在青禾超市（电还有 30%）', minuteOfDay: at(14, 47) })
ok(c.block === false, '没写充电 → 这条不拦')
// 4. 回 home 不受这条限制
const d = causalGuard({ tool: 'world_go', args: { place: 'home' }, nowText: charge, minuteOfDay: at(14, 47) })
ok(d.block === false, '回家不受电闸')
// 5. 2026-12-19 master 抓：贴单窗口不套 world_go（去二食堂可以是吃饭/上零工）→ 窗外去贴单店也放行，窗口判断只在接单循环挑店时用
const e = causalGuard({ tool: 'world_go', args: { place: 'snack-street', by: 'ebike' }, nowText: full, minuteOfDay: at(14, 47) })
ok(e.block === false, '15 点去北门小吃街（guard 不按窗口拦）→ 放行，窗口由接单循环 inSpotWindow 管')
const f2 = causalGuard({ tool: 'world_go', args: { place: 'canteen', by: 'ebike' }, nowText: full, minuteOfDay: at(14, 47) })
ok(f2.block === false, '14:47 去二食堂（吃饭/上零工）→ 放行')
// 6. 在窗内去贴单店 → 放行
const g = causalGuard({ tool: 'world_go', args: { place: 'milk-tea', by: 'ebike' }, nowText: full, minuteOfDay: at(14, 47) })
ok(g.block === false, '窗内去浅滩奶茶（有电）→ 放行')
// 8. 其它工具不拦
const h = causalGuard({ tool: 'world_do', args: { id: 'work' }, nowText: charge, minuteOfDay: at(14, 47) })
ok(h.block === false, 'world_do 不归这条管')

console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
