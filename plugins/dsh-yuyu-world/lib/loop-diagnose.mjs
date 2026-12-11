// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 拦截后找根因（2026-12-09 master 定：拦截后记得去看什么问题，别又进循环）
 *
 * 出行防循环（trip-loop）拦住之后，光「不发」不够——它会换个窗口再来一次。
 * 这里在拦住的那一刻做诊断，找出是谁在把人往那几个地方拽，并当场掐掉病根：
 *   ① 循环地点这会儿没开门（营业时间台账 false）→ 给这几个点记冷却
 *   ② profile 里有鲜鱼、循环里有收鱼点 → 是「卖鱼」errand：收鱼点关着就先不卖
 *   ③ 还有找单循环/多站行程/被打断的原目的地指着这几个点 → 清掉它们
 * 诊断结论写进 wake.loopDiag + 日志，下一次同点再来时就不用再撞一遍。
 *
 * 纯函数（可单测），状态由调用方读写。
 */

/**
 * @param {object} p
 * @param {Array<string>} p.places 循环涉及的地点 id
 * @param {object} p.hours makePlaceHours 实例（可空）
 * @param {number} p.nowMin 北京时间当天分钟数
 * @param {string} p.profile world_profile 原文（可空）
 * @param {object} p.wake 当前唤醒状态（读 findLoop / tripQueue / resumeTarget）
 * @returns {{kind:string, note:string, coolSpots:string[], clearFields:string[]}}
 */
export function diagnoseLoop({ places = [], hours = null, nowMin = null, profile = '', wake = {} } = {}) {
  const list = (Array.isArray(places) ? places : []).map(String).filter(Boolean)
  const closed = []
  for (const id of list) {
    let open = null
    try { if (hours && typeof hours.isOpen === 'function') open = hours.isOpen(id, nowMin) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/loop-diagnose.mjs", e) }
    if (open === false) closed.push(id)
  }
  const clearFields = []
  try {
    const fl = wake && wake.findLoop
    if (fl && fl.stopName) clearFields.push('findLoop')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/loop-diagnose.mjs", e) }
  if (Array.isArray(wake && wake.tripQueue) && wake.tripQueue.length) clearFields.push('tripQueue')
  if (wake && wake.resumeTarget) clearFields.push('resumeTarget')
  if (wake && wake.interrupted) clearFields.push('interrupted')

  const hasFish = /(fish-[a-z0-9-]+)/.test(String(profile || ''))
  const sellPoint =
    list.some((id) => /seafood|tonglu|qiangsheng/.test(id))
    || /海鲜排档|铜炉记|鱼市/.test(String(profile || ''))

  if (closed.length) {
    return {
      kind: 'closed-shop',
      note: `循环里 ${closed.join('、')} 这会儿没开门——给它们记冷却，别再往关门店带`,
      coolSpots: closed,
      clearFields,
    }
  }
  if (hasFish) {
    return {
      kind: 'sell-errand',
      note: 'profile 里有鲜鱼，十有八九是「卖鱼」这条把人拽来拽去——先不卖（等收鱼点开着再说），把找单/行程里指着它的停掉',
      coolSpots: list.filter((id) => /seafood|tonglu|qiangsheng/.test(id)),
      clearFields,
    }
  }
  if (clearFields.length) {
    return {
      kind: 'stale-plan',
      note: `循环是旧的安排拽的（${clearFields.join('、')}），清掉它`,
      coolSpots: [],
      clearFields,
    }
  }
  return {
    kind: 'unknown',
    note: '没查出明确原因：先停 40 分钟，别重试同一趟；再看 world_now 的『在做/手上的外卖』有没有没处理完的',
    coolSpots: [],
    clearFields: [],
  }
}
