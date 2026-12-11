/**
 * 鱼世界 · 出行方式定夺（2026-12-08 定，接在命令层）
 *
 * 为什么单独抽成纯函数：
 * 前几轮反复出「策略算对了、命令没接上」的问题——travel-plan 给了建议，
 * world_go 却不带 by，或者 auto-job 硬编码 ebike。这里做成唯一入口，
 * 命令层只能从这里拿结论，selftest 也直接测它，不再靠人肉保证。
 *
 * 规则（master 定，按逻辑）：
 *  ①车在身边、电 ≥20%            → 骑车
 *  ②车不在身边、电 ≥20%、在家楼下、目的地不是家 → 先回家取车
 *  ③电不够                        → 走（原来是 ebike 的改成走）
 *  ④车在别处、拿不准取车耗时       → 走，不猜
 */

const BIKE_MIN_PCT = 20

/**
 * 车在不在身边（2026-12-08 master 定：全库统一，别各写各的窄判断）。
 * 认这几种：停在你身边/在这里/身边；或者「你在：X」和「电动车：停在 X」地名对得上
 * （红汤记、渔具店、公司……哪家都算，不止一家）。
 */
export function bikeIsHere(nowText = '') {
  const t = String(nowText || '')
  const line = ((t.match(/电动车：([^\n]*)/) || [])[1] || '').trim()
  if (/停在你身边|停在这里|就在旁边|在身边|正骑着/.test(line)) return true
  const here = ((t.match(/你在：([^\n（(]+)/) || [])[1] || '').trim()
  const at = ((line.match(/停在([^\n（(；;]+)/) || [])[1] || '').trim()
  if (here && at && (here.includes(at) || at.includes(here))) return true
  if (/你在：家(?![·\w])/.test(t) && /停在家楼下/.test(line)) return true
  return false
}

export function resolveTravelBy({ nowText = '', requestedBy = '', place = '', atHome = false } = {}) {
  const m = String(nowText).match(/电动车：([^\n]*)/)
  const line = m ? m[1] : ''
  const pct = Number((line.match(/(\d+)%/) || [])[1])
  const near = /停在你身边|停在这里|在身边/.test(line)
  const nearOrHere = bikeIsHere(nowText)
  const enough = Number.isFinite(pct) && pct >= BIKE_MIN_PCT
  const homeGoal = /^(home|jia|家|银杏里|downstairs)$/.test(String(place))
  const req = String(requestedBy || '')
  // 2026-12-09 修（12:30 想去青禾超市打工，硬被改成骑车，世界回「顾师傅还在修」）：
  // 车在充电、或正在修（车筐/刹车…），就算停在身边也不能骑——只能走/坐车。
  // 例外：车在家楼下、又不是回家，照样「先回家取车」（到家再拔电/等修好）。
  const atHomeBike = /停在家楼下|在家里|在楼下/.test(line)
  const busyBike = !(atHomeBike && !homeGoal) && /在充电|充电中|在修|修好|顾师傅在/.test(line)

  // 2026-12-09 master 定（没车/骑不了时怎么走）：
  //   走路 ≤30 分钟 → 走；
  //   走路 >30 分钟 → 看看公交，有就坐公交；
  //   整体超过 60 分钟 → 直接打车。
  // 依据 world_find 写着的三种走法（步行/公交/打车各多少分钟、公交几贝、打车几贝）。
  const pickNoBike = () => {
    const wm = Number((String(nowText).match(new RegExp(place ? `${place}[^\\n]*?步行\\s*(\\d+)\\s*分钟` : '步行\\s*(\\d+)\\s*分钟')) || [])[1] || 0)
    const bus = nowText && /公交\s*(\d+)\s*分钟\s*(\d+)\s*贝/.test(String(nowText))
    if (!wm) return null
    if (wm <= 30) return { by: 'walk', why: `走路 ${wm} 分钟，不远` }
    if (wm > 60) return { by: 'taxi', why: `走路要 ${wm} 分钟，超过一小时，打车去` }
    return bus ? { by: 'bus', why: `走路要 ${wm} 分钟，有公交，坐公交` } : { by: 'taxi', why: `走路要 ${wm} 分钟，没公交，打车去` }
  }
  if (!line) return { by: req, fetchFirst: false, reason: '没有车的信息，不改' }
  // 2026-12-10 修（到车行只发 go、没取车，回头 19:07 已关门）：车就在身边充电、电够、要走的远
  // （步行 >5 分钟）——拔电骑走，别自动判「只能走」把车丢在充电桩上。「在修」的不算，真骑不了。
  const chargingHere = nearOrHere && /在充电|充电中/.test(line) && !/在修|修好|顾师傅在/.test(line)
  const walkMin = Number((String(nowText).match(/步行\s*(\d+)\s*分钟/) || [])[1] || 0)
  if (busyBike && chargingHere && enough && !homeGoal && !/walk/.test(req) && walkMin > 5) {
    return { by: 'ebike', fetchFirst: false, reason: `车在身边充电、电 ${pct}%，步行要 ${walkMin} 分钟——拔电骑走` }
  }
  if (busyBike) return { by: req === 'ebike' ? 'walk' : (req || 'walk'), fetchFirst: false, reason: '车在充电/在修，骑不了' }
  // 2026-12-10 修（今早连着三次「车在身边」误判）：原来这里把 `atHome` 也算「车在身边」，
  // 可 atHome 只表示**人在家/在小区**，不等于车在家——今天车停在修车铺，人走到银杏里楼下，
  // atHome 一真就判「车在身边，by=ebike」，世界回「你的电动车停在铁马修车铺，不在这里」。
  // 现在「车在身边」只认 bikeIsHere/文案写明在身边；人在家但车不在，走下面的「先回家取车」分支。
  if ((nearOrHere || near) && enough) return { by: 'ebike', fetchFirst: false, reason: `车在身边电 ${pct}%` }
  if (!near && enough && /停在家楼下|在家里|在楼下/.test(line) && !homeGoal) {
    return { by: req === 'ebike' ? 'walk' : req, fetchFirst: true, reason: `车在家楼下电 ${pct}%，先取车` }
  }
  if (!enough) return { by: req === 'ebike' ? 'walk' : req, fetchFirst: false, reason: '电不够' }
  return { by: req === 'ebike' ? 'walk' : req, fetchFirst: false, reason: '车在别处，拿不准取车耗时' }
}
