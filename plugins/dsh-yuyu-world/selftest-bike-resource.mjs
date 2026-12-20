import { bikeReminder } from './lib/bike-resource.mjs'

let pass = 0, fail = 0
function ok(name, cond, extra = '') { if (cond) { pass++; console.log('  ok ' + name) } else { fail++; console.log('  FAIL ' + name + ' ' + extra) } }

// 车在车行充到 85%，人在远处 → 提醒先取车
let r = bikeReminder({ placeId: 'canteen', place: '青屿大学二食堂', bike: { at: '车行', pct: 85, charging: true } })
ok('车在车行 85% 充电 → 提醒先取车', /车行/.test(r) && /先去 world_go 车行 取车/.test(r) && /85%/.test(r))
// 车低于六成在充电 → 叫先充别拔电
r = bikeReminder({ placeId: 'canteen', bike: { at: '车行', pct: 43, charging: true } })
ok('车在车行 43% 充电 → 先充别拔电', /先充/.test(r) && /别拔电/.test(r))
// 车到家楼下、人也在家 → 不提醒
r = bikeReminder({ placeId: 'home', place: '家 · 客厅', bike: { at: '家楼下', pct: 91, charging: true } })
ok('车在家楼下且人在家 → 不提醒', r === '')
// 人就在车行 → 不提醒
r = bikeReminder({ placeId: 'bike-shop', bike: { at: '车行', pct: 85, charging: false } })
ok('人已在车行 → 不提醒', r === '')
// 没车 / 没快照 → 不提醒
ok('没快照 → 不提醒', bikeReminder(null) === '')
ok('没车 → 不提醒', bikeReminder({ placeId: 'canteen', bike: null }) === '')

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
