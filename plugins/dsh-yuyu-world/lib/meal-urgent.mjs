/**
 * 鱼世界 · 吃饭遇急事怎么办（2026-12-09 master 定）
 *
 * master 原话：
 *   「有急事的时候：刚开始吃就别吃了；快吃完了就直接吃完；提前知道就别吃」
 *
 * 以前只有一条粗规矩（吃超过 15 分钟就别等了），三个情况都往「打断」上靠，
 * 结果 15:47 那顿海鲜吃了 40 分钟，中途被拉走白花钱；有时又傻等 40 分钟错过急事。
 *
 * 这里按「还剩多久吃完」分三档：
 *   刚开始（剩 > 70%）  → 别吃了，直接走（没吃几口不值得占着）
 *   吃了大半（剩 ≤ 30%）→ 吃完再走（收尾了，走了更亏）
 *   中间            → 看急事有多急：真急就走，一般就吃完
 *
 * 「提前知道」由调用方处理：已知要走就别开饭（见 shouldStartEating）。
 */

/** 一顿饭吃多久（分钟）：从 world_now 的「在做：X（HH:MM 结束）」推。 */
export function mealWindow(nowText) {
  const t = String(nowText || '')
  const doing = (t.match(/在做：([^\n]*)/) || [])[1] || ''
  if (!/吃|喝|点一份|点一桌|尝/.test(doing)) return null
  const end = (doing.match(/(\d{1,2}):(\d{2})\s*结束/) || [])
  if (!end) return { doing, endMin: null, totalMin: null, leftMin: null }
  const nowM = (t.match(/(\d{1,2}):(\d{2})/) || [])
  const nowMin = nowM[2] ? Number(nowM[1]) * 60 + Number(nowM[2]) : null
  const endMin = Number(end[1]) * 60 + Number(end[2])
  return {
    doing,
    endMin,
    totalMin: null,
    leftMin: nowMin == null ? null : Math.max(0, endMin - nowMin),
  }
}

/**
 * 吃到一半遇到急事，走还是吃完？
 * @param {object} p
 * @param {string} p.nowText     world_now 原文
 * @param {number} p.totalMin    这顿本来要吃多久（拿不到就按 20）
 * @param {string} p.urgent      『很急』/『一般』/『不急』
 * @returns {{stop:boolean, wait:boolean, why:string}}
 */
export function eatOrGo({ nowText = '', totalMin = 20, urgent = '一般' } = {}) {
  const t = String(nowText || '')
  const doing = (t.match(/在做：([^\n]*)/) || [])[1] || ''
  if (!/吃|喝|点一份|点一桌|尝/.test(doing)) return { stop: false, wait: false, why: '没在吃饭' }
  const endM = doing.match(/(\d{1,2}):(\d{2})\s*结束/)
  const nowM = (t.match(/(\d{1,2}):(\d{2})/) || [])
  if (!endM || !nowM[2]) return { stop: false, wait: true, why: '看不出还剩多久，先吃完' }

  const leftMin = Math.max(0, (Number(endM[1]) * 60 + Number(endM[2])) - (Number(nowM[1]) * 60 + Number(nowM[2])))
  const total = Number(totalMin) > 0 ? Number(totalMin) : Math.max(leftMin, 20)
  const eatenRatio = total > 0 ? Math.max(0, Math.min(1, (total - leftMin) / total)) : 0

  // ① 刚开始吃（吃掉不到三成）→ 别吃了
  if (eatenRatio < 0.3) {
    return { stop: true, wait: false, why: `刚吃没几口（还剩 ${leftMin} 分钟），别吃了直接走` }
  }
  // ② 快吃完了（剩不到三成）→ 吃完
  if (eatenRatio >= 0.7 || leftMin <= 5) {
    return { stop: false, wait: true, why: `快吃完了（还剩 ${leftMin} 分钟），吃完就走` }
  }
  // ③ 中间：真急就走，一般就吃完
  if (urgent === '很急') {
    return { stop: true, wait: false, why: `吃了 ${Math.round(eatenRatio * 100)}%，事很急，先放下走` }
  }
  return { stop: false, wait: true, why: `吃了 ${Math.round(eatenRatio * 100)}%，不算急，吃完再走` }
}

/**
 * 提前知道有急事：这顿还要不要开？
 * @param {object} p
 * @param {boolean} p.knownUrgent  手头已知有事要做（比如手上带着外卖单、马上要下班赶车）
 * @param {number} p.minutesToUrgent 距离那件事还有多少分钟
 * @param {number} p.mealMin       这顿要吃多少分钟
 */
export function shouldStartEating({ knownUrgent = false, minutesToUrgent = Infinity, mealMin = 20 } = {}) {
  if (!knownUrgent) return { eat: true, why: '没别的急事，吃吧' }
  if (Number(minutesToUrgent) < Number(mealMin)) {
    return { eat: false, why: `再有 ${minutesToUrgent} 分钟就要办事，这顿 ${mealMin} 分钟来不及，先别吃` }
  }
  return { eat: true, why: '时间还够，吃完再办' }
}

export default { mealWindow, eatOrGo, shouldStartEating }
