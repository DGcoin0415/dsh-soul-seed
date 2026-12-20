/**
 * 回执三次握手（2026-12-17 交接单第 2 条）
 *
 * 纯状态机（不碰盘、不联网、不读时钟，时间都由调用方传）：
 *   SYN（已发出，还没回执）
 *     → ACK（收到世界回执，只是「世界收到了」）
 *     → CONFIRMED（再拉 world_now 核到状态真的变了，才算完成）
 * 缺任何一步都不能标完成；ACK 后超时核不到（或只有 SYN 没回执）→ SUSPENDED 挂起。
 * 重试：beginRetry 回到 SYN，attempts+1。
 *
 * 接线在 lib/mcp-call.mjs：
 *   发送前 recordSyn（createHandshake 落进 wake.handshakes）
 *   收到成功回执 recordAck
 *   world_now 回执 reconcileAll → CONFIRMED / SUSPENDED
 * 只有 CONFIRMED 才更新 wake.lastActionAt（动作算「真的成了」）。
 */

export const HS_STATE = {
  SYN: 'SYN',
  ACK: 'ACK',
  CONFIRMED: 'CONFIRMED',
  SUSPENDED: 'SUSPENDED',
}

export const HAND_TOOLS = /^(world_go|world_do|world_update|world_feed|world_say)$/
export const HS_TIMEOUT_MS = 10 * 60_000
export const HS_MAX_RETRY = 2

let _seq = 0

export function isHandshakeTool(tool) {
  return HAND_TOOLS.test(String(tool || ''))
}

/** 回执看起来是「世界收下了」的正面回执（不是错误串/排队串/空串）。 */
export function receiptLooksOk(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return false
  if (/\[E_[A-Z_]+\]|^没发出|失败|排队中|未确认|被拒|出错|错误/.test(s)) return false
  return true
}

/** 建一条新握手（SYN）。 */
export function createHandshake({ tool, args, now = 0, beforeText = '', name = '' } = {}) {
  _seq += 1
  let cloned = {}
  try { cloned = JSON.parse(JSON.stringify(args || {})) } catch { cloned = { ...(args || {}) } }
  return {
    id: `hs-${Number(now) || 0}-${_seq}`,
    tool: String(tool || ''),
    args: cloned,
    name: String(name || ''),
    state: HS_STATE.SYN,
    synAt: Number(now) || 0,
    ackAt: 0,
    confirmAt: 0,
    confirmWhy: '',
    receipt: '',
    beforeText: String(beforeText || '').slice(0, 1500),
    attempts: 1,
    suspendAt: 0,
    suspendReason: '',
  }
}

/** SYN → ACK。只有 SYN 能进 ACK（重复回执不覆盖）。 */
export function recordAck(hs, receipt, now = 0) {
  if (!hs || hs.state !== HS_STATE.SYN) return { ok: false, reason: 'not-syn' }
  hs.state = HS_STATE.ACK
  hs.ackAt = Number(now) || 0
  hs.receipt = String(receipt == null ? '' : receipt).slice(0, 200)
  return { ok: true, hs }
}

/** 重试：ACK/SUSPENDED → SYN，重新等回执（次数记 attempts）。 */
export function beginRetry(hs, now = 0, maxRetry = HS_MAX_RETRY) {
  if (!hs) return { ok: false, reason: 'no-hs' }
  if (Number(hs.attempts || 0) > Number(maxRetry)) return { ok: false, reason: 'max-retry' }
  hs.state = HS_STATE.SYN
  hs.attempts = Number(hs.attempts || 0) + 1
  hs.synAt = Number(now) || 0
  hs.ackAt = 0
  hs.confirmAt = 0
  hs.confirmWhy = ''
  hs.receipt = ''
  return { ok: true, hs }
}

/** world_now 里能当证据的那些行（天气/时间这类会一直变的行不算）。 */
export function coreSnapshot(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean)
  return lines
    .filter((l) => /^(你在：|在做：|做过|手上的外卖|电动车：|钱包|背包|位置|现在)/.test(l))
    .join('\n')
}

function placeOfText(text) {
  const m = String(text || '').match(/你在：([^\n]+)/)
  return m ? m[1].trim() : ''
}

// 动作 id 开头 → world_now 里可能出现的字眼（只做辅助命中，不是唯一判据）
const DO_KEYWORDS = [
  [/^(eat|meal|seafood-meal|bbq)/i, /吃|餐|饭/],
  [/^cook/i, /做|煮|炒|烧|菜/],
  [/^wash/i, /洗/],
  [/^read/i, /读|看/],
  [/^sleep|^wake/i, /睡|醒/],
  [/^work/i, /上班|打工/],
  [/^cast/i, /钓/],
  [/^task/i, /处理了|班活/],
  [/^buy/i, /买|购/],
  [/^sell/i, /卖/],
  [/^(water|weed|bug|pick|sow|fert|cover|uncover|clear)/i, /浇|除|摘|收|种|施|盖|菜园/],
  [/^stretch|^exercise/i, /伸懒腰|运动|锻炼/],
]

/**
 * 用 world_now 的原文核这条握手的状态（纯函数）。
 * 返回 { confirmed, why }；confirmed=false 不代表失败，只是「还没核到」。
 */
export function verifyWorldNow(hs, nowText) {
  if (!hs) return { confirmed: false, why: 'no-hs' }
  const text = String(nowText || '')
  if (!text) return { confirmed: false, why: 'no-now-text' }
  const args = hs.args || {}
  const tool = String(hs.tool || '')

  if (tool === 'world_go') {
    const loc = placeOfText(text)
    if (!loc) return { confirmed: false, why: 'no-place-line' }
    if (/的路上/.test(loc)) return { confirmed: false, why: '还在路上' }
    const place = String(args.place || '')
    const name = String(hs.name || '')
    const homeish = /^(home|jia|家|银杏里)$/.test(place)
    const hitId = place && loc.includes(place)
    const hitName = name && loc.includes(name)
    const hitHome = homeish && /家|银杏里/.test(loc)
    if (hitId || hitName || hitHome) return { confirmed: true, why: `已到 ${name || place}` }
    return { confirmed: false, why: `还没到 ${name || place}（现在：${loc.slice(0, 30)}）` }
  }

  if (tool === 'world_do') {
    const id = String(args.id || '')
    if (id && text.includes(id)) return { confirmed: true, why: `状态里出现 ${id}` }
    for (const [re, kw] of DO_KEYWORDS) {
      if (re.test(id)) {
        const doing = (text.match(/在做：([^\n]+)/) || [])[1] || ''
        const done = (text.match(/做过[^\n]*/) || [''])[0]
        if (kw.test(doing) || kw.test(done)) return { confirmed: true, why: `状态里看到「${String(doing || done).slice(0, 24)}」` }
      }
    }
  }

  if (tool === 'world_update') {
    const v = String(args.outfit || args.text || args.status || args.id || '')
    if (v && text.includes(v)) return { confirmed: true, why: '状态里出现更新内容' }
  }
  if (tool === 'world_feed') {
    if (/喂|食/.test(text)) return { confirmed: true, why: '状态里有喂食痕迹' }
  }
  if (tool === 'world_say') {
    const v = String(args.text || '')
    if (v && text.includes(v.slice(0, Math.min(8, v.length)))) return { confirmed: true, why: '状态里出现说过的话' }
  }

  // 通用兜底：world_now 里「你在/在做/做过/钱/车/外卖」这些证据行跟发之前不一样 → 算核到变化
  const before = coreSnapshot(hs.beforeText)
  const after = coreSnapshot(text)
  if (before && after && before !== after) return { confirmed: true, why: 'world_now 证据行变了' }
  return { confirmed: false, why: 'world_now 看不出这一步生效' }
}

/**
 * 推进一条握手：只有 ACK 才允许进 CONFIRMED；核不到看是否超时（→SUSPENDED）。
 * 原地改 hs，返回 { changed, state, confirmed?, suspended?, why }。
 */
export function reconcileHandshake(hs, nowText, now = 0, timeoutMs = HS_TIMEOUT_MS) {
  if (!hs) return { changed: false, state: '', why: 'no-hs' }
  if (hs.state === HS_STATE.CONFIRMED || hs.state === HS_STATE.SUSPENDED) {
    return { changed: false, state: hs.state, confirmed: hs.state === HS_STATE.CONFIRMED, suspended: hs.state === HS_STATE.SUSPENDED, why: hs.confirmWhy || hs.suspendReason || '' }
  }
  const t = Number(now) || 0
  if (hs.state === HS_STATE.SYN) {
    // 缺 ACK：世界没回执，world_now 就算碰巧对上了也不能算完成
    if (t - Number(hs.synAt || 0) > timeoutMs) {
      hs.state = HS_STATE.SUSPENDED
      hs.suspendAt = t
      hs.suspendReason = '只有 SYN 没等到回执（ACK 缺失）'
      return { changed: true, state: hs.state, suspended: true, why: hs.suspendReason }
    }
    return { changed: false, state: hs.state, why: '缺 ACK：还没收到世界回执' }
  }
  if (hs.state !== HS_STATE.ACK) return { changed: false, state: hs.state, why: 'unknown-state' }
  const v = verifyWorldNow(hs, nowText)
  if (v.confirmed) {
    hs.state = HS_STATE.CONFIRMED
    hs.confirmAt = t
    hs.confirmWhy = v.why
    return { changed: true, state: hs.state, confirmed: true, why: v.why }
  }
  if (t - Number(hs.ackAt || 0) > timeoutMs) {
    hs.state = HS_STATE.SUSPENDED
    hs.suspendAt = t
    hs.suspendReason = `ACK 后 ${Math.round(timeoutMs / 60000)} 分钟没核到：${v.why}`
    return { changed: true, state: hs.state, suspended: true, why: hs.suspendReason }
  }
  return { changed: false, state: hs.state, why: v.why }
}

/**
 * 对整份握手列表跑一次 world_now 核对。
 * 返回 { handshakes, confirmed:[hs], suspended:[hs], changed }（handshakes 是新数组，未终结的保留）。
 */
export function reconcileAll(handshakes, nowText, now = 0, timeoutMs = HS_TIMEOUT_MS) {
  const list = Array.isArray(handshakes) ? handshakes : []
  const confirmed = []
  const suspended = []
  let changed = false
  for (const hs of list) {
    if (!hs) continue
    const r = reconcileHandshake(hs, nowText, now, timeoutMs)
    if (r.changed) changed = true
    if (r.confirmed) confirmed.push(hs)
    if (r.suspended) suspended.push(hs)
  }
  return { handshakes: list, confirmed, suspended, changed }
}
