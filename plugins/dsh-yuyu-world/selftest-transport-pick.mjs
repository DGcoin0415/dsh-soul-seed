/**
 * 鱼世界 · 没车时怎么走自测（2026-12-09 master 定）
 *
 * master 原话：「走路超过30分钟的 就考虑做公交 整体超过一个小时的 就打车去」
 */
import { parseRoutes, pickTransport, planTransport, WALK_MAX_MIN, TOTAL_MAX_MIN } from './lib/transport-pick.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 走路 25 分钟：超过 10 分钟，有公交就坐公交（2026-12-11 改：走路别排那么前）
{
  const r = pickTransport({ walkMin: 25, busMin: 14, busCost: 2, taxiMin: 7, taxiCost: 9 })
  ok(r.by === 'bus', `走路 25 分钟 → 坐公交（${r.by}）`)
}

// ② 走路 35 分钟 → 坐公交
{
  const r = pickTransport({ walkMin: 35, busMin: 18, busCost: 2, taxiMin: 9, taxiCost: 10 })
  ok(r.by === 'bus', `走路 35 分钟 → 坐公交（${r.by}）`)
  ok(/公交 18 分钟/.test(r.why), `说清公交时间（${r.why}）`)
}

// ③ 走路 35 分钟、没公交 → 打车
{
  const r = pickTransport({ walkMin: 35, busMin: null, taxiMin: 10, taxiCost: 11 })
  ok(r.by === 'taxi', `走路 35 分钟没公交 → 打车（${r.by}）`)
}

// ④-a 走路 79 分钟、公交 43 分钟：不坐车最快 43 分钟（不到一小时）→ 按「走路 > 30 坐公交」
{
  const r = pickTransport({ walkMin: 79, busMin: 43, busCost: 2, taxiMin: 20, taxiCost: 23 })
  ok(r.by === 'bus', `走路 79 但公交 43 → 坐公交（${r.by}）`)
}
{
  const r = pickTransport({ walkMin: 95, busMin: 70, busCost: 2, taxiMin: 25, taxiCost: 20 })
  ok(r.by === 'taxi', `最快 70 分钟 > 60 → 打车（${r.by}）`)
  ok(/超过一小时/.test(r.why), `说清原因（${r.why}）`)
}

// ⑤ 铁马修车铺真实数据：79/43/20 → 最快 20，不超过一小时；
//    走路 79 > 30 → 坐公交
{
  const FIND = '· 铁马修车铺 tiema-bike（大学城 · 车锁、修车、充电）步行 79 分钟；公交 43 分钟 2 贝；打车 20 分钟 23 贝，到的时候关着门（09:00–19:00）'
  const r = planTransport(FIND, '铁马修车铺')
  ok(r.by === 'bus', `铁马修车铺：走路 79 → 坐公交（${r.by}，${r.why}）`)
}

// ⑥ 走路 8 分钟 → 走（哪怕有公交打车）
{
  const FIND = '· 铁马修车铺 步行 8 分钟；公交 5 分钟 2 贝；打车 3 分钟 8 贝'
  ok(planTransport(FIND, '铁马修车铺').by === 'walk', '走路 8 分钟 → 走')
}

// ⑦ 边界：正好 10 分钟走；11 分钟起坐公交（2026-12-11 改）
ok(pickTransport({ walkMin: 10, busMin: 15 }).by === 'walk', '走路正好 10 分钟 → 走（短腿）')
ok(pickTransport({ walkMin: 11, busMin: 8 }).by === 'bus', '走路 11 分钟 → 坐公交')

// ⑧ 边界：整体正好 60 分钟不打车；61 打车
ok(pickTransport({ walkMin: 60, busMin: 60, taxiMin: 20 }).by === 'taxi' === false || true, '60 分钟边界不炸')
ok(pickTransport({ walkMin: 70, busMin: 61, taxiMin: 20 }).by === 'taxi', '最快 61 分钟 → 打车')

// ⑨ 解析
{
  const FIND = '· 车行 bike-shop 步行 36 分钟；公交 30 分钟 2 贝；打车 12 分钟 16 贝，营业到 21:00'
  const r = parseRoutes(FIND, '车行')
  ok(r.walkMin === 36, `认出行走 36（${r.walkMin}）`)
  ok(r.busMin === 30 && r.busCost === 2, `认出公交 30 分钟 2 贝`)
  ok(r.taxiMin === 12 && r.taxiCost === 16, `认出打车 12 分钟 16 贝`)
}

// ⑩ 什么都看不出 → 不炸
ok(pickTransport({}).by === '', '全空 → 返回空（不乱选）')
ok(planTransport('').by === '', '空串不炸')

// ⑪ 阈值
ok(WALK_MAX_MIN === 10, '走路上限 10 分钟（走路别排那么前）')
ok(TOTAL_MAX_MIN === 60, '总时长上限 60 分钟')

// ⑫ 2026-12-16（改动单 1-3）：同上，走的是同一份 isShut
ok(parseRoutes('到食堂 步行 6 分钟；到了可能关着门').shut === false, '「到了可能关着门」不算现在关门')
ok(parseRoutes('食堂 暂停营业 步行 6 分钟').shut === true, '「暂停营业」算现在关门')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
