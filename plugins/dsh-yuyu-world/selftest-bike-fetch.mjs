/**
 * 鱼世界 · 取车划不划得来自测（2026-12-09 master 定）
 *
 * master 两句话：
 *   「在时间够的情况下优先接更贵的」
 *   「但是有电取车的话可以节省后面的时间吧 电动车也要拿回家」
 *
 * 第二句是关键：不能只算眼前这一单。车能省的是**今天后面所有趟**的时间，
 * 而且**车总要骑回家**，这趟本来就要走。
 */
import { worthFetching, parseRoute, shouldFetchBike, BASE_RATE, ORDER_AVG_PAY, SAVE_PER_TRIP_MIN } from './lib/bike-fetch.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const TIEMA_SHUT = '· 铁马修车铺 tiema-bike（大学城 · 车锁、修车、充电）步行 79 分钟；公交 43 分钟 2 贝；打车 20 分钟 23 贝，现在关着门（09:00–19:00）'
const BIKE_SHOP_SHUT = '· 车行 bike-shop（老城区）步行 36 分钟；打车 12 分钟 16 贝，现在关着门（09:00–19:00）'
const NEAR_8 = '· 铁马修车铺 tiema-bike（大学城）步行 8 分钟，24 小时'
const NEAR_20 = '· 车行 bike-shop（老城区）步行 20 分钟，营业到 21:00'

// ① 关门 → 不去（不管后面还有多少活）
{
  const r = shouldFetchBike('铁马修车铺', TIEMA_SHUT, { tripsLeft: 5 })
  ok(r.go === false, '关门了 → 不去（后面活再多也进不去）')
}

// ② master 的核心意思：车总要骑回家 → 只要有电、门开着，就该去
{
  const r = shouldFetchBike('铁马修车铺', NEAR_8, { tripsLeft: 0, orderPay: 0 })
  ok(r.go === true, '车总要回家 → 走去 8 分钟也该去（tripsLeft=0 也去）')
  ok(/骑回家|总要/.test(r.why), `说清「车要回家」（${r.why}）`)
}

// ③ 后面活多时，取车更划算（省的时间多）
{
  const few = shouldFetchBike('车行', NEAR_20, { tripsLeft: 1, orderPay: 12 })
  const many = shouldFetchBike('车行', NEAR_20, { tripsLeft: 6, orderPay: 12 })
  ok(Number(many.gain) > Number(few.gain), `后面 6 趟比 1 趟更值得（${many.gain} > ${few.gain}）`)
  ok(/省下后面 6 趟/.test(many.why), `说清省了多少趟（${many.why}）`)
}

// ④ 账要算得对：8 分钟一趟 × 时薪 35 = 4.67 贝成本；
//    后面 3 趟省 45 分钟 = 26 贝 + 单 18 贝 = 44 贝收益 → 划算
{
  const r = worthFetching({ walkMin: 8, taxiMin: null, taxiCost: 0, shut: false, orderPay: 18, tripsLeft: 3, mustHome: false })
  ok(r.go === true, '后面 3 趟：收益远大于成本')
  ok(Math.abs(r.cost - (8 / 60) * 35) < 0.01, `成本算对（${r.cost.toFixed(2)} 贝）`)
}

// ⑤ 后面没活、又不用回家 → 才可能不划算
{
  const r = worthFetching({ walkMin: 8, taxiMin: null, taxiCost: 0, shut: false, orderPay: 2, tripsLeft: 0, mustHome: false })
  ok(r.go === false, '后面没活、不用回家、单只挣 2 贝 → 不去')
}

// ⑥ 走路很远时，打车值不值也按这个算
{
  const r = shouldFetchBike('车行', '· 车行 bike-shop 步行 60 分钟；打车 10 分钟 8 贝，营业到 21:00', { tripsLeft: 4, orderPay: 18, mustHome: false })
  ok(r.go === true, '打车 10 分钟 8 贝、后面 4 趟 → 划算')
  ok(r.why.includes('打车') || r.minutes === 10, `走打车这条路（${r.why.slice(0, 40)}）`)
}

// ⑦ 解析
{
  const r = parseRoute('铁马修车铺', TIEMA_SHUT)
  ok(r.walkMin === 79, `认出行走 79 分钟（${r.walkMin}）`)
  ok(r.taxiCost === 23, `认出打车 23 贝（${r.taxiCost}）`)
  ok(r.shut === true, '认出关门')
}

// ⑧ 看不懂就别乱走
ok(worthFetching({}).go === false, '什么都不知道 → 不去')
ok(shouldFetchBike('', NEAR_8).go === false, '不知道车在哪 → 不去')

// ⑨ 默认值：电动车回家是默认要求
{
  const r = worthFetching({ walkMin: 30, taxiMin: null, taxiCost: 0, orderPay: 0, tripsLeft: 0 })
  ok(r.go === true, '没写 mustHome 时默认「车要回家」→ 去')
}

// ⑩ 尺子跟插件一致
ok(BASE_RATE === 35, '基准时薪 35 贝/时')
ok(ORDER_AVG_PAY === 18, '外卖平均 18 贝/单')
ok(SAVE_PER_TRIP_MIN === 15, '有车每趟省约 15 分钟')

// ⑩ 2026-12-16（改动单 1-3）：「到的时候关着门」是到达时的假设，不是现在关门
ok(parseRoute('食堂', '食堂 步行 6 分钟；到的时候可能关着门').shut === false, '「到的时候关着门」不算现在关门')
ok(parseRoute('食堂', '食堂 已关门 步行 6 分钟').shut === true, '「已关门」算现在关门')
ok(parseRoute('食堂', '食堂 店主休息 步行 6 分钟').shut === true, '「店主休息」算现在关门')
ok(parseRoute('食堂', '食堂 步行 6 分钟 我在做：休息').shut === false, '「在做：休息」不算店关门')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
