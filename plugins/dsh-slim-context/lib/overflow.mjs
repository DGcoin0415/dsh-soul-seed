// 溢出抢救（2026-12-02 master 定）：模型接口报「上下文超限」时，别再等 65% 阈值，
// 直接强制压一轮最狠的，把这一轮请求救回来。学的是 compaction-basic 的溢出恢复。
// 挂 agent/request-error；识别不出是溢出的错误一律原样放行，绝不吞别的错。
import { audit } from './audit.mjs'

const OVERFLOW_RE = /context.?length|context.?window|too many tokens|maximum context|context.?overflow|prompt is too long|input too long|超出.{0,6}(长度|上限|窗口)|上下文.{0,6}(超|过长|太长)/i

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
