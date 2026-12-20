/**
 * 鱼世界 · 动手前因果闸（2026-12-19 master 定：「每次动都要看下因果」）
 *
 * 背景：causes.mjs 95 条 / causal.jsonl 3138 条边只是「事后贴文案」，真正动前的判据散在各模块、
 * 还漏（12-19 下午：车在充电 57% 还打算下班直接去看单——送外卖骑车时充不了电，必须车停在充电点才充）。
 *
 * 做法：把高频、已经定过的因果写成纯函数，在 mcp-call 发 world_go 之前统一过一遍。
 * 只拦「肯定错」的，拿不准不拦（宁可漏拦也不误伤）。纯函数，不碰上下文，selftest 直接测。
 */

/** 从 world_now 文本取车辆状态（与 travel-by.chargeState 同口径的简化版） */
export function bikeState(nowText = '') {
  const t = String(nowText || '')
  const line = (t.match(/电动车：([^\n]*)/) || [])[1] || ''
  const pct = Number((line.match(/(\d+)%/) || [])[1] ?? NaN)
  const charging = /充电/.test(line) && !/不充电|没充电|未充电/.test(line)
  const broken = /坏|修/.test(line) && !/不修/.test(line)
  const here = /停在你身边|停在这里|在身边|正骑着/.test(line)
  return { pct: Number.isFinite(pct) ? pct : null, charging, broken, here, line }
}

/** 贴单店 id 清单（来自 delivery-window.SPOT_WINDOWS 的 key，由调用方传入） */
export const ORDER_SPOT_IDS = [
  'street-coffee', 'oldtown-noodles', 'wanli', 'canteen', 'rongxia-rice', 'hongtang-mlt',
  'milk-tea', 'yuhuo', 'zaochun-buns', 'beipo-buns', 'snack-street', 'seafood',
]

/**
 * 动手前过因果：返回 { block:boolean, code, msg }。
 * @param {{tool:string, args:object, nowText:string}} p
 */
import { inSpotWindow } from './delivery-window.mjs'

export function causalGuard({ tool = '', args = {}, nowText = '', minuteOfDay = null } = {}) {
  if (tool !== 'world_go') return { block: false }
  const place = String(args.place || '')
  const by = String(args.by || '')
  const b = bikeState(nowText)
  // 因果①：车在充电且电不到六成 → 车必须留在充电点充（送外卖/骑车时充不了电）；
  //   这时去贴单店看单/跑单 = 半路没电或刚插上就拔，白费。要骑更不允许（travel-by 也会拦，这里先说清因）。
  if (b.charging && b.pct !== null && b.pct < 60 && ORDER_SPOT_IDS.includes(place)) {
    return {
      block: true,
      code: 'CAUSAL_CHARGE_SPOT',
      msg: `车还在充电（${b.pct}%，不到六成）——送外卖骑车时充不了电，先等充满到六成再去看单；空档就地零工/吃饭/充电`,
    }
  }
  // 因果②：车在充电不到六成、还指定骑车走 → 直接把因说出来
  if (b.charging && b.pct !== null && b.pct < 60 && by === 'ebike') {
    return {
      block: true,
      code: 'CAUSAL_CHARGE_RIDE',
      msg: `车在充电（${b.pct}%，不到六成）：现在拔电骑走会断充电、下午没电；先充到六成，或就近走路/公交/打车`,
    }
  }
  // 2026-12-19 master 抓：别把「贴单窗口」硬闸套在 world_go 上——
  // world_go 不带意图，去二食堂可以是吃饭/上零工（35 贝/班），15:49 去打工被它拦成「白跑」。
  // 窗口只能拦「为了看单而换店」那件事，已在 wake-tick 接单循环里按 inSpotWindow 挑店，这里不再拦 world_go。
  return { block: false }
}

export default { causalGuard, bikeState, ORDER_SPOT_IDS }
