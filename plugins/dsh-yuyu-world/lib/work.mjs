/**
 * 鱼世界 · 工作模块（2026-12-03 master 定：插件按模块拆）
 * 打工/外卖/零工类的识别与计数判断。纯函数。
 */

/** 这段回执/通知属于哪类工作事件。 */
export function classifyWorkEvent(text) {
  const t = String(text || '')
  if (/班上来活了|task-\d+/.test(t)) return 'task'
  if (/上班了|上工了|开始上班/.test(t)) return 'shift-start'
  if (/下班了|收工了|班次结束/.test(t)) return 'shift-end'
  // 接单（2026-12-06 放宽）：回执写法不一定是「接到单」——「接下了 xx 的单」「你接了这单」都算，
  // 不然 deliveryCount 不动，额度永远显示还有 6 单（今天 wake.json 就是 deliveryCount=0、deliveryDone=2）。
  if (/接到单|接单成功|订单到手|来单了|接下[了着]?|接了.{0,6}单|接到.{0,4}单|单已接/.test(t)) return 'order'
  if (/送到|送达|交付|交给客人/.test(t)) return 'delivery-done'
  return null
}

/** 抓班上来活的选项编号（task-1/task-2…）和对应说明。 */
export function taskOptions(text) {
  const t = String(text || '')
  const ids = (t.match(/task-\d+/g) || []).map((s) => s.trim())
  return [...new Set(ids)]
}

/** 今天工作了几个班：从 ledger 里数 kind=work 的条数（传入行数组）。 */
export function shiftCount(ledgerRows) {
  if (!Array.isArray(ledgerRows)) return 0
  return ledgerRows.filter((r) => r && r.kind === 'work').length
}

/** 今天送了几单：从 ledger 里数 kind=delivery。 */
export function deliveryCount(ledgerRows) {
  if (!Array.isArray(ledgerRows)) return 0
  return ledgerRows.filter((r) => r && r.kind === 'delivery').length
}
