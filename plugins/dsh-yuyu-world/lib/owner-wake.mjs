// 2026-12-19 master 定：「锁定接收鱼世界的那个会话，不在线就叫醒她，不换别的会话」
// 做法：优先用宿主 sessionController 按会话 id resume + prompt 把 owner 会话叫起来；
// 叫不起来（没控制器 / resume-prompt 抛错）才退回「挑一个活着的会话投递」（由调用方做）。
let getController = () => null

export function setOwnerWakeController(fn) {
  getController = typeof fn === 'function' ? fn : () => null
}

/** 把 owner 会话叫醒并投一条文本。成功 {ok:true}；失败 {ok:false, reason}，调用方再决定回落。 */
export async function wakeOwnerSession(sessionId, text) {
  const id = String(sessionId || '').trim()
  if (!id) return { ok: false, reason: 'no-owner-id' }
  let ctl = null
  try { ctl = getController() } catch { ctl = null }
  if (!ctl || typeof ctl.prompt !== 'function') return { ok: false, reason: 'no-controller' }
  try {
    if (typeof ctl.resume === 'function') {
      try { await ctl.resume({ sessionId: id }) } catch { /* 已经活着时 resume 可能抛，接着试 prompt */ }
    }
    const ac = new AbortController()
    await ctl.prompt({ sessionId: id, mode: 'queue', content: [{ type: 'text', text: String(text || '') }] }, ac.signal)
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
}
