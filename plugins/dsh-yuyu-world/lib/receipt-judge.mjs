/**
 * 鱼世界 · 回执与动作判定（2026-12-14 master 定）
 *
 * 病根（12-14 18:55 活案例）：
 * - 「已排队·未确认」不是回执，但会话把它当成了已发出去，嘴上说「在路上」而世界没动；
 * - 排队命令真回执在 pump 里回来，却没推回会话；
 * - 桥待办写了一把 master 目的锁（15 分钟），把手上有单的送单 go 也拦了。
 *
 * 这里只放纯判断，不碰 IO；调用点在 mcp-call.mjs / world-queue.mjs。
 */

/** 一次 go/do 的「发前状态、发后状态、回执文本」能不能算真生效。 */
export function judgeActionApplied({ before = '', after = '', reply = '' } = {}) {
  const rep = String(reply || '').trim()
  if (/^已排队|只是排进队列|未确认/.test(rep) && !/出发：|到达：|做好了|拿到|送到/.test(rep)) {
    return { applied: false, reason: '只是排队/未确认，不算回执' }
  }
  const b = String(before || '').trim()
  const a = String(after || '').trim()
  if (rep && /出发：|改主意了|到达：|出发去|拿到了|送到|交给|做好了|买了|吃了|喝了|换上/.test(rep)) {
    return { applied: true, reason: '回执写明动作已发生' }
  }
  if (b && a && b !== a) return { applied: true, reason: '发前发后状态变了' }
  return { applied: false, reason: '没回执，也没看出状态变化' }
}

/** 排队之后该等、该查队列、该重试还是停手。 */
export function judgeQueueReceipt({ sinceQueuedMs = 0, gotReceipt = false, queueLen = 0 } = {}) {
  const ms = Number(sinceQueuedMs) || 0
  const len = Number(queueLen) || 0
  if (gotReceipt) return { action: 'done', reason: '回执已到' }
  if (ms < 20_000) return { action: 'wait', reason: '刚排队，还不到 20 秒' }
  if (ms < 60_000) return { action: 'check_queue', reason: '排队超过 20 秒没回执，去查 queue.json 卡在谁' }
  if (len > 0) return { action: 'check_queue', reason: '排队超过 1 分钟还有积压，查队列别盲重试' }
  if (ms < 120_000) return { action: 'retry', reason: '队列空了、超过 1 分钟还没回执，可以重试一次' }
  return { action: 'stop', reason: '超过 2 分钟没回执，停手先看世界状态再定' }
}

/**
 * master 目的锁该不该拦这条 go。
 * @param {object} p
 * @param {{place:string, at:number, until:number}|null} p.lock
 * @param {string} p.place      这条想去的
 * @param {number} p.nowMs
 * @param {boolean} [p.isSession] 会话自己发的（重写锁，不拦）
 * @param {boolean} [p.carryingOrder] 手上有外卖（送单优先，不拦）
 */
export function judgeDestLock({ lock = null, place = '', nowMs = Date.now(), isSession = false, carryingOrder = false } = {}) {
  if (!lock || !lock.place) return { allow: true, reason: '没有锁' }
  if (isSession) return { allow: true, reason: '会话自己发的，重写锁' }
  const p = String(place || '')
  if (!p) return { allow: true, reason: '没填目的地' }
  if (lock.until && nowMs >= Number(lock.until)) return { allow: true, reason: '锁过期了' }
  if (p === lock.place) return { allow: true, reason: '去的就是锁定的目的地' }
  if (/^(home|jia|家|银杏里|downstairs)$/.test(p)) return { allow: true, reason: '回家放行' }
  if (carryingOrder) return { allow: true, reason: '手上有外卖，送单优先，不被目的锁拦' }
  return { allow: false, reason: `master 刚定了去 ${lock.place}，这条去 ${p} 先不发` }
}
