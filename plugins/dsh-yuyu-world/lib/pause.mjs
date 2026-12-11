/**
 * 鱼世界 · 暂停键（2026-12-09 master 定）
 *
 * 用途：master 说「我让你去的事先办，别的先停」，插件就把自己那套自动动作停下，
 * 等这件事办完再继续——别让插件的自动决定把会话发出去的行程又拽回去（今早那个循环就是这么来的）。
 *
 * 只停「插件自己发的」：wake-tick 的决策/找单/自动卖鱼/行程、自动售鱼自触发；
 * 会话里显式发的 yuyu go/do 照常能发（master 指的事要办）。
 *
 * 存 wake.pause = { at, until, reason, by }；until 是安全线，到点自动恢复，免得忘了解。
 */
export const PAUSE_DEFAULT_MIN = 120

/** 现在是否暂停中（到点自动失效，不写盘）。 */
export function pauseActive(wake, now = Date.now()) {
  const p = wake && wake.pause
  if (!p || !p.at) return null
  const until = Number(p.until || 0)
  if (until && now >= until) return null
  return p
}

/** 打开暂停。minutes ≤ 0 表示不设安全线（危险，只在 master 明说时用）。 */
export function setPause(wake, { reason = '', minutes = PAUSE_DEFAULT_MIN, by = 'master' } = {}, now = Date.now()) {
  const min = Number(minutes)
  const until = Number.isFinite(min) && min > 0 ? now + min * 60_000 : 0
  wake.pause = { at: now, until, reason: String(reason || ''), by: String(by || '') }
  return wake.pause
}

/** 取消暂停（我的事办完了）。 */
export function clearPause(wake) {
  const was = wake && wake.pause ? { ...wake.pause } : null
  if (wake) delete wake.pause
  return was
}

/** 暂停时给日志/新闻用的一句话。 */
export function pauseNote(p) {
  if (!p) return ''
  const until = Number(p.until || 0)
  const hh = until ? new Date(until + 8 * 3600e3).toISOString().slice(11, 16) : ''
  return `暂停中${p.reason ? `：${p.reason}` : ''}${hh ? `（到 ${hh} 自动恢复）` : ''}`
}
