/**
 * 鱼世界 · 不知道干什么的时候，先想「来这是干什么的、要去干什么」（2026-12-10 master 定）
 *
 * 今天的毛病：站在修车铺看顾师傅修车看半天、在长椅上坐着不动，
 * 每次都要 master 催一句「你是来干啥的」才醒。
 *
 * 做法：决策层给不出下一件事（列表空、或者闲太久）时，不空转，
 * 用这个模块把「目的 → 现在该做的那一步」拼成一句，推给模型。
 *
 * 它只做推理，不发命令；发不发还是决策层定。
 */

/** 一天的目标（照 Y68）。 */
export const DAY_TARGET = { delivery: 6, work: 4, fish: 20 }

/**
 * @param {object} p
 * @param {string} p.nowText       world_now 原文
 * @param {object} p.done          {delivery, work, fish} 今天已经做到多少（没有就传 0）
 * @param {number} [p.hour]        北京时间小时
 * @returns {{purpose:string, next:string, why:string}|null}
 */
export function purposeOf({ nowText = '', done = {}, hour = 0 } = {}) {
  const t = String(nowText || '')
  const before = String(t.match(/上次看过之后：([\s\S]*)/)?.[1] || '')
  const here = (t.match(/你在：([^\n·]+)/) || [])[1]?.trim() || ''
  const doing = (t.match(/在做：([^\n（(]*)/) || [])[1]?.trim() || ''
  const justArrived = /到达：/.test(before) && here
  const dDelivery = Number(done.delivery || 0)
  const dWork = Number(done.work || 0)
  const dFish = Number(done.fish || 0)

  const leftDelivery = Math.max(0, DAY_TARGET.delivery - dDelivery)
  const leftWork = Math.max(0, DAY_TARGET.work - dWork)
  const leftFish = Math.max(0, DAY_TARGET.fish - dFish)

  // 有明确在做的、且不是发呆/看热闹 → 不用提醒
  if (doing && !/看.*(修车|热闹|人)/.test(doing) && !/坐一会|发呆/.test(doing)) return null

  // 按时间推下一步（和 Y71/Y65 一致，但不写死具体店）
  let next = ''
  let why = ''
  if (hour >= 6 && hour < 10.5 && leftDelivery > 0) {
    next = `去贴单的店看单（今天还差 ${leftDelivery} 单）`
    why = '早饭窗口的贴单时段快过了'
  } else if (hour >= 10.5 && hour < 13.5 && leftDelivery > 0) {
    next = `看午饭窗口的单（还差 ${leftDelivery} 单）`
    why = '午饭是第二个贴单高峰'
  } else if (hour >= 13.5 && hour < 17 && leftFish > 0) {
    next = `去水边钓鱼（还差 ${leftFish} 竿）`
    why = '下午主线是钓鱼，天黑前钓完'
  } else if (hour >= 17 && hour < 20 && leftDelivery > 0) {
    next = `看晚饭窗口的单（还差 ${leftDelivery} 单）`
    why = '晚饭是最后一个贴单窗口'
  } else if (leftWork > 0) {
    next = `找带充电的店上零工（还差 ${leftWork} 班）`
    why = '外卖窗口过了，零工补今天的活'
  } else if (leftDelivery > 0) {
    next = `还有 ${leftDelivery} 单外卖没跑完，顺延到下一个窗口`
    why = '一天的目标是 6 单'
  } else {
    next = '今天的活差不多齐了——卖东西、吃饭、回家歇着'
    why = '目标达成，剩下的时间自由安排'
  }

  const arrivedWhy = justArrived ? `你刚到${here}，` : ''
  return {
    purpose: `今天还差 ${leftDelivery} 单外卖、${leftWork} 班零工、${leftFish} 竿鱼`,
    next,
    why: `${arrivedWhy}${why}`,
  }
}

export default { purposeOf, DAY_TARGET }
