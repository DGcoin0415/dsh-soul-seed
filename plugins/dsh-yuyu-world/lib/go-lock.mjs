/**
 * 鱼世界 · 出行目的锁（2026-12-11 master 定：单一出口，同拍只放行一条）
 *
 * 病根：取车链、外卖窗口、日程块、桥、兜底各自发 world_go，互不知道对方。
 * 12:57 一分钟内改了五次目的地（潮信→二食堂→潮信→二食堂→银杏里），电耗了人还在原地。
 *
 * 这里给「往外发」加最后一道锁：**不管哪个模块发，60 秒内只认一个目的地**。
 *  - 同目的地重复发：放行（由队列/世界去重）
 *  - 不同目的地且距上次 < WINDOW：拒，并说明「刚定了去哪、还剩几秒」
 *  - 超过 WINDOW：放行（人是真改主意了）
 */
export const GO_LOCK_MS = 60_000

let _last = null // { place, at }

export function resetGoLock() { _last = null }

export function lastGo() { return _last }

/**
 * @returns {{ok:boolean, message?:string, leftMs?:number}}
 */
export function checkAndMarkGo(place, now = Date.now(), windowMs = GO_LOCK_MS) {
  const p = String(place || '').trim()
  if (!p) return { ok: true }
  if (!_last) { _last = { place: p, at: now }; return { ok: true } }
  if (_last.place === p) { _last = { place: p, at: now }; return { ok: true } }
  const gap = now - Number(_last.at || 0)
  if (gap < windowMs) {
    const leftMs = windowMs - gap
    return {
      ok: false,
      leftMs,
      message: `刚定了去「${_last.place}」，${Math.ceil(leftMs / 1000)} 秒内不换目的地（防来回改道）；真要改，等这几秒过去再说`,
    }
  }
  _last = { place: p, at: now }
  return { ok: true }
}
