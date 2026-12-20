// 判「有没有动」（2026-12-12 master 定）
// 根因：world_now 的「在做」栏会滞后（人已经在路上，还写着上一个动作），
// 拿整段文本对比就会误判「没动」。这里只比位置行和「去…的路上」。

export function placeOf(text) {
  const m = String(text || '').match(/你在：([^\n]+)/)
  return m ? m[1].trim() : ''
}

export function onRoadOf(text) {
  return /你在：[^\n]*路上/.test(String(text || ''))
}

/** 位置变了、或从「在某处」变成「在路上」→ 算动了；只看这两样，不看「在做」。 */
export function hasMoved(prevText, curText) {
  const a = placeOf(prevText)
  const b = placeOf(curText)
  if (!a || !b) return false
  if (a !== b) return true
  return onRoadOf(curText) && !onRoadOf(prevText)
}

/** 「去做某事」的回执里，位置没变但动作在做：算「发出去但没走」，需要提醒别当成了。 */
export function sentButNotMoved(prevText, curText) {
  if (!prevText || !curText) return false
  return !hasMoved(prevText, curText)
}
