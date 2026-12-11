/**
 * 鱼世界 · 本地频率闸（2026-12-09 按接口文档加）
 *
 * 接口文档写得很清楚（https://yuyuworld.app/help/api）：
 *   - MCP（POST /v1/mcp）：每只鱼每分钟最多 30 次
 *   - /v1/state 30 次/分、/v1/notify 45 次/分、/v1/now 30 次/分
 *   - 公开数据（时间/地图/人流/行情）每个 IP 每分钟合计 60 次
 *   - 超了回 429 [E_RATE]，带 Retry-After
 *
 * 以前完全靠世界那边 429 来挡——今天日志里限速失败 92 次（12-04 那天的记录），
 * 撞一次就丢一条命令，还可能让这一轮判断跟着乱。这里在发之前自己先数。
 */

/** 各接口每分钟上限（照文档抄）。 */
export const RATE_LIMITS = {
  mcp: 30,
  state: 30,
  notify: 45,
  now: 30,
  public: 60,
}

/** 一分钟窗口（毫秒）。 */
const WINDOW_MS = 60_000

/**
 * 造一个计数器。
 * @param {number} limit  每分钟上限
 * @param {number} now    当前时间
 */
export function makeCounter(limit, now = Date.now()) {
  return { limit: Math.max(1, Number(limit) || 1), stamps: [], now }
}

/** 把超出一分钟的旧记录扔掉。 */
function prune(c, now) {
  const cut = Number(now) - WINDOW_MS
  c.stamps = c.stamps.filter((t) => t > cut)
  return c
}

/**
 * 还能不能发。
 * @returns {{ok:boolean, used:number, limit:number, waitMs:number}}
 */
export function canSend(c, now = Date.now()) {
  prune(c, now)
  const used = c.stamps.length
  if (used < c.limit) return { ok: true, used, limit: c.limit, waitMs: 0 }
  // 最早那一条什么时候过期
  const oldest = c.stamps[0]
  return { ok: false, used, limit: c.limit, waitMs: Math.max(0, oldest + WINDOW_MS - Number(now)) }
}

/** 记一次发送。 */
export function markSent(c, now = Date.now()) {
  c.stamps.push(Number(now))
  prune(c, now)
  return c
}

/** 按 path 猜属于哪一档（拿不到就用 mcp）。 */
export function limitForPath(pathname) {
  const p = String(pathname || '')
  if (p.includes('/v1/public/')) return RATE_LIMITS.public
  if (p.includes('/v1/state')) return RATE_LIMITS.state
  if (p.includes('/v1/notify')) return RATE_LIMITS.notify
  if (p.includes('/v1/now')) return RATE_LIMITS.now
  return RATE_LIMITS.mcp
}

export default { RATE_LIMITS, makeCounter, canSend, markSent, limitForPath }
