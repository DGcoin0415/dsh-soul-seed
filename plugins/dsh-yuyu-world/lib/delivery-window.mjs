/**
 * 鱼世界 · 外卖/看单时间窗（唯一口径，2026-12-09 master 定；2026-12-10 补下午档 + 单店窗口）
 *
 * 为什么单独抽出来：同一个窗口原来写在三处、三处不一样——
 *   decide.mjs  17:00–20:00
 *   travel.mjs  17:00–20:00
 *   track-blocks 19:00–23:30
 * 于是「19:30 该不该看单」在不同分支里答案不同，决策说去、轨道说不去，来回拉。
 *
 * 口径按店上实测（shared/资料/外卖贴单时间.md）：
 *   早餐 06:00–10:30（早春/北坡包子铺）
 *   午饭 11:00–13:30（二食堂/红汤记/榕下米粉）
 *   下午 14:00–17:00（街角咖啡 14:00–16:30、浅滩奶茶 14:00–17:00）——2026-12-10 补：
 *     原来没有这一档，14 点窗口开了全城判断「不在窗口」，人就干等着不动（14:00–14:53 实录）。
 *   晚饭 17:00–20:30（榕下米粉 17:00–20:30、老街面馆 17:00–20:00、湾里人家 17:00–20:30）
 *   夜宵 19:00–23:30（渔火烧烤 19:00–23:30）
 *   晚饭和夜宵有重叠，合并成 17:00–23:30 更省事——具体哪家开没开交给单店窗口 + 营业时间台账判。
 */

/** 全城窗口（分钟数，[start, end]） */
export const DELIVERY_WINDOWS = [
  [6 * 60, 10 * 60 + 30], // 早餐
  [11 * 60, 13 * 60 + 30], // 午饭
  [14 * 60, 17 * 60], // 下午（街角咖啡 / 浅滩奶茶）
  [17 * 60, 23 * 60 + 30], // 晚饭 + 夜宵
]

/** 窗口字符串，给轨道/planner 用。 */
export const DELIVERY_WINDOW_TEXT = '06:00-10:30,11:00-13:30,14:00-17:00,17:00-23:30'

/**
 * 单店贴单窗口（分钟数，[start, end]；end < start 表示跨夜）。
 * 来源：shared/资料/外卖贴单时间.md 实测记录 + 今天 world_now 店上原文。
 * 表里没有的店不拦（未知店按全城窗口放行），看到新的窗口先记进 md 再补到这里。
 */
export const SPOT_WINDOWS = {
  'cafe-corner': [[8 * 60 + 30, 10 * 60 + 30], [14 * 60, 16 * 60 + 30]], // 08:30–10:30, 14:00–16:30
  noodle: [[11 * 60, 13 * 60 + 30], [17 * 60, 20 * 60]], // 11:00–13:30, 17:00–20:00
  'res-kitchen': [[11 * 60, 13 * 60 + 30], [17 * 60, 20 * 60 + 30]], // 11:00–13:30, 17:00–20:30
  canteen: [[11 * 60, 13 * 60], [17 * 60, 19 * 60]], // 11:00–13:00, 17:00–19:00
  'rongxia-rice': [[17 * 60, 20 * 60 + 30]], // 17:00–20:30
  'hongtang-mlt': [[11 * 60, 13 * 60 + 30], [17 * 60, 22 * 60 + 30]], // 11:00–13:30, 17:00–22:30
  'qiantan-milktea': [[14 * 60, 17 * 60], [19 * 60, 22 * 60]], // 14:00–17:00, 19:00–22:00
  bbq: [[17 * 60, 2 * 60]], // 17:00–02:00（跨夜）
  'zaochun-buns': [[7 * 60, 9 * 60 + 30]], // 07:00–09:30
  'beipo-buns': [[7 * 60, 9 * 60 + 30]], // 07:00–09:30
}

/** 现在（当天分钟数）在不在窗口里。 */
export function inDeliveryWindow(nowMin) {
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return false
  return DELIVERY_WINDOWS.some(([s, e]) => (e >= s ? m >= s && m <= e : m >= s || m <= e))
}

/** 现在是哪一档（早餐/午饭/下午/晚饭夜宵/不在窗口）。 */
export function deliveryWindowName(nowMin) {
  const m = Number(nowMin)
  if (m >= 6 * 60 && m <= 10 * 60 + 30) return '早餐'
  if (m >= 11 * 60 && m <= 13 * 60 + 30) return '午饭'
  if (m >= 14 * 60 && m <= 17 * 60) return '下午'
  if (m >= 17 * 60 && m <= 23 * 60 + 30) return '晚饭夜宵'
  return ''
}

/**
 * 这家店这会儿贴不贴单（按单店窗口）。
 * 没记过窗口的店返回 true（不拦），别让「没台账」变成「去不了」。
 */
export function inSpotWindow(place, nowMin) {
  const id = String(place || '')
  const wins = SPOT_WINDOWS[id]
  if (!wins || !wins.length) return true
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return true
  return wins.some(([s, e]) => (e >= s ? m >= s && m <= e : m >= s || m <= e))
}

export default { DELIVERY_WINDOWS, DELIVERY_WINDOW_TEXT, SPOT_WINDOWS, inDeliveryWindow, deliveryWindowName, inSpotWindow }
