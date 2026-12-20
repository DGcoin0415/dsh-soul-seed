/**
 * 鱼世界 · 「这家店现在关没关」的唯一判据（2026-12-16，改动单 1-3）
 *
 * 起因：同一句判据在 bike-fetch.mjs、transport-pick.mjs、act.mjs 各写一份，三份口径还不一样
 * （act 少认「已关门/休息」，另两处把「休息」当闭店）——于是「到的时候可能关着门」这种
 * 「对到达时刻的假设」被当成「现在关门」，白砍掉本来能去的店。
 *
 * 口径（只认世界原文，不猜）：
 *  ①「到的时候/到了 … 关着门」说的是到达时的可能性，不是现在 → 不算 shut；
 *  ②行尾明写「暂停营业 / 关着门 / 还没开门 / 已打烊 / 已关门 / 不营业」→ shut；
 *  ③「休息」只认店门语境（店/铺/馆/摊…休息、歇业），别把 world_now 的「在做：休息」当闭店。
 */
const ARRIVE_RE = /到的时候[^。；;]*关着门|到了[^。；;]*关着门/
const SHUT_RE = /暂停营业|关着门|还没开门|已打烊|已关门|不营业/
const REST_RE = /(店|门|铺|馆|摊|市|行|堂)[^。；;]{0,6}(休息|歇业|休整)/

/** 这一行写的是不是「现在关着」。 */
export function isShut(line) {
  const s = String(line == null ? '' : line)
  if (!s.trim()) return false
  if (ARRIVE_RE.test(s)) return false
  if (SHUT_RE.test(s)) return true
  return REST_RE.test(s)
}

export default { isShut }
