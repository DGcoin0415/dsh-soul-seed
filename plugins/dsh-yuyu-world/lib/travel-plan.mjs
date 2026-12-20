/**
 * 鱼世界 · 出行选法（2026-12-05 master 定）
 *
 * 依据：「怎么快怎么来」——不是一有车就去取，也不是一律省钱；车没电、时间不够、
 * 充电来不及、取车绕太远，这些都要算进去。纯函数，不碰 DSH 上下文。
 *
 * 候选：
 *   A 直接走（步行/公交/地铁/打车）—— 由 world_go 不带 by 问回来的 options。
 *   B 车在身边直接骑 —— 车 here、不在充电、电 >= 20%。
 *   C 先充电再骑 —— 车在身边、电不够、有充电速度（%/分钟）能算出要等多久。
 *   D 走去取车再骑 —— 车不在身边、但拿得到「走到停车点 + 从那里骑到目的地」的分钟数。
 *
 * 过滤：超截止时间（默认 23:00）的砍；钱包 < 100 不打车；没电不骑；
 *       算不出来的方案（比如没有充电速度、没有骑电车分钟）一律不做——不猜。
 * 排序：总分钟升序；差 <= 5 分钟选便宜的；再平手选骑车。
 *
 * 2026-12-05 补（master 定）：C/D 两种方案以前根本没进来，等于「永远不取车」；
 * 现在把入口留好，调用方把分钟数传进来就生效，传不进来还是照旧不比。
 */

const DEFAULT_DEADLINE_MIN = 23 * 60 // 23:00 睡觉是硬点
// 2026-12-13 master 定：阈值收口到 shared/lib/thresholds.mjs（原来和 travel-by.mjs 各定义一份）
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
const BIKE_MIN_PCT = BAT.MIN_RIDE

/** 「23:00」「23:00 结束」→ 当天第几分钟；解析不出返回 null。 */
export function parseDeadlineMin(text) {
  const t = String(text || '')
  const m = t.match(/(\d{1,2}):(\d{2})\s*(?:结束|收工|前送到|关门|打烊)/)
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!(hh >= 0 && hh < 24 && mm >= 0 && mm < 60)) return null
  return hh * 60 + mm
}

/** 从 world_now 原文取钱包贝数；取不到返回 null。 */
export function parseWallet(text) {
  const m = String(text || '').match(/钱包[：:]\s*(\d+)\s*贝/)
  return m ? Number(m[1]) : null
}

const hm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`

/**
 * @param {object} p
 * @param {Array<{by:string,minutes:number,cost:number}>} p.options 直接走法
 * @param {number} p.nowMin        现在（当天第几分钟）
 * @param {number} [p.deadlineMin] 截止（默认 23:00）
 * @param {number|null} [p.wallet]
 * @param {{here?:boolean,battery?:number|null,charging?:boolean}} [p.bike]
 * @param {{legMinutes?:number,rideMinutes?:number,battery?:number|null}} [p.fetch]
 *        走去取车那一路 + 从停车点骑到目的地；拿不到就别传
 * @param {number|null} [p.chargePerMinPct] 充电速度（每分钟涨几个点）；算不出来就别传
 * @returns {{by:string|null,minutes:number,cost:number,why:string,dropped:string[]}}
 */
export function pickBestTravel({
  options = [],
  nowMin = 0,
  deadlineMin = DEFAULT_DEADLINE_MIN,
  wallet = null,
  bike = {},
  bikeWhere = '',
  fetch = null,
  fetchLegMinutes = null,
  chargePerMinPct = null,
  tired = false,
  urgent = false,
} = {}) {
  const dropped = []
  // 2026-12-08 master 定（行程留缓冲）：判断「来不来得及」一律多留几分钟——
  // 卡着点上路，路上稍有耽搁就超时（昨晚炒饭那单拖成一个多小时就是这么来的）。
  // 外卖这种有硬时限的收紧到 5 分钟：留 10 分钟太保守，会白丢能赶上的单。
  const BUFFER_MIN = 5
  if (Number.isFinite(Number(deadlineMin))) deadlineMin = Number(deadlineMin) - BUFFER_MIN
  const list = (Array.isArray(options) ? options : []).filter(
    (o) => o && typeof o.by === 'string' && Number.isFinite(Number(o.minutes)),
  )
  // 2026-12-19 补（causes#40 travel-nolist-fetch，12-14 定）：选项列表为空时不许提前 return——
  // 车停在别处、走过去 ≤10 分钟，就「先取车再骑」（needFetch），别让下面那段取车判定被跳过。
  // 没车信息/车太远才回 by=null（不猜）。
  if (!list.length) {
    const leg = fetchLegMinutes == null ? NaN : Number(fetchLegMinutes)
    if (!(bike && bike.here === false) || !String(bikeWhere || '').trim() || !Number.isFinite(leg) || leg > 10) {
      return { by: null, minutes: 0, cost: 0, why: '没拿到走法', dropped }
    }
  }

  const bikeHere = bike.here === true
  const bikePct = Number.isFinite(bike.battery) ? Number(bike.battery) : null
  const rideOpt = list.find((o) => o.by === 'ebike')
  // 2026-12-07 master 定：不按固定 40% 卡，看「电够不够这一趟 + 回程」——极限状态也要留：
  // 跑完这趟剩下的电，得够骑回家、或者够骑到最近的充电点，到了充电点再按充电守则插上。
  // 估算 1% 约骑 2 分钟；拿不到回程时间就按同一趟程保守算（一来一回）。
  const rideMin = rideOpt ? Number(rideOpt.minutes) : 0
  const backMin = rideMin
  const needMin = rideMin + backMin
  const enoughForThisRun = bikePct != null && rideMin > 0 && bikePct >= 10 && needMin <= (bikePct - 10) * 2
  const chargingBlock = bike.charging && !enoughForThisRun
  const bikeUsable = bikeHere && !chargingBlock && (bikePct === null || bikePct >= BIKE_MIN_PCT)

  const alive = []
  const push = (c, why) => alive.push({ ...c, why })

  // B) 车在身边、电够 → 直接骑
  if (bikeUsable && rideOpt) {
    const ride = { by: 'ebike', minutes: Number(rideOpt.minutes), cost: Number(rideOpt.cost) || 0 }
    return { ...ride, why: '车在身边、电够，直接骑', dropped }
  }

  // C) 车在身边但电不够：算充电 + 骑，来得及才进候选
  if (bikeHere && !bikeUsable && rideOpt && Number.isFinite(chargePerMinPct) && chargePerMinPct > 0) {
    const cur = bikePct == null ? 0 : bikePct
    const wait = Math.ceil((BIKE_MIN_PCT * 2 - cur) / chargePerMinPct) // 充到四成再走，够跑来回
    const total = wait + Number(rideOpt.minutes)
    if (nowMin + total <= deadlineMin) push({ by: 'ebike', minutes: total, cost: 0 }, `先充 ${wait} 分钟电再骑（${hm(nowMin + total)} 到）`)
    else dropped.push(`先充再骑 ${total} 分：来不及`)
  } else if (bikeHere && !bikeUsable && !rideOpt) {
    dropped.push('车在但没拿到骑电车分钟')
  } else if (bikeHere && !bikeUsable && rideOpt) {
    dropped.push('车在但电不够，且没有充电速度可算，不猜')
  }

  // D) 车不在身边：走去取车再骑（拿得到分钟才算）
  if (!bikeHere && fetch && fetch.legMinutes != null && fetch.rideMinutes != null && Number.isFinite(Number(fetch.legMinutes)) && Number.isFinite(Number(fetch.rideMinutes))) {
    const bat = Number.isFinite(fetch.battery) ? Number(fetch.battery) : bikePct
    const total = Number(fetch.legMinutes) + Number(fetch.rideMinutes)
    if (bat != null && bat < BIKE_MIN_PCT) dropped.push(`取车再骑：车只剩 ${bat}% 电`)
    else if (nowMin + total > deadlineMin) dropped.push(`取车再骑 ${total} 分：来不及`)
    else push({ by: 'ebike', minutes: total, cost: 0 }, `先走 ${fetch.legMinutes} 分钟去取车，再骑 ${fetch.rideMinutes} 分钟（${hm(nowMin + total)} 到）`)
  } else if (!bikeHere) {
    dropped.push('车不在身边，且拿不到「去取车 + 骑过去」的分钟，不猜')
  }

  // 2026-12-06 master 定：走到车那儿不超过 10 分钟 → 优先回去取车（别打车、别硬走路）
  // 2026-12-07 修：fetchLegMinutes 为 null 时 Number(null)=0 会被当成「0 分钟」，误判成「先去取车」再补 ebike（10:13 去家就是这么失败的）——必须先判非空。
  if (!bikeHere && String(bikeWhere || '').trim() && fetchLegMinutes != null && Number.isFinite(Number(fetchLegMinutes)) && Number(fetchLegMinutes) <= 10) {
    return {
      by: 'ebike',
      needFetch: true,
      fetchPlace: bikeWhere,
      minutes: Number(fetchLegMinutes) + Number((fetch && fetch.rideMinutes) || 0),
      cost: 0,
      why: `车停在${bikeWhere}，走过去只要 ${fetchLegMinutes} 分钟（不超 10 分钟）：先取车再骑过去，不打车`,
      dropped,
    }
  }

  // A) 直接走
  // 2026-12-06 master 定：车停在别处、还骑得上，就先回去取车——别打车（打车只留给没车、或有死线且取车来不及）
  const bikeElsewhere = !bikeHere && String(bikeWhere || '').trim() !== ''
  const hasNonTaxi = list.some((o) => o.by !== 'taxi')
  for (const o of list) {
    const min = Number(o.minutes)
    const cost = Number(o.cost) || 0
    if (o.by === 'ebike' && !bikeUsable) continue // 上面的 B 已处理
    if (o.by === 'taxi' && bikeElsewhere && hasNonTaxi) {
      dropped.push(`车停在${bikeWhere}：先回去取车再骑，不打车`)
      continue
    }
    if (nowMin + min > deadlineMin) {
      dropped.push(`${o.by} ${min} 分：赶不上 ${hm(deadlineMin)} 前`)
      continue
    }
    if (o.by === 'taxi' && Number.isFinite(wallet) && wallet < 100) {
      dropped.push(`${o.by}：钱包不到 100 贝，不打车`)
      continue
    }
    push({ by: o.by, minutes: min, cost }, '')
  }

  if (!alive.length) {
    return { by: null, minutes: 0, cost: 0, why: '所有走法都来不及或不让走', dropped }
  }
  // 2026-12-06 master 定（交通优先级）：电动车 > 公交/地铁 > 走路 > 打车；
  // 很累、或者赶不及的时候，打车直接升到第二（排在电动车后面，公交走路都退一格）。
  // 2026-12-20 master 定：累了/赶时间也不能把「不远的路」一律换成打车——
  // 步行 ≤8 分钟就走路（排在电动车之后、打车之前）；>15 分钟才按原规则把打车升第二。
  const RANK = tired || urgent
    ? { ebike: 0, taxi: 1, bus: 2, subway: 2, walk: 3 }
    : { ebike: 0, bus: 1, subway: 1, walk: 2, taxi: 3 }
  const rank = (o) => ((tired || urgent) && o.by === 'walk' && o.minutes <= 8 ? 0.5 : (RANK[o.by] == null ? 2 : RANK[o.by]))
  alive.sort((a, b) => rank(a) - rank(b) || a.minutes - b.minutes || a.cost - b.cost)
  const best = alive[0]
  return { ...best, why: best.why || `按优先级选：${best.by}，${best.minutes} 分钟、${best.cost} 贝${tired ? '（累了，打车升第二）' : urgent ? '（赶时间，打车升第二）' : ''}`, dropped }
}
