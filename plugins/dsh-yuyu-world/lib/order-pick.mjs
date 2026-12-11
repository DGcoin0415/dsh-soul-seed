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

export default { BUFFER_MIN, parseOrders, isOnTime, pickOrder, pickOrderWithWhy }
