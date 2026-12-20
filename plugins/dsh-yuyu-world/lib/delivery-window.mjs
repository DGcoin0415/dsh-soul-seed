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

// 2026-12-20 master 定：营业时间 + 外卖贴单时间合成一张表，唯一数据源在 place-table.mjs
// （表文件 ~/.dsh/yuyu/place-table.json）。这里只转出去，别再另写一份。
import { DELIVERY_WINDOWS, DELIVERY_WINDOW_TEXT, SPOT_WINDOWS } from './place-table.mjs'
export { DELIVERY_WINDOWS, DELIVERY_WINDOW_TEXT, SPOT_WINDOWS }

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

/** 2026-12-16（改动单 1-11）：这一轮里撞到的「没登记窗口」的店，给上层喊一声用。 */
const _unregistered = new Set()

/** 这家店的窗口登记情况——known=false 就是「没登记」，别默默当开着。 */
export function spotWindowOf(place) {
  const id = String(place || '')
  const wins = SPOT_WINDOWS[id]
  return Array.isArray(wins) && wins.length ? { known: true, windows: wins } : { known: false, windows: null }
}

/** 取走并清空「没登记窗口」的店名（travel 打一条痕用）。 */
export function takeUnregisteredSpots() {
  const list = Array.from(_unregistered)
  _unregistered.clear()
  return list
}

/**
 * 这家店这会儿贴不贴单（按单店窗口）。
 * 没记过窗口的店仍返回 true（不拦——「没台账」不等于「去不了」），
 * 但会记进 _unregistered，由 travel 打一条「未登记，先 world_now 看牌子」的痕，
 * 不再静默放行（2026-12-16，改动单 1-11）。
 */
export function inSpotWindow(place, nowMin) {
  const id = String(place || '')
  const wins = SPOT_WINDOWS[id]
  if (!wins || !wins.length) {
    if (id) _unregistered.add(id)
    return true
  }
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return true
  return wins.some(([s, e]) => (e >= s ? m >= s && m <= e : m >= s || m <= e))
}

export default {
  DELIVERY_WINDOWS, DELIVERY_WINDOW_TEXT, SPOT_WINDOWS,
  inDeliveryWindow, deliveryWindowName, inSpotWindow, spotWindowOf, takeUnregisteredSpots,
}
