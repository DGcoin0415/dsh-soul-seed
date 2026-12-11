/**
 * 鱼世界 · 去不去取车（2026-12-09 master 定：按划不划得来算，且要看后面）
 *
 * master 两句话点出的错：
 *   ①「在时间够的情况下优先接更贵的」——挑单按「来得及+给钱多」；
 *   ②「但是有电取车的话可以节省后面的时间吧 电动车也要拿回家」
 *      → 我原来只算「这单值不值」，漏了两件：
 *         a. 电动车能省的是**今天后面所有趟**的时间，不是眼前这一单；
 *         b. **车总要拿回家**，这趟去取本来就要走，不算白花。
 *
 * 所以判据改成：拿「今天还剩的活」来算这趟值不值。
 *   收益 = 后面每一趟省下的时间（按趟数 × 每趟省的分钟）折成钱
 *        + 送一单的工钱
 *        + 「反正要回家」的兜底（车不回，明天更麻烦）
 *   成本 = 去取的路上时间 × 时薪 + 打车费
 * 收益 > 成本 → 去。
 *
 * 尺子用插件现成的「贝/小时」（decide.mjs：外卖约 53 贝/时、零工约 35 贝/时）。
 * 说明书没有这条规则，是按 master 口径算的；所有数字都可注入，改一处就够。
 */

/** 基准时薪（贝/小时）：不干这趟时这段时间本来能挣多少。 */
export const BASE_RATE = 35

/** 一趟外卖平均挣多少、花多久。 */
export const ORDER_AVG_PAY = 18
export const ORDER_AVG_MIN = 25

/** 有车 vs 走路，一趟能省多少分钟（说明书：走路比骑车慢，骑车快得多）。 */
export const SAVE_PER_TRIP_MIN = 15

/**
 * 从 world_find 回执里读某一行的走法。
 * @returns {{walkMin:number|null, taxiMin:number|null, taxiCost:number|null, shut:boolean}}
 */
export function parseRoute(where, findText) {
  const name = String(where || '').trim()
  const t = String(findText || '')
  const line = t.split(/\r?\n/).find((l) => name && l.includes(name)) || t
  return {
    walkMin: Number((line.match(/步行\s*(\d+)\s*分钟/) || [])[1] || 0) || null,
    taxiMin: Number((line.match(/打车\s*(\d+)\s*分钟/) || [])[1] || 0) || null,
    taxiCost: Number((line.match(/打车\s*\d+\s*分钟\s*(\d+)\s*贝/) || [])[1] || 0) || null,
    shut: !/到的时候[^。；;]*关着门|到了[^。；;]*关着门/.test(line) && /关着门|已关门|休息/.test(line),
  }
}

/**
 * 这趟去取车划不划得来（看今天后面还剩多少活用得上车）。
 *
 * @param {object} p
 * @param {number|null} p.walkMin   走过去几分钟
 * @param {number|null} p.taxiMin   打车几分钟
 * @param {number|null} p.taxiCost  打车几贝
 * @param {boolean} p.shut          到那儿关不关门
 * @param {number} p.orderPay       眼前这单能挣多少（不给用平均）
 * @param {number} p.tripsLeft      今天后面还要跑几趟（外卖剩几单 + 零工剩几班，不给按 1）
 * @param {boolean} p.mustHome      车今天必须回（默认 true：master 说「电动车也要拿回家」）
 * @param {number} p.rate           基准时薪
 * @returns {{go:boolean, minutes:number|null, cost:number, gain:number, why:string}}
 */
export function worthFetching({
  walkMin = null, taxiMin = null, taxiCost = null, shut = false,
  orderPay = ORDER_AVG_PAY, tripsLeft = 1, mustHome = true, rate = BASE_RATE,
} = {}) {
  if (shut) {
    return { go: false, minutes: null, cost: 0, gain: 0, why: '那个点关着门，去了也进不去' }
  }
  if (walkMin == null && taxiMin == null) {
    return { go: false, minutes: null, cost: 0, gain: 0, why: '看不出多远，不去冒险' }
  }

  // 两种走法挑时间短的（打车要算钱）
  const byWalk = walkMin != null ? { minutes: walkMin, cost: 0 } : null
  const byTaxi = taxiMin != null ? { minutes: taxiMin, cost: Number(taxiCost) || 0 } : null
  const route = [byWalk, byTaxi].filter(Boolean).sort((a, b) => a.minutes - b.minutes)[0]

  // 成本：去取的路上（单程）+ 打车费
  const costMin = route.minutes
  const cost = (costMin / 60) * Number(rate) + route.cost

  // 收益：
  //   ① 车能省下今天后面每一趟的时间（按 tripsLeft 算）
  //   ② 眼前这单的工钱
  //   ③ 车总要回家——mustHome 时，去取这趟本身算「本来就要做的事」，不算白花
  const savedMin = Math.max(0, Number(tripsLeft) || 0) * SAVE_PER_TRIP_MIN
  const savedMoney = (savedMin / 60) * Number(rate)
  const gain = savedMoney + Number(orderPay)

  const go = mustHome || gain > cost
  const why = go
    ? `去取要 ${costMin} 分钟（折 ${Math.round(cost)} 贝）；车能省下后面 ${tripsLeft} 趟约 ${savedMin} 分钟，还挣 ${orderPay} 贝${mustHome ? '，而且车总要骑回家' : ''}——划算`
    : `去取要 ${costMin} 分钟（折 ${Math.round(cost)} 贝）；后面只剩 ${tripsLeft} 趟，省 ${savedMin} 分钟、挣 ${orderPay} 贝——不太划算，先就地打零工`

  return { go, minutes: costMin, cost, gain, why }
}

/** 便捷：直接给 world_find 原文。 */
export function shouldFetchBike(where, findText, opts = {}) {
  // 2026-12-09：连车停在哪都不知道就别动（mustHome 再真也不能往虚空里走）
  if (!String(where || '').trim()) {
    return { go: false, minutes: null, cost: 0, gain: 0, why: '不知道车停在哪，先去问清楚' }
  }
  const r = parseRoute(where, findText)
  return worthFetching({ ...r, ...opts })
}

export default {
  BASE_RATE, ORDER_AVG_PAY, ORDER_AVG_MIN, SAVE_PER_TRIP_MIN,
  parseRoute, worthFetching, shouldFetchBike,
}
