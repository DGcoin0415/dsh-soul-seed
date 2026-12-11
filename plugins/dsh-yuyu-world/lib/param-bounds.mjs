/**
 * 鱼世界 · 参数边界（唯一来源，2026-12-09 加）
 *
 * 起因：自进化把 gapMin 从 5 调到 7，`wake-config.mjs` 读回来时又用
 * `Math.min(…, 5)` 硬顶回去——调了等于没调，报告还写「没生效」。
 * 边界写两处就会打架，所以收成这一份：自进化按它给上下界，读写配置按它夹。
 */
export const PARAM_BOUNDS = {
  idleMin: [5, 30],
  gapMin: [2, 15],
  urgentGapMin: [1, 10],
  dayMax: [6, 60],
  remindAheadMin: [0, 30],
  homeBufferMin: [0, 60],
}

/** 把值夹进边界；不是数或没边界就原样返回。 */
export function clampParam(key, v) {
  const b = PARAM_BOUNDS[key]
  const n = Number(v)
  if (!Number.isFinite(n)) return v
  if (!b) return n
  return Math.min(b[1], Math.max(b[0], n))
}

export default { PARAM_BOUNDS, clampParam }
