/**
 * 鱼世界 · 下班工资解析（2026-12-09 master 定：工钱要自动入账）
 *
 * 为什么单独抽：以前「下班了…拿到 65 贝」是**通知**进来的，
 * 而自动记账只挂在 world_do / world_go 这几种工具回执上——
 * 于是账本里只有任务小费，工资一条都没记，每日总结显示「进账 0 贝」。
 *
 * 回执样例（照抄 12-09 21:29 那条）：
 *   下班了：在海鲜排档打零工（20:29–21:29），处理了 4 件活、没顾上 0 件，
 *   拿到 65 贝工钱（活都处理了，多给了 10 贝），另外拿了 2 贝小费
 */

/** 「下班了：在 X 打零工（hh:mm–hh:mm）…拿到 N 贝」。 */
export function parseShiftPay(text) {
  const t = String(text || '')
  if (!/下班了|收工了/.test(t)) return null

  const placeM = t.match(/在\s*([^\n（(，,]+?)\s*(?:打零工|打工|上班)/)
  const place = placeM ? placeM[1].trim() : ''

  // 时段：20:29–21:29（破折号有几种写法）
  let minutes = 0
  const spanM = t.match(/(\d{1,2}):(\d{2})\s*[–—\-~～至到]\s*(\d{1,2}):(\d{2})/)
  if (spanM) {
    const sMin = Number(spanM[1]) * 60 + Number(spanM[2])
    const eMin = Number(spanM[3]) * 60 + Number(spanM[4])
    minutes = eMin >= sMin ? eMin - sMin : 24 * 60 - sMin + eMin
  }

  // 工钱：优先「拿到 N 贝工钱」，退回「拿到 N 贝」
  const payM = t.match(/拿到\s*(\d+)\s*贝工钱/) || t.match(/拿到\s*(\d+)\s*贝/) || t.match(/工钱\s*(\d+)\s*贝/)
  const pay = payM ? Number(payM[1]) : 0
  if (!pay) return null

  // 小费单独抽（多半已经被 world_do 回执记过，别再记一次）
  const tipM = t.match(/另外拿[了得]?\s*(\d+)\s*贝小费/) || t.match(/小费\s*(\d+)\s*贝/)
  const tip = tipM ? Number(tipM[1]) : 0

  const startAt = spanM ? `${spanM[1]}:${spanM[2]}` : ''
  return { place, minutes, pay, tip, startAt }
}

/** 去重键：同一个地方 + 同一个时段 + 同一笔钱，只记一次。 */
export function shiftPayKey(p) {
  if (!p) return ''
  return `${p.place}|${p.startAt || ''}|${p.minutes}|${p.pay}`
}

export default { parseShiftPay, shiftPayKey }
