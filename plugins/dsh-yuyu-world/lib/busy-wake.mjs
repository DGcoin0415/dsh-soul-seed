/**
 * 忙时不叫（2026-12-16 master 定：正在吃饭/做事时别被巡检、到点提醒反复叫醒）。
 *
 * 判据只认 world_now 里的「在做：××（HH:MM 结束 / 下班 / …）」：
 *   - 结束时刻还在未来 → busy=true：不叫醒、不推送、不产生提醒；
 *   - 结束时刻已经过了、或根本没写「在做：」→ busy=false：空下来照常唤醒（到点那一刻 + 1 分钟再叫）。
 * 紧急事件（班上来活/门铃/私聊/搭话…）走 urgent 通道，不经过这里拦。
 */

const DOING_END_RE =
  /在做：([^\n]*?)[（(]\s*(\d{1,2}):(\d{2})\s*(?:结束|下班|到家|喝完|做好|吃完|完成|做完|到|好)\s*[）)]/

/**
 * 从 world_now 文本解析当前正在做的事和结束时刻。
 * @returns {{doing: string, until: number} | null}
 */
export function parseDoingEnd(nowText, now = Date.now()) {
  const s = String(nowText || '')
  const m = s.match(DOING_END_RE)
  if (!m) return null
  const h = Number(m[2])
  const mi = Number(m[3])
  if (!(h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null
  const bj = new Date(now + 8 * 3600e3)
  const until = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate(), h, mi, 0) - 8 * 3600e3
  if (!Number.isFinite(until)) return null
  // 跨零点：比如 23:50 结束、现在 00:10（世界文本还没刷新）——结束点已经过 20 分钟，按「已结束」算
  return { doing: String(m[1] || '').trim(), until }
}

/**
 * 现在是不是「正在做事且结束时间未到」。
 * @returns {{busy: boolean, until: number, doing: string}}
 */
export function isBusyNow(nowText, now = Date.now()) {
  const p = parseDoingEnd(nowText, now)
  if (!p) return { busy: false, until: 0, doing: '' }
  return { busy: p.until > now, until: p.until, doing: p.doing }
}

/**
 * 普通唤醒的统一闸：忙时跳过；紧急（urgent=true）永远放行。
 */
export function shouldSkipWake({ nowText, now = Date.now(), urgent = false } = {}) {
  if (urgent) return false
  return isBusyNow(nowText, now).busy
}
