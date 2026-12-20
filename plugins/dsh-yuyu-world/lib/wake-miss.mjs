/**
 * 叫醒没接住（2026-12-17 交接单第 6 条）
 *
 * 叫醒发出时记一眼基线（当时的 lastActionAt）；过 N 分钟（默认 5，可配 wake.config.missMin）
 * lastActionAt 还没动（没超过基线）→ 判定「没接住」：
 *   - 在 wake.missedWake 写一条带原因/时间/分钟的标记
 *   - 返回 newsLine，由 wake-tick 塞进 news 并过 URGENT_RE（升级提醒）
 *   - wake-tick 还会追加一行到 ~/.dsh/yuyu/state/wake-missed.jsonl
 * lastActionAt 动了 → 清掉观察（正常接住）。
 *
 * 纯函数，不碰盘、不读时钟（时间都由调用方传），selftest 直接测。
 */

export const DEFAULT_MISS_MIN = 5
export const MIN_MISS_MIN = 1
export const MAX_MISS_MIN = 60

/** 把 mutMin 夹到 1..60；坏值回退默认 5。 */
export function normalizeMissMin(raw, fallback = DEFAULT_MISS_MIN) {
  const n = Number(raw)
  const base = Number.isFinite(n) && n > 0 ? n : fallback
  return Math.min(MAX_MISS_MIN, Math.max(MIN_MISS_MIN, Math.round(base)))
}

/** 叫醒真的发出去时调用：记下此刻基线（lastActionAt 快照）。 */
export function markWoken(wake, { at, reason = '', target = '' } = {}) {
  const t = Number(at) || 0
  const watch = {
    at: t,
    lastActionAt: Number((wake && wake.lastActionAt) || 0),
    reason: String(reason || ''),
    target: String(target || ''),
    missed: false,
  }
  if (wake) wake.wokenWatch = watch
  return watch
}

/**
 * 每拍调一次：看这次叫醒有没有接住。
 * 返回 { missed, cleared?, already?, wait?, flag?, newsLine? }；会按需改 wake（写 wokenWatch / missedWake）。
 */
export function evaluateWakeMiss(wake, { now = 0, missMin } = {}) {
  if (!wake || typeof wake !== 'object') return { missed: false }
  const ww = wake.wokenWatch
  if (!ww || !Number(ww.at)) return { missed: false }
  const mins = normalizeMissMin(missMin != null ? missMin : (wake.config && wake.config.missMin) != null ? wake.config.missMin : wake.missMin, DEFAULT_MISS_MIN)
  if (ww.missed) return { missed: false, already: true, flag: wake.missedWake || null }
  const base = Number(ww.lastActionAt || 0)
  const lastAction = Number(wake.lastActionAt || 0)
  // 动过了：比叫醒时的基线新 → 算接住了，撤掉观察
  if (lastAction > base) {
    delete wake.wokenWatch
    return { missed: false, cleared: true, lastActionAt: lastAction }
  }
  const t = Number(now) || 0
  const elapsed = t - Number(ww.at || 0)
  const need = mins * 60_000
  if (elapsed < need) return { missed: false, wait: need - elapsed }
  const flag = {
    at: t,
    wokenAt: Number(ww.at || 0),
    lastActionAt: lastAction,
    minutes: Math.round(elapsed / 60_000),
    missMin: mins,
    reason: String(ww.reason || ''),
    target: String(ww.target || ''),
    escalated: true,
  }
  wake.missedWake = flag
  ww.missed = true
  ww.missedAt = t
  return {
    missed: true,
    flag,
    newsLine: `【没接住】叫醒后 ${flag.minutes} 分钟 lastActionAt 没动（线是 ${mins} 分钟）：${flag.reason || '叫醒'}。这次叫醒没被接住，升级提醒——会话看一眼再决定要不要补。`,
  }
}

/** 清掉「没接住」标记（比如下一次叫醒正常接住时，可按需调用；默认留着给诊断）。 */
export function clearMissed(wake) {
  if (!wake || typeof wake !== 'object') return false
  let had = false
  if (wake.missedWake) { delete wake.missedWake; had = true }
  if (wake.wokenWatch) { delete wake.wokenWatch; had = true }
  return had
}
