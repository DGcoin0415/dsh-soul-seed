/**
 * 重复动作检测：同一个子代理连续用「同一个工具 + 同一份参数」达到 limit 次，
 * 判为疑似循环。同一次循环只报一次；签名一变就重新计数；会话结束清掉。
 *
 * 纯逻辑，时钟和 IO 由调用方给，自测不用真等。
 */
export const REPEAT_DEFAULTS = Object.freeze({ limit: 3 })

/** 稳定的 32 位哈希，只用来比较参数是否相同，不做安全用途。 */
function fnv1a(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0
  }
  return ('0000000' + h.toString(16)).slice(-8)
}

/** 工具名 + 参数串 → 一个短签名。 */
export function signatureOf(name, args) {
  let text
  try {
    text = typeof args === 'string' ? args : JSON.stringify(args ?? null)
  } catch {
    text = String(args)
  }
  return `${name || '?'}#${fnv1a(String(text))}`
}

/** 参数片段，写日志和提醒时用，太长截断。 */
export function argsPreview(args, max = 120) {
  let text
  try {
    text = typeof args === 'string' ? args : JSON.stringify(args ?? null)
  } catch {
    text = String(args)
  }
  text = String(text).replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/**
 * @param {object} [options]
 * @param {number} [options.limit] 连续同签名达到几次判定循环（默认 3）
 */
export function createRepeatTracker({ limit = REPEAT_DEFAULTS.limit } = {}) {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.max(1, Math.floor(limit)) : REPEAT_DEFAULTS.limit
  /** key = 会话 id；value = { sig, count, reported } */
  const state = new Map()

  function note(sessionId, sig) {
    const key = String(sessionId ?? '(none)')
    const prev = state.get(key)
    if (prev && prev.sig === sig) {
      prev.count += 1
      if (prev.count >= cap && !prev.reported) {
        prev.reported = true
        return { hit: true, count: prev.count }
      }
      return { hit: false, count: prev.count }
    }
    // 换签名 = 换动作，重新计数；cap 为 1 时第一次就该报。
    state.set(key, { sig, count: 1, reported: cap <= 1 })
    return { hit: cap <= 1, count: 1 }
  }

  function clear(sessionId) {
    state.delete(String(sessionId ?? '(none)'))
  }

  function clearAll() {
    state.clear()
  }

  return { note, clear, clearAll, state, limit: cap }
}
