/**
 * 鱼世界 · 一轮里的工具次数记账（2026-12-10 master 定）
 *
 * 为什么要有它：一次工具调用 = 把整段上下文重发一遍。
 * 2026-12-10 那轮我发了 6 条命令，累计 1.48M token、8.7 元，就是乘出来的。
 *
 * 这个模块只做两件事：记次数、到线了给一句硬提示。
 * 不拦命令（拦了鱼世界会卡住），只提醒「合并成一条」。
 *
 * 计数按「最近 5 分钟」算：一轮里连着发几条会落在同一个窗口里。
 */

const WINDOW_MS = 5 * 60 * 1000
const SOFT_LINE = 2 // 到这个数就开始提示

const calls = []

function prune(now = Date.now()) {
  while (calls.length && now - calls[0] > WINDOW_MS) calls.shift()
}

/** 记一次调用，返回这 5 分钟里第几次。 */
export function noteCall(now = Date.now()) {
  prune(now)
  calls.push(now)
  return calls.length
}

/** 当前窗口里的调用次数。 */
export function callCount(now = Date.now()) {
  prune(now)
  return calls.length
}

/**
 * 到线了就返回一句提示，没到线返回空串。
 * 第 3 次起提示；第 6 次起口气更重（已经明显超标）。
 */
export function budgetHint(n = callCount()) {
  if (n <= SOFT_LINE) return ''
  const money = (n * 0.75).toFixed(1)
  if (n >= 6) {
    return `\n⚠ 本轮已经调用 ${n} 次工具，上下文被重发 ${n} 遍（约 ${money} 元起）。下一条必须把要查的全部合进一条命令，别再单发。`
  }
  return `\n（本轮第 ${n} 次工具调用。还能发，但提醒：每条都是一整份上下文，能合并就合并成一条命令。）`
}

/** 仅供自测/复位用。 */
export function resetCalls() {
  calls.length = 0
}

export default { noteCall, callCount, budgetHint, resetCalls }
