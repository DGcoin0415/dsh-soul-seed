// 2026-12-14 自测：问不到走法时，别默认走路——车停在附近就先取车
//
// 事故：18:13 人在路上改目的地，world_go 不带 by 问走法，世界没给选项，
// pickBestTravel 直接 return「没拿到走法」→ 调用方没有 by → 世界按走路算，
// 一改目的地就从骑车降成走路（43 分钟），晚饭点接外卖要走路送。
// master 抓：「接外卖走路送？」
//
// 现在：选项列表为空也不提前返回；车在别处、走过去 ≤10 分钟 → needFetch，先取车。
import { pickBestTravel } from './lib/travel-plan.mjs'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) }
}

const bikeAway = { here: false, battery: 95, charging: true }

console.log('问不到走法怎么办：')

const r1 = pickBestTravel({
  options: [],
  nowMin: 18 * 60 + 20,
  bike: bikeAway,
  bikeWhere: '车行',
  fetchLegMinutes: 4,
})
ok(r1.needFetch === true, `空选项 + 车在车行（走 4 分钟）→ 先取车，实际 ${JSON.stringify(r1)}`)
ok(r1.by === 'ebike', `取车后按骑车，by=${r1.by}`)

const r2 = pickBestTravel({
  options: [],
  nowMin: 18 * 60 + 20,
  bike: bikeAway,
  bikeWhere: '车行',
  fetchLegMinutes: 25,
})
ok(r2.by === null && r2.needFetch !== true, `车太远（走 25 分钟）不硬取车，by=${r2.by}`)

const r3 = pickBestTravel({
  options: [],
  nowMin: 18 * 60 + 20,
  bike: { here: false, battery: 95, charging: false },
})
ok(r3.by === null, `没车没选项 → 不猜，by=${r3.by}`)

const r4 = pickBestTravel({
  options: [],
  nowMin: 18 * 60 + 20,
  bike: { here: true, battery: 95, charging: false },
  fetchLegMinutes: 0,
})
ok(r4.by === null, `车在身边但没选项 → 不硬造走法，by=${r4.by}`)

console.log(`\n${pass} 通过，${fail} 失败`)
process.exit(fail ? 1 : 0)
