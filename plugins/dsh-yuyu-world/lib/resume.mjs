// 2026-12-19 master 定：别的会话/躯体重启把我打断、好久没动 → 醒来时先看断点，自动续上。
// 放在 wake-tick 每拍开头（醒的那一步）做：真没动 + 有未完成的活 → 写一条「续上」进 news，必要时由执行器补发 pending 动作。
export function resumeNotice({ wake, tickMs, idleMs = 5 * 60_000, gapMs = 10 * 60_000, hasPending = false } = {}) {
  const w = wake || {}
  const last = Number(w.lastActionAt || 0)
  if (!last) return null
  const idle = tickMs - last
  if (idle < idleMs) return null
  const lastResume = Number(w.resumeAt || 0)
  if (lastResume && tickMs - lastResume < gapMs) return null
  const mins = Math.round(idle / 60_000)
  const pending = w.pendingAction || null
  const what = pending && pending.tool ? `；断点：欠着 ${pending.tool} ${JSON.stringify(pending.args || {})}` : ''
  return {
    at: tickMs,
    idleMs: idle,
    text: `续上：游戏里 ${mins} 分钟没动作（可能被别的会话/重启打断）${hasPending ? '，还有没做完的活' : ''}${what}。先看一眼 world_now，把手里没完的接着做`,
  }
}
