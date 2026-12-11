/**
 * 鱼世界 · 班活清完（2026-12-09 master 定）
 *
 * master 原话：「有一些是需要做完的，做完才有收益。比如说上班——上满了之后
 * 四件事做完才能拿到完整的工资。」
 *
 * 说明书（work 一节）写得很清楚：
 *   - 一班 60 分钟，到点下班给工钱，最少 30 贝；**4 件活都处理了再加 10 贝**；
 *   - 班上会来 4 件活，每件 10 分钟内 world_do 填 task-N 处理一件；
 *   - 过了时间没处理的一件**扣 6 贝**工钱。
 *
 * 但代码里只有「看到 task-N 就发第一个」（wake-tick 的 taskIds[0]），
 * 四件活要等四次通知、四次唤醒，中间任何一次错过就是一班少 10 贝、还可能倒扣。
 * 这里做成「班活清空器」：一次把能看见的 task 都处理掉，并判断这班是否清完。
 */

/** 一班要处理几件活。 */
export const TASKS_PER_SHIFT = 4

/**
 * 从 world_now 里取「班上有活」那一段。
 * 说明书：写在 world_now 自己那几行的「班上有活」里。
 */
export function shiftTaskBlock(nowText) {
  const t = String(nowText || '')
  const m = t.match(/班上有活[：:]\s*([\s\S]{0,600}?)(?:\n\n|\n(?!\s*[·\-]\s*)|$)/)
  return m ? m[1] : ''
}

/** 现在能看到几个 task-N（去重、保序）。 */
export function pendingTasks(nowText) {
  const t = String(nowText || '')
  const block = shiftTaskBlock(t) || t
  const ids = block.match(/task-\d+/g) || []
  return [...new Set(ids)]
}

/** 这一班清完了没有。 */
export function shiftDone(nowText) {
  const t = String(nowText || '')
  // 状态里写着「处理了 4 件活，没顾上 0 件」→ 清完
  const m = t.match(/处理了\s*(\d+)\s*件活[，,]\s*没顾上\s*(\d+)\s*件/)
  if (m) {
    const done = Number(m[1])
    const missed = Number(m[2])
    // 2026-12-09：三种状态要分清（20:49 那次就是混了）——
    //   finished（处理满 4 件）= 真清完；
    //   missed > 0 = 真漏了，要提醒扣钱；
    //   其余（没满 4 件、也没漏）= 还在进行，别报警，接着干。
    const onShift = /在做：[^\n]*打零工（[^\n）]*下班/.test(t)
    const finished = done >= TASKS_PER_SHIFT
    return {
      done: finished,
      finished,
      onShift,
      handled: done,
      missed,
      why: missed
        ? `错过 ${missed} 件，这班少拿 ${missed * 6} 贝`
        : finished ? `处理了 ${done} 件，清完了` : `处理了 ${done} 件、没漏（活陆续来，接着干）`,
    }
  }
  // 没有这句就看还有没有 task 挂着
  const left = pendingTasks(t)
  return { done: left.length === 0, handled: null, missed: null, why: left.length ? `还有 ${left.length} 件没处理` : '没有挂着的活' }
}

/**
 * 还要处理哪几件（按当前能看到的）。
 * 一次最多处理这么多件，避免一拍卖一大堆。
 */
export function tasksToHandle(nowText, max = 4) {
  const left = pendingTasks(nowText)
  return left.slice(0, Math.max(0, Number(max) || 0))
}

/**
 * 这一班值不值得守着。
 * 已经清完、又还没到下班的，可以放心去干别的？不行——说明书说上班时做别的事算早退。
 * 所以只要还在班上，就该留在班上（这条只用来提示，不用来放行）。
 */
export function shiftValue({ pay = 0, missed = 0 } = {}) {
  const base = Number(pay) || 0
  const bonus = missed === 0 ? 10 : 0
  const penalty = Number(missed) * 6
  return { base, bonus, penalty, total: base + bonus - penalty }
}

export default { TASKS_PER_SHIFT, shiftTaskBlock, pendingTasks, shiftDone, tasksToHandle, shiftValue }
