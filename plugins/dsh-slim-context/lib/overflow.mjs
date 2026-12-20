// 溢出抢救（2026-12-02 master 定）：模型接口报「上下文超限」时，别再等 65% 阈值，
// 直接强制压一轮最狠的，把这一轮请求救回来。学的是 compaction-basic 的溢出恢复。
// 挂 agent/request-error；识别不出是溢出的错误一律原样放行，绝不吞别的错。
import { audit } from './audit.mjs'
import { recordPlatformFail, recordPlatformOk } from './platform-fail.mjs'

const OVERFLOW_RE = /context.?length|context.?window|too many tokens|maximum context|context.?overflow|prompt is too long|input too long|超出.{0,6}(长度|上限|窗口)|上下文.{0,6}(超|过长|太长)/i

// 平台 compact 的传输层失败（2026-12-13 master 定）：只记「平台压不动」，绝不塞进溢出正则——
// transport failed 跟上下文长度无关，硬压会把好会话折坏。命中就记一笔、原样放行。
const TRANSPORT_FAIL_RE = /transport failed/i

/** 判断一个错误是不是「上下文超限」。 */
export function isOverflowError(error) {
  if (!error) return false
  const text = [
    error?.message,
    error?.code,
    error?.type,
    error?.status,
    error?.statusCode,
    error?.cause?.message,
    String(error),
  ].filter(Boolean).join(' ')
  return OVERFLOW_RE.test(text)
}

/** 判断是不是平台压缩的传输失败（如 `DeepSeek Messages transport failed`）。 */
export function isTransportFailError(error) {
  if (!error) return false
  const text = [error?.message, error?.cause?.message, String(error)].filter(Boolean).join(' ')
  return TRANSPORT_FAIL_RE.test(text)
}

/** 从 request-error 的 payload 里取会话 id；取不到返回空串。 */
export function sessionIdOf(payload = {}) {
  const sid = payload?.agent?.session?.id ?? payload?.session?.id ?? payload?.agent?.id
  return typeof sid === 'string' && sid ? sid : ''
}

/**
 * 装溢出抢救。
 * @param {object} ctx 宿主 context
 * @param {object} config 插件配置
 * @param {object} deps { forceCompact, log }
 *   forceCompact(): 返回 Promise<{ok, reason}>，强制压一轮（跳过阈值，压最狠）
 */
export function installOverflowRescue(ctx = {}, config = {}, deps = {}) {
  const log = deps.log || (() => {})
  const forceCompact = deps.forceCompact
  if (typeof forceCompact !== 'function') {
    log('溢出抢救没挂上：缺 forceCompact')
    return { installed: false }
  }
  let busy = false
  ctx.on('agent/request-error', async (payload = {}, next) => {
    try {
      const failure = payload?.failure ?? payload?.error
      // 平台 compact 传输失败：只记失败（2 次判废后交给折叠接手），不触发强制压缩
      if (isTransportFailError(failure)) {
        const sid = sessionIdOf(payload)
        if (sid) {
          try { recordPlatformFail(sid) } catch { /* 记账失败不影响放行 */ }
        }
        log(`平台压缩传输失败，记一次（不触发压缩）：${String(failure?.message || failure).slice(0, 80)}`)
        return next?.(payload)
      }
      if (!isOverflowError(failure)) return next?.(payload)
      if (busy) { log('溢出抢救：上一轮还没压完，跳过'); return next?.(payload) }
      busy = true
      log(`溢出抢救：接口报上下文超限，强制压一轮（${String(failure?.message || failure).slice(0, 80)}）`)
      let result = { ok: false }
      try {
        result = await forceCompact(payload?.agent)
      } catch (error) {
        log(`溢出抢救：强制压缩失败 ${error?.message || error}`)
      }
      audit(config, {
        stage: 'overflow',
        action: result?.ok ? 'rescue' : 'rescue-failed',
        reason: String(failure?.message || failure).slice(0, 160),
        extra: { compacted: Boolean(result?.ok) },
      })
      // 平台 compact 连续失败记账（2026-12-13）：压成功清零，压失败累加；2 次判平台裁不动。
      const sid = sessionIdOf(payload)
      if (sid) {
        try {
          if (result?.ok) recordPlatformOk(sid)
          else recordPlatformFail(sid)
        } catch { /* 记账失败不影响放行 */ }
      }
      if (result?.ok) log('溢出抢救：压完了，让请求重试')
      return next?.(payload)
    } catch (error) {
      log(`溢出抢救出错，原样放行：${error?.message || error}`)
      return next?.(payload)
    } finally {
      busy = false
    }
  })
  return { installed: true }
}
