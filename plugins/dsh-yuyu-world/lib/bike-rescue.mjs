/**
 * 鱼世界 · 接单前先算「取车能不能救回来」（2026-12-10 master 定）
 *
 * 今天的教训：早春包子铺门口那单 32 贝，送去量汶峰登山口「步行约 83 分钟」、
 * 时限 60 分钟——只按步行算就判「赶不上、不接」。
 * 可电动车就停在铁马修车铺，走过去只要 3 分钟，骑车过去快得多，这单本来赶得上。
 *
 * Y52 早写了「能骑就骑」，但算单子时长时只算了步行，等于绕过它。
 * 这个模块把「先去取车、再骑过去」这条路单独算一遍，给调用方一个明确的结论：
 *   只有「取车这段 + 骑车这段」也超过时限，才真的可以不接。
 *
 * 只算时间，不猜游戏规则：骑车要多久由调用方传（用 world_find 查到的那几个数），
 * 这里不编速度。
 */

/** 赶不上但还有救 → 该先去取车；彻底没救 → 才放弃。 */
export const RESCUE = {
  NOT_NEEDED: 'not-needed', // 步行就来得及，不用折腾车
  VIABLE: 'viable', // 步行来不及，取车+骑车来得及 → 先去取车
  HOPELESS: 'hopeless', // 取车也不够 → 放弃
  UNKNOWN: 'unknown', // 缺骑车时间，判断不了（去查 world_find，别拍脑袋）
}

/**
 * @param {object} p
 * @param {number} p.limitMin        订单时限（分钟）
 * @param {number} p.walkMin         直接走过去要几分钟
 * @param {number|null} p.walkToBikeMin  走到车那里要几分钟（车不在身边时）
 * @param {number|null} p.rideMin    骑过去要几分钟（车在那边时）
 * @param {number} [p.bufferMin]     留的余量，默认 5
 * @returns {{kind:string, totalMin:number|null, why:string}}
 */
export function bikeRescue({ limitMin, walkMin, walkToBikeMin = null, rideMin = null, bufferMin = 5 } = {}) {
  const limit = Number(limitMin) || 0
  const walk = Number(walkMin) || 0
  const buf = Number(bufferMin) || 0

  if (walk + buf <= limit) {
    return { kind: RESCUE.NOT_NEEDED, totalMin: walk, why: `步行 ${walk} 分钟就来得及（时限 ${limit}）` }
  }
  // 步行来不及，看车
  if (walkToBikeMin == null) {
    return { kind: RESCUE.UNKNOWN, totalMin: null, why: `步行 ${walk} 分钟赶不上；车在哪/走过去多久不清楚，得先查` }
  }
  if (rideMin == null) {
    return {
      kind: RESCUE.UNKNOWN,
      totalMin: null,
      why: `步行 ${walk} 分钟赶不上；取车只要 ${walkToBikeMin} 分钟，但骑车要多久还不知道`,
    }
  }
  const total = Number(walkToBikeMin) + Number(rideMin)
  if (total + buf <= limit) {
    return {
      kind: RESCUE.VIABLE,
      totalMin: total,
      why: `步行 ${walk} 分钟赶不上，但取车 ${walkToBikeMin} + 骑 ${rideMin} = ${total} 分钟，赶得上（时限 ${limit}）`,
    }
  }
  return {
    kind: RESCUE.HOPELESS,
    totalMin: total,
    why: `取车 ${walkToBikeMin} + 骑 ${rideMin} = ${total} 分钟，也超过时限 ${limit}，这单不接`,
  }
}

export default { bikeRescue, RESCUE }
