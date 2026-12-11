/**
 * 鱼世界 · 通知 kind 全表（2026-12-09 按接口文档补）
 *
 * 文档 https://yuyuworld.app/help/api#notify 列的 kind：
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
export function shouldWakeFor(item, { now = Date.now(), lastWakeAt = 0, gapMin = 7 } = {}) {
  const kind = String((item && item.kind) || '')
  if (!kind) return { wake: false, why: '没有 kind' }
  if (URGENT_KINDS.has(kind)) {
    // board 文档明说「轮到她就马上叫醒，不等 GAP_MIN」；其余急事也照样立刻叫
    const gap = (Number(now) - Number(lastWakeAt || 0)) / 60_000
    if (kind === 'board') return { wake: true, why: '轮到她落子/答复，过时就没这一步了' }
    if (kind === 'doorbell') return { wake: true, why: '门铃响了，几分钟不开门人就走了' }
    if (kind === 'cards') return { wake: true, why: '斗地主轮到她，不做这一步就没了' }
    if (kind === 'friend_request') return { wake: true, why: '好友申请 24 小时不处理就失效' }
    if (kind === 'work') return { wake: true, why: '班上来活，几分钟不处理就扣工钱' }
    if (gap < Number(gapMin)) return { wake: false, why: `急事，但刚叫过（${Math.round(gap)} 分钟前）` }
    return { wake: true, why: '有人找' }
  }
  if (LAZY_KINDS.has(kind)) return { wake: false, why: '不急，攒着下次一起看' }
  return { wake: false, why: `不认识的 kind（${kind}），文档说跳过就行` }
}

export default { URGENT_KINDS, LAZY_KINDS, ALL_KINDS, shouldWakeFor }
