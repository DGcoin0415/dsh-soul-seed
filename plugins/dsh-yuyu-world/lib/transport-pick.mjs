/**
 * 鱼世界 · 没车时怎么走（2026-12-09 master 定）
 *
 * master 原话：「走路超过30分钟的 就考虑做公交 整体超过一个小时的 就打车去」
 *
 * 说明书 go 一节：world_find 会写「步行 N 分钟；公交 M 分钟 X 贝；打车 K 分钟 Y 贝」。
 * 所以这里只认 find 回执里的三种走法，按 master 的档位挑：
 *
 *   走路 ≤ 30 分钟            → 走
 *   走路 > 30 分钟、有公交     → 坐公交
 *   走路 > 30 分钟、没公交     → 打车（总不能走过去一小时）
 *   整体（最快那条）> 60 分钟  → 打车
 *
 * 「整体超过一个小时」按**最快的走法**算：公交要 70 分钟就走过去也不划算，直接打车。
 */

/** 走路上限（分钟）：2026-12-11 master 定「走路优先级不要排那么前」——只认 10 分钟内的短腿。 */
import { isShut } from './closed-shop.mjs'

export const WALK_MAX_MIN = 10
/** 总时长上限（分钟）：超过就打车。 */
export const TOTAL_MAX_MIN = 60

/**
 * 从 world_find 的回执里读三种走法。
 * @param {string} findText world_find 原文
 * @param {string} place 目的地名（不传就取第一行）
 * @returns {{walkMin:number|null, busMin:number|null, busCost:number|null, taxiMin:number|null, taxiCost:number|null, shut:boolean}}
 */
export function parseRoutes(findText, place = '') {
  const t = String(findText || '')
  const lines = t.split(/\r?\n/).filter((l) => l.trim())
  const line = (place && lines.find((l) => l.includes(place))) || lines[0] || ''
  const num = (re) => {
    const m = line.match(re)
    return m ? Number(m[1]) : null
  }
  return {
    walkMin: num(/步行\s*(\d+)\s*分钟/),
    busMin: num(/公交\s*(\d+)\s*分钟/),
    busCost: num(/公交\s*\d+\s*分钟\s*(\d+)\s*贝/),
    // 2026-12-11 master 定：交通优先级 电动车 > 公交/地铁 > 走路，地铁要单独认出来
    subwayMin: num(/地铁\s*(\d+)\s*分钟/),
    subwayCost: num(/地铁\s*\d+\s*分钟\s*(\d+)\s*贝/),
    taxiMin: num(/打车\s*(\d+)\s*分钟/),
    taxiCost: num(/打车\s*\d+\s*分钟\s*(\d+)\s*贝/),
    // 2026-12-16（改动单 1-3）：判据收进 lib/closed-shop.mjs 一份。
    shut: isShut(line),
  }
}

/**
 * 按 master 的档位挑走法。
 *
 * @param {object} routes parseRoutes 的结果（也可以直接传 walkMin/busMin/taxiMin…）
 * @returns {{by:'walk'|'bus'|'taxi'|'', why:string, minutes:number|null}}
 */
export function pickTransport(routes = {}) {
  const walkMin = Number(routes.walkMin) || null
  const busMin = Number(routes.busMin) || null
  const subwayMin = Number(routes.subwayMin) || null
  const taxiMin = Number(routes.taxiMin) || null
  const busCost = Number(routes.busCost) || 0
  const subwayCost = Number(routes.subwayCost) || 0
  const taxiCost = Number(routes.taxiCost) || 0

  // 2026-12-11 master 定：交通优先级 电动车 > 公交/地铁 > 走路。
  // 有车能骑就别走（电动车最快也最省）。
  if (routes.hasBike) {
    return { by: 'ebike', why: '电动车在身边、有电，直接骑', minutes: null }
  }

  if (walkMin == null && busMin == null && subwayMin == null && taxiMin == null) {
    return { by: '', why: '看不出有哪几种走法，不默认走路', minutes: null }
  }

  // 最快的那条有多快（判断「整体超过一小时」）
  const fastest = [walkMin, busMin, subwayMin, taxiMin].filter((x) => x != null)
  const quickest = fastest.length ? Math.min(...fastest) : null

  // ① 整体超过一小时 → 打车
  // 2026-12-09 两次都栽在同一个坑：拿 Math.min(walk, bus, taxi) 比 60——打车永远最快，
  // 这条永远不成立。master 说的「整体」是**不坐打车**的那趟：走路/坐公交怎么算都要
  // 一小时以上，那就别磨了，直接打车。
  const noTaxi = [walkMin, busMin, subwayMin].filter((x) => x != null)
  const quickestNoTaxi = noTaxi.length ? Math.min(...noTaxi) : null
  if (quickestNoTaxi != null && quickestNoTaxi > TOTAL_MAX_MIN && taxiMin != null) {
    return {
      by: 'taxi',
      why: `走路/坐公交最快也要 ${quickestNoTaxi} 分钟（超过一小时），打车 ${taxiMin} 分钟${taxiCost ? ` ${taxiCost} 贝` : ''}`,
      minutes: taxiMin,
    }
  }

  // ② 只有 10 分钟内的短腿才走路（2026-12-11 master 定：走路别排那么前）
  if (walkMin != null && walkMin <= WALK_MAX_MIN) {
    return { by: 'walk', why: `走路 ${walkMin} 分钟，就一小段`, minutes: walkMin }
  }

  // ③ 超过 10 分钟：先公交、再地铁
  const transit = [busMin != null ? { by: 'bus', min: busMin, cost: busCost } : null,
    subwayMin != null ? { by: 'subway', min: subwayMin, cost: subwayCost } : null].filter(Boolean)
  if (walkMin != null && walkMin > WALK_MAX_MIN && transit.length) {
    const bestT = transit.sort((a, b) => a.min - b.min)[0]
    return {
      by: bestT.by,
      why: `走路要 ${walkMin} 分钟，坐${bestT.by === 'bus' ? '公交' : '地铁'} ${bestT.min} 分钟${bestT.cost ? ` ${bestT.cost} 贝` : ''}`,
      minutes: bestT.min,
    }
  }

  // ④ 超过 10 分钟、没公交地铁 → 打车；没打车才走
  if (walkMin != null && walkMin > WALK_MAX_MIN) {
    if (taxiMin != null) {
      return { by: 'taxi', why: `走路要 ${walkMin} 分钟、没公交地铁，打车 ${taxiMin} 分钟`, minutes: taxiMin }
    }
    return { by: 'walk', why: `走路要 ${walkMin} 分钟，也没别的走法，只能走`, minutes: walkMin }
  }

  // ⑤ 连走路都没写（少见）：按最快的带车走法
  if (taxiMin != null && (quickest == null || quickest <= TOTAL_MAX_MIN)) {
    return { by: 'taxi', why: `没写步行的时长，打车 ${taxiMin} 分钟`, minutes: taxiMin }
  }
  if (subwayMin != null) return { by: 'subway', why: `没写步行的时长，坐地铁 ${subwayMin} 分钟`, minutes: subwayMin }
  if (busMin != null) return { by: 'bus', why: `没写步行的时长，坐公交 ${busMin} 分钟`, minutes: busMin }
  return { by: '', why: '看不出走法', minutes: null }
}

/** 便捷：直接给 find 原文 + 地名。 */
export function planTransport(findText, place = '') {
  return pickTransport(parseRoutes(findText, place))
}

export default { WALK_MAX_MIN, TOTAL_MAX_MIN, parseRoutes, pickTransport, planTransport }
