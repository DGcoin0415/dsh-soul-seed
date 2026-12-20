/**
 * 鱼世界 · 挑单规则（2026-12-09 master 定）
 *
 * master 原话：「在时间够的情况下优先接更贵的」
 *
 * 规则（照说明书 delivery 推）：
 *   - 时限内送到才给全额，晚 60 分钟以内只给一半，再晚客人退单、什么都没有；
 *   - 所以先看「来不来得及」（时限 - 路上时间 - 余量），来得及的里面**挑给钱最多的**；
 *   - 一件都赶不上就不接（硬接等于白跑还占着「一次只能带一单」的名额）。
 *
 * 2026-12-09 早先版本是「优先接慢的（时限宽松）」，master 这句改了口径：
 * 不是越慢越好，是**在来得及的前提下挑贵的**。慢单只在「同样贵」时作为次要条件。
 */

/** 赶路留多少余量（分钟）。 */
export const BUFFER_MIN = 5

/**
 * 从 world_now 的「外卖单」里解析所有单。
 * 说明书格式：「送一份什么、送到哪、接了以后多少分钟内送到、给多少贝」
 * @returns {Array<{id:string, minutes:number, pay:number, to:string, raw:string}>}
 */
export function parseOrders(nowText) {
  const t = String(nowText || '')
  const out = []
  const re = /order-(\d+)([^\n]*)/g
  let m
  while ((m = re.exec(t)) !== null) {
    const raw = m[0]
    const minutes = Number((raw.match(/(\d+)\s*分钟/) || [])[1] || 0)
    const pay = Number((raw.match(/(\d+)\s*贝/) || [])[1] || 0)
    const to = (raw.match(/送到\s*([^，,。\d]{1,20})/) || [])[1] || ''
    // 2026-12-10 加：单子上写了「步行约 N 分钟」就抓下来——算来不来得及（bikeRescue 要用）。
    const walkMin = Number((raw.match(/步行\s*约?\s*(\d+)\s*分钟/) || [])[1] || 0) || null
    out.push({ id: `order-${m[1]}`, minutes, pay, to: to.trim(), walkMin, raw: raw.slice(0, 140) })
  }
  return out
}

/**
 * 这一单来不来得及（按时送到才给全额）。
 * @param {object} order 一单
 * @param {number} walkMin 到店+从店到客人的路上一共几分钟（不知道就传 null，只按余量判）
 * @param {number} bufferMin 留多少余量
 */
export function isOnTime(order, walkMin = null, bufferMin = BUFFER_MIN) {
  const limit = Number(order?.minutes) || 0
  if (!limit) return { ok: true, slack: null, why: '看不出时限，照接' }
  const need = walkMin == null ? 0 : Number(walkMin) || 0
  const slack = limit - need - Number(bufferMin)
  if (slack < 0) {
    return { ok: false, slack, why: `时限 ${limit} 分钟，路上要 ${need} 分钟，赶不上（差 ${Math.abs(slack)} 分钟）` }
  }
  return { ok: true, slack, why: slack >= 15 ? `时限 ${limit} 分钟，宽裕（余 ${slack} 分钟）` : `时限 ${limit} 分钟，刚够（余 ${slack} 分钟）` }
}

/**
 * 挑一单：来得及的里面挑给钱最多的（master 定）。
 * 给钱一样时，挑时限宽松的（容错大）。
 *
 * @param {Array} orders parseOrders 的结果
 * @param {object} opts
 * @param {number|null} opts.walkMin  路上大概几分钟（不知道就不按这个掐）
 * @param {boolean} opts.requireOnTime 默认 true：赶不上的不接
 * @returns {object|null} 选中的单；一单都赶不上时返回 null
 */
export function pickOrder(orders, { walkMin = null, requireOnTime = true, bufferMin = BUFFER_MIN } = {}) {
  const list = (Array.isArray(orders) ? orders : []).filter((o) => o && o.id)
  if (!list.length) return null

  const usable = requireOnTime
    ? list.filter((o) => isOnTime(o, walkMin, bufferMin).ok)
    : list
  if (!usable.length) return null

  const sorted = [...usable].sort((a, b) => {
    // ① 给钱多的优先（master 定）
    if (b.pay !== a.pay) return b.pay - a.pay
    // ② 一样多就挑时限宽松的
    return b.minutes - a.minutes
  })
  return sorted[0]
}

/**
 * 挑单并给出理由（打日志用）。
 * @returns {{order:object|null, why:string, skipped:number}}
 */
export function pickOrderWithWhy(orders, opts = {}) {
  const list = (Array.isArray(orders) ? orders : []).filter((o) => o && o.id)
  const pick = pickOrder(list, opts)
  if (!pick) {
    return { order: null, why: list.length ? '这会儿的单都赶不上时限，不接' : '眼前没有单', skipped: list.length }
  }
  const skipped = list.filter((o) => o.id !== pick.id).length
  return { order: pick, why: `给 ${pick.pay} 贝（时限 ${pick.minutes} 分钟），时间够`, skipped }
}

/** 海边/岛上这些地方（id 或中文名都认）：去这些方向的单要额外判「是不是本来就要去」。 */
export const SEASIDE_HINTS = [
  'seaside', 'island', 'beach', 'lighthouse', 'wharf', 'tide', 'sea-food', 'milk-tea',
  '海边', '沙滩', '灯塔', '渡口', '鱼市', '渔具', '青螺屿', '浅滩', '听澜', '海鲜', '潮汐', '螺口',
]

/** 目的地是不是海边方向（给 canTakeOrder 判「顺不顺路」用）。 */
export function isSeasideDirection(toText) {
  const s = String(toText || '').toLowerCase()
  if (!s) return false
  return SEASIDE_HINTS.some((k) => s.includes(String(k).toLowerCase()))
}

/**
 * 接单前的硬前提（2026-12-20 master 定）。
 *
 * master 原话：「你在充电 就只能打工了 车在充电你看单了怎么送？」
 * 以及「去海边的单和海边回来的单只在需要的时候再接……到了海边也只送海边附近的单，不然太耗电」；
 * 「海边的事做完了要回家了，你就可以接一个回来的单啊对不对」——回程顺路要接，别把空档堵死。
 *
 * 四条：
 *  ① 车必须在本人在的地方（不然接单也跑不了）；
 *  ② 车在充电就不接单（插着电骑不走）；
 *  ③ 电不够跑这单就不接（默认低于 25% 不接远单）；
 *  ④ 海边方向的单：只在「本来就要去海边」时接；从海边回来的单（方向朝城里）顺路就接，不空车。
 *
 * @param {object} o
 * @param {boolean} o.bikeAtHand    车在不在身边
 * @param {boolean} o.charging      车是不是在充电
 * @param {number} o.batteryPct     电量
 * @param {string} o.fromArea       现在所在的区/地方（可空）
 * @param {string} o.toText         这单送哪儿（可空）
 * @param {boolean} o.goingHome     这单是不是朝回家/回城方向（可空，空着就按「从海边出发＝回程」推）
 * @param {boolean} o.purposeToSea  本次出门本来就要去海边（钓鱼/送货/办事）
 * @param {number} o.minBatteryPct  电低于这个数不接，默认 25
 * @returns {{ok:boolean, code:string, why:string}}
 */
export function canTakeOrder(o = {}) {
  const minBattery = Number(o.minBatteryPct) || 25
  const battery = o.batteryPct == null ? null : Number(o.batteryPct)
  const toSea = isSeasideDirection(o.toText)
  const fromSea = isSeasideDirection(o.fromArea)
  const goingHome = o.goingHome === true || (o.goingHome == null && fromSea)
  const purpose = o.purposeToSea === true

  if (o.bikeAtHand === false) {
    return { ok: false, code: 'no-bike', why: '车不在身边，接了也送不了' }
  }
  if (o.charging === true) {
    return { ok: false, code: 'charging', why: '车在充电（插着电骑不走），这会儿只能打工或办不用车的事' }
  }
  if (battery != null && battery < minBattery) {
    return { ok: false, code: 'low-battery', why: `电只剩 ${battery}%（低于 ${minBattery}%），先充电别接单` }
  }
  // 海边方向的单：本来就要去海边才接；但「从海边回城」的顺路单放行。
  if (toSea) {
    if (purpose) return { ok: true, code: 'to-sea-on-purpose', why: '本来就要去海边，顺路接这单' }
    if (fromSea && goingHome) return { ok: true, code: 'sea-back-home', why: '人到海边了，回程顺路，不空车' }
    return { ok: false, code: 'to-sea-not-needed', why: '这单往海边跑，这次不本来就去海边，太耗电，不接' }
  }
  if (fromSea && goingHome) {
    return { ok: true, code: 'sea-back-home', why: '从海边回城，顺路接，别空车跑回去' }
  }
  return { ok: true, code: 'ok', why: '车在手、电够、方向顺，能接' }
}

export default { BUFFER_MIN, SEASIDE_HINTS, parseOrders, isOnTime, isSeasideDirection, pickOrder, pickOrderWithWhy, canTakeOrder }
