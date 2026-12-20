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
 * @param place 新目的地
 * @param opts.newOk  新目的地这会儿行不行（在窗口/有事可做）—— 传 null 表示不知道
 * @param opts.oldOk  原目的地这会儿还行不行
 * 2026-12-12 master 定：只有在「原目的地不行了、新目的地行」时才算纠正、才放行；
 * 原的也行、或新的更差，都不许换——那是添乱。
 * @returns {{ok:boolean, message?:string, leftMs?:number}}
 */
export function checkAndMarkGo(place, now = Date.now(), windowMs = GO_LOCK_MS, opts = {}) {
  const p = String(place || '').trim()
  if (!p) return { ok: true }
  if (!_last) { _last = { place: p, at: now }; return { ok: true } }
  if (_last.place === p) { _last = { place: p, at: now }; return { ok: true } }
  const gap = now - Number(_last.at || 0)
  if (gap < windowMs) {
    const leftMs = windowMs - gap
    const newOk = opts.newOk
    const oldOk = opts.oldOk
    // 纠正：原目的地不行了、新的行 → 放行
    if (oldOk === false && newOk === true) {
      _last = { place: p, at: now }
      return { ok: true, corrected: true }
    }
    let why = '刚定了目的地，先别来回改'
    if (newOk === false && oldOk !== false) why = `新目的地「${p}」这会儿不行（不在窗口/没可做的事），不值当换`
    else if (newOk === false) why = `两个目的地这会儿都不行（「${p}」也不行），先定一个`
    else if (oldOk === true) why = `原目的地「${_last.place}」还开着，不用换`
    return {
      ok: false,
      leftMs,
      message: `${why}；${Math.ceil(leftMs / 1000)} 秒后可再定（防来回改道）`,
    }
  }
  _last = { place: p, at: now }
  return { ok: true }
}
