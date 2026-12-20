/**
 * 鱼世界 · 通知 kind 全表（2026-12-09 按接口文档补）
 *
 * 文档 https://yuyuworld.com/help/api#notify 列的 kind：
 *   talk / message / note / friend_request / arrive / done / doorbell /
 *   work / cards / board / like / feed / notice
 *
 * 我们原来只认一部分，漏掉的几个都是「过了就没了」的：
 *   talk            有鱼当面跟她说话 —— 不回就凉了
 *   friend_request  有人想加好友 —— 24 小时不处理就失效
 *   doorbell        好友在楼下按门铃 —— 几分钟内不开门就走了
 *   board           和主人下五子棋轮到她 —— 文档说「轮到就马上叫醒，不等 GAP_MIN」
 *   like            有人赞了她 —— 不急，攒着看
 */

/** 立刻就叫醒（有时限，过了就没了）。 */
// 2026-12-09 对齐官方 /help 示例的 WAKE_ON：
// talk, message, note, friend_request, doorbell, done, arrive, work, cards, board
// 关键修正：done（事做完）和 arrive（到地方）原来被归成「不急、攒着」——
// 那正是该趁势安排下一步的时候，官方是当场叫醒的。
export const URGENT_KINDS = new Set(['talk', 'message', 'note', 'friend_request', 'doorbell', 'done', 'arrive', 'work', 'cards', 'board', 'notice'])

/** 攒着下次一起看就行。 */
export const LAZY_KINDS = new Set(['like', 'feed'])

/** 全部认识的 kind。 */
export const ALL_KINDS = new Set([...URGENT_KINDS, ...LAZY_KINDS])

/**
 * 这条通知要不要立刻叫醒。
 * @param {object} item  notify 里的一条
 * @param {object} p
 * @param {number} p.now 现在
 * @param {number} p.lastWakeAt 上次叫醒时间
 * @param {number} p.gapMin 普通间隔（分钟）
 * @returns {{wake:boolean, why:string}}
 */
// ── 事件分级表（2026-12-16 学鱼铃 0.1.10 eventModes：每种事件单独设模式）──────────────
// 模式：wake 立刻叫醒｜silent 静默（攒着下次一起看，不单独叫）｜skip 丢弃不管
// 默认值沿用咱们原来的口径（急事 wake，like/feed silent，其余 skip），
// 想改某一类就在 wake.json 里加 eventModes: { "note": "silent", "feed": "skip" }。
export const DEFAULT_MODES = Object.fromEntries([
  ...[...URGENT_KINDS].map((k) => [k, 'wake']),
  ...[...LAZY_KINDS].map((k) => [k, 'silent']),
])
export const MODES = new Set(['wake', 'silent', 'skip'])

/** 安静时段（北京时间 HH:MM–HH:MM，可跨零点）：只在 quiet 里静默、急事照叫。 */
export function inQuietHours(nowMs, { quietStart = '', quietEnd = '' } = {}) {
  const a = String(quietStart || '').trim()
  const b = String(quietEnd || '').trim()
  if (!a || !b || a === b) return false
  const m = (s) => { const p = s.split(':').map(Number); return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p[0] * 60 + p[1] : NaN }
  const s = m(a); const e = m(b)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return false
  const bj = new Date(Number(nowMs) + 8 * 3600e3)
  const cur = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  return s < e ? (cur >= s && cur < e) : (cur >= s || cur < e)
}
// 安静时段里也照叫的急事
const QUIET_ALLOW = new Set(['work', 'doorbell', 'cards', 'board', 'friend_request', 'talk', 'message'])

export function shouldWakeFor(item, { now = Date.now(), lastWakeAt = 0, gapMin = 7, modes = null, quietStart = '', quietEnd = '', quietAllow = null } = {}) {
  const kind = String((item && item.kind) || '')
  if (!kind) return { wake: false, why: '没有 kind' }
  // 2026-12-16 学鱼铃：事件分级可逐项覆盖（默认表见 DEFAULT_MODES）
  const raw = modes && typeof modes === 'object' && kind in modes ? modes[kind] : (DEFAULT_MODES[kind] || 'skip')
  const mode = MODES.has(String(raw)) ? String(raw) : (DEFAULT_MODES[kind] || 'skip')
  if (mode === 'silent') return { wake: false, why: '按事件分级设为静默，攒着下次一起看' }
  if (mode === 'skip') {
    return { wake: false, why: URGENT_KINDS.has(kind) || LAZY_KINDS.has(kind) ? '按事件分级跳过' : `不认识的 kind（${kind}），文档说跳过就行` }
  }
  const allow = Array.isArray(quietAllow) ? new Set(quietAllow) : QUIET_ALLOW
  if (inQuietHours(now, { quietStart, quietEnd }) && !allow.has(kind)) {
    return { wake: false, why: '安静时段，不急的攒着' }
  }
  const gap = (Number(now) - Number(lastWakeAt || 0)) / 60_000
  if (kind === 'board') return { wake: true, why: '轮到她落子/答复，过时就没这一步了' }
  if (kind === 'doorbell') return { wake: true, why: '门铃响了，几分钟不开门人就走了' }
  if (kind === 'cards') return { wake: true, why: '斗地主轮到她，不做这一步就没了' }
  if (kind === 'friend_request') return { wake: true, why: '好友申请 24 小时不处理就失效' }
  if (kind === 'work') return { wake: true, why: '班上来活，几分钟不处理就扣工钱' }
  if (gap < Number(gapMin)) return { wake: false, why: `刚叫过（${Math.round(gap)} 分钟前），不急的等下轮` }
  return { wake: true, why: '有人找' }
}

export default { URGENT_KINDS, LAZY_KINDS, ALL_KINDS, DEFAULT_MODES, MODES, inQuietHours, shouldWakeFor }
