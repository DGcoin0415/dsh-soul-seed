/**
 * 选路自测（2026-12-06 master 定：取车 10 分钟 / 交通优先级 / 累赶时间打车升第二）
 * 跑法：node selftest-travel.mjs
 */
import { pickBestTravel } from './lib/travel-plan.mjs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}`) } else { fail++; console.log(`FAIL ${name} ${extra}`) }
}

const O = [
  { by: 'walk', minutes: 12, cost: 0 },
  { by: 'bus', minutes: 20, cost: 2 },
  { by: 'taxi', minutes: 6, cost: 15 },
]

// 1) 车在身边、有电：直接骑
{
  const r = pickBestTravel({ options: [{ by: 'ebike', minutes: 5, cost: 0 }, ...O], nowMin: 700, wallet: 1000, bike: { here: true, battery: 70 } })
  ok('车在身边 → 骑车', r.by === 'ebike', r.by)
}

// 2) 车不在、走过去 5 分钟：先取车
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000, bike: { here: false, battery: 70 }, bikeWhere: '老城电影院', fetchLegMinutes: 5 })
  ok('车在别处、取车 5 分钟 → 先取车', r.needFetch === true && r.fetchPlace === '老城电影院', JSON.stringify(r))
}

// 3) 车不在、走过去 20 分钟：不该取车，按优先级选公交
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000, bike: { here: false, battery: 70 }, bikeWhere: '很远的地方', fetchLegMinutes: 20 })
  ok('取车要 20 分钟 → 选公交', r.by === 'bus' && !r.needFetch, r.by)
}

// 4) 车在别处又不能取：打车被砍
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000, bike: { here: false, battery: 70 }, bikeWhere: '老城电影院' })
  ok('车在别处 → 不打车', r.by !== 'taxi', r.by)
}

// 5) 正常：电动车 > 公交 > 走路 > 打车
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000 })
  ok('正常顺序取公交（不是走路/打车）', r.by === 'bus', r.by)
}

// 6) 累了：打车升第二
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000, tired: true })
  ok('累了 → 打车', r.by === 'taxi', r.by)
}

// 7) 赶不及：打车升第二
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 1000, urgent: true })
  ok('赶时间 → 打车', r.by === 'taxi', r.by)
}

// 8) 钱包不够：不打车（走公交）
{
  const r = pickBestTravel({ options: O, nowMin: 700, wallet: 50, tired: true })
  ok('钱包 <100 不打车', r.by === 'bus', r.by)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
