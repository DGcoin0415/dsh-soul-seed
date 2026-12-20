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

// 2026-12-13 master 定：阈值收口到 shared/lib/thresholds.mjs，别每个文件各写一份
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
const BIKE_MIN_PCT = BAT.MIN_RIDE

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
  // 2026-12-19 修（master 抓「同目标改打车还是被拒」）：人在路上时「你在：去车行的路上」里也含「车行」，
  // 原来 here.includes(at) 判成「车在身边」→ 以为能拔电骑走，发 by=ebike 被世界拒「电动车停在车行，不在这里」。
  if (/^去|的路上|在去/.test(here)) return false
  if (here && at && (here.includes(at) || at.includes(here))) return true
  if (/你在：家(?![·\w])/.test(t) && /停在家楼下/.test(line)) return true
  return false
}

/** 车在充电时拔电骑走的电量线（master 2026-12-14 定：电 ≥ 六成就拔电骑走）。 */
export const CHARGE_UNPLUG_PCT = 60

/** 2026-12-20 master 定：不再用固定 60%/30%——按这趟算：单程骑车分钟 ≈ 步行分钟/4（最少 3），
 *  耗电 0.85%/分钟（今天实测 13 分钟 11%），往返×2，再加 20% 保底。 */
export function rideNeedPct(walkMinutes) {
  const wm = Number(walkMinutes) || 0
  const oneWay = Math.max(3, Math.round(wm / 4))
  return Math.round(oneWay * 2 * 0.85) + 20
}

/**
 * 车况统一口径（2026-12-15 master 定，travel-by 和 guard 共用，别再各写各的）：
 *   在充电 且 电 ≥60% → 能骑（拔电骑走）；<60% → 车留着充；在修 → 骑不了。
 * 来由：12-15 两处同错——人在家、车在家楼下 91% 在充电，guard 判「没车」、
 * travel-by 又没走到「拔电」分支，把一趟正常出门拖成走路去车行。
 */
export function chargeState(nowText = '') {
  const line = ((String(nowText || '').match(/电动车：([^\n]*)/) || [])[1] || '')
  const pm = line.match(/(\d+)\s*%/)
  const pct = pm ? Number(pm[1]) : null
  // 2026-12-18 修（master 抓）：15:42 车停在铁马修车铺充电 46%，world_now 里写的是
  // 「充电中/充电 46%」这类说法，原先只认「在充电|充电中」两种写法 → 没认出来，
  // 掉进下面「车在身边电够 → 默认骑车」，把正在充电的车拔电骑去了海边。
  // 现在只要电动车那一行带「充电」就算在充（排除「不充电/没充电/未充电」）。
  const charging = /充电/.test(line) && !/不充电|没充电|未充电/.test(line)
  const broken = /在修|修好|顾师傅在/.test(line)
  const atHomeBike = /停在家楼下|在家里|在楼下/.test(line)
  return {
    line,
    pct,
    charging,
    broken,
    atHomeBike,
    canRideCharging: charging && !broken && pct !== null && pct >= CHARGE_UNPLUG_PCT,
  }
}

export function resolveTravelBy({ nowText = '', requestedBy = '', place = '', atHome = false } = {}) {
  const cs = chargeState(nowText)
  const line = cs.line
  const pct = cs.pct === null ? NaN : cs.pct
  const near = /停在你身边|停在这里|在身边/.test(line)
  const nearOrHere = bikeIsHere(nowText)
  const enough = Number.isFinite(pct) && pct >= BIKE_MIN_PCT
  const homeGoal = /^(home|jia|家|银杏里|downstairs)$/.test(String(place))
  const req = String(requestedBy || '')
  // 2026-12-09 修（12:30 想去青禾超市打工，硬被改成骑车，世界回「顾师傅还在修」）：
  // 车在充电、或正在修（车筐/刹车…），就算停在身边也不能骑——只能走/坐车。
  // 例外：车在家楼下、又不是回家，照样「先回家取车」（到家再拔电/等修好）。
  const atHomeBike = cs.atHomeBike
  // 2026-12-15 修（master 抓「人在家、车在家楼下在充电，world_go 走路去打工，结果车被骑走了」）：
  // 原来 atHomeBike && !homeGoal 直接放行（当作「先回家取车」），可人**已经在家**，
  // 于是 fetchFirst 触发，插件把正在充电的车拔电骑走。现在人也在家时一律算 busyBike
  // （车在充电就骑不了、也别「先回家取车」），只能走/坐车，车留着充。
  // 2026-12-15 二次修（master 定）：不能再一刀切「在充电就骑不了」——电 ≥60% 就拔电骑走；
  // 电 <60% 才留着充。口径统一从 chargeState 来。
  const alreadyHome = /你在：家(?![·\w])|你在：银杏里|你在：家 ·/.test(String(nowText))
  const busyBike = !(atHomeBike && !homeGoal && !alreadyHome) && (cs.charging || cs.broken)

  // 2026-12-09 master 定（没车/骑不了时怎么走）：
  //   走路 ≤30 分钟 → 走；
  //   走路 >30 分钟 → 看看公交，有就坐公交；
  //   整体超过 60 分钟 → 直接打车。
  // 依据 world_find 写着的三种走法（步行/公交/打车各多少分钟、公交几贝、打车几贝）。
  const pickNoBike = () => {
    // 2026-12-19 修（master 抓「被拦不会想为什么」）：place 传的是英文 id（bike-shop），nowText 里是中文名（车行），
    // 原来只按 place 匹配 → wm=0 → pickNoBike 返回 null → 掉回 req=walk，46 分钟的路也放走。
    // 现在：按 place 匹配不到时退回全篇第一个「步行 N 分钟」（nowText 里通常只有目标那一条）。
    const m = String(nowText).match(new RegExp(place ? `${place}[^\\n]*?步行\\s*(\\d+)\\s*分钟` : '步行\\s*(\\d+)\\s*分钟'))
      || String(nowText).match(/步行\s*(\d+)\s*分钟/)
    const wm = Number((m || [])[1] || 0)
    const bus = nowText && /公交\s*(\d+)\s*分钟\s*(\d+)\s*贝/.test(String(nowText))
    if (!wm) return null
    // 2026-12-17 master 定：走路太久别硬走——步行 ≤15 才走，>15 坐公交/地铁，没有公交或太久就打车
    // 2026-12-19 master 定（抓「车在车行充电，人却步行 42 分钟去别处」）：车在充电时只能充电点附近走 ≤10 分钟；
    // 超过 10 分钟的目标不许走——有公交就坐车，没公交就打车。
    const walkMax = 8
    if (wm <= walkMax) return { by: 'walk', why: `走路 ${wm} 分钟，不远` }
    if (cs.charging) {
      return bus
        ? { by: 'bus', why: `车在充电，只走附近 10 分钟内；这个步行要 ${wm} 分钟，坐公交` }
        : { by: 'taxi', why: `车在充电，只走附近 10 分钟内；这个步行要 ${wm} 分钟又没公交，打车去` }
    }
    return bus ? { by: 'bus', why: `走路要 ${wm} 分钟，太长，坐公交` } : { by: 'taxi', why: `走路要 ${wm} 分钟，太长且没公交，打车去` }
  }
  if (!line) return { by: req, fetchFirst: false, reason: '没有车的信息，不改' }
  // 2026-12-10 修（到车行只发 go、没取车，回头 19:07 已关门）：车就在身边充电、电够、要走的远
  // （步行 >5 分钟）——拔电骑走，别自动判「只能走」把车丢在充电桩上。「在修」的不算，真骑不了。
  const chargingHere = nearOrHere && cs.charging && !cs.broken
  const walkMin = Number((String(nowText).match(/步行\s*(\d+)\s*分钟/) || [])[1] || 0)
  // 2026-12-13 修（今天连踩两次）：原来这里带 `!homeGoal`——「回家」被排除在外，
  // 于是「车在车行充电、人要骑回家」永远走不到这条，直接掉到下面判「骑不了」改成走路，
  // 车就丢在充电桩上过夜。回家恰恰最该把车带走（车必须骑回家插电）。
  // 2026-12-14 修（master 抓「车留充电、人走回去，结果车被一起骑走了」）：
  // 原来只判「步行 >5 分钟就拔电」，43% 正在充也照拔——把几个小时的充电白扔了，
  // 下午就没电跑单。现在加一条硬条件：**电量不到 60% 时，不为了省几分钟走路就拔电**，
  // 宁可让人走过去、车继续充；电够（≥60%）才允许「拔电骑走」。
  // 依据：那天 43% 在车行充、人步行 8 分钟去面馆等单，插件判「8>5」把车骑走，充电断在半路。
  // 2026-12-15 master 定：不设「步行几分钟」的门槛了——电 ≥60% 就直接拔电骑走
  // （原来要步行 >5 分钟才走到这条，人就在家、0-5 分钟的地方反而掉进了「走路」，
  // 又因为「在充电」被拦，等于电够的车白停着）。
  // 2026-12-20 master 定（统一口径）：能不能拔电按「这趟要的电」判——
  // 这趟要 ≥ rideNeedPct(步行分钟)：往返耗电 + 20% 保底（21% 这种不够就不拔，不是固定六成）。
  const needPctHere = rideNeedPct(walkMin)
  if (busyBike && chargingHere && Number.isFinite(pct) && pct >= needPctHere && !/walk/.test(req)) {
    return { by: 'ebike', fetchFirst: false, reason: `车在身边充电、电 ${pct}%（这趟要 ≥${needPctHere}%：往返耗电+20% 保底）——拔电骑走` }
  }
  // 回家除外：车必须骑回家插电过夜，43% 也得骑走（2026-12-13 定过这条，别被上面拦掉）
  // 2026-12-20 修（master 抓「充上了还不让走」）：原来这里多了 enough——不到 60% 的回家分支永远走不到，
  // 车被锁在充电桩上、关门后取不出来。回家本来就是回去充电，不要求电量够六成。
  if (busyBike && chargingHere && homeGoal) {
    return { by: 'ebike', fetchFirst: false, reason: `车在充电、但回家必须把车骑回去插电（电 ${pct}%）` }
  }
  // 2026-12-18 删（master 抓 15:42 车在铁马充电 46%，要去海边走路 79 分钟，被这条「走路超 30 分钟就拔电骑走」拐跑，
  // 把正在充电的车骑走断了充电）：12-15 已定「电<60% 在充电就留着充」，这里不能再让「路远」把它盖掉；
  // 路远就走下面 busyBike → pickNoBike（>15 分钟坐公交，没公交才打车）。
  if (busyBike) {
    // 2026-12-18 修：车留着充时，走/公交/打车按 12-17 的交通优先级来（步行≤15 才走、>15 坐公交、没公交才打车），
    // 不再一律写 walk——去海边走路 79 分钟太蠢了。
    const nb = pickNoBike()
    const whyBase = cs.broken
      ? '车在修，骑不了'
      : `车在充电只 ${Number.isFinite(pct) ? pct + '%' : '电不够'}，这趟要 ≥${rideNeedPct(walkMin)}%——车留着充`
    // 2026-12-15 master 定：明确要骑车（by=ebike）却被改成走路时，必须明写 downgraded，
    // 让上层报错重选，不许静默改成走路把人拖出去（昨天就这样走了 36 分钟去车行）。
    if (req === 'ebike') {
      return {
        by: nb?.by || 'walk',
        fetchFirst: false,
        downgraded: true,
        reason: `${whyBase}；${nb ? nb.why : '没查到路况，先走路'}`,
      }
    }
    // 2026-12-19 master 定：车在充电只走附近 ≤10 分钟，超过就坐公交/打车——就算 req 写了 walk 也按 nb 改判
    if (nb) return { by: nb.by, fetchFirst: false, reason: `${whyBase}；${nb.why}` }
    if (cs.charging) return { by: 'taxi', fetchFirst: false, reason: `${whyBase}；查不到步行分钟数，车在充电不硬走，打车` }
    return { by: req || 'walk', fetchFirst: false, reason: whyBase }
  }
  // 2026-12-10 修（今早连着三次「车在身边」误判）：原来这里把 `atHome` 也算「车在身边」，
  // 可 atHome 只表示**人在家/在小区**，不等于车在家——今天车停在修车铺，人走到银杏里楼下，
  // atHome 一真就判「车在身边，by=ebike」，世界回「你的电动车停在铁马修车铺，不在这里」。
  // 现在「车在身边」只认 bikeIsHere/文案写明在身边；人在家但车不在，走下面的「先回家取车」分支。
  if ((nearOrHere || near) && enough) return { by: 'ebike', fetchFirst: false, reason: `车在身边电 ${pct}%` }
  if (!near && enough && /停在家楼下|在家里|在楼下/.test(line) && !homeGoal) {
    return { by: req === 'ebike' ? 'walk' : req, fetchFirst: true, reason: `车在家楼下电 ${pct}%，先取车` }
  }
  // 2026-12-13 修（今天在海鲜排档连踩两次）：低电改判 walk 时原来悄无声息，
  // 上层只看到「已发出」，以为骑车走了，其实车留在原地。现在明写 downgraded。
  if (!enough) {
    // 2026-12-13 二次修（master 当场纠正）：电不够不是不能走——说明书《地图和出行》原文
    // 「电不够骑到要去的地方，只能推着走」。车在身边就别自己降级成 walk，照发 ebike 让世界推着走。
    if ((nearOrHere || near) && req === 'ebike') {
      return {
        by: 'ebike',
        fetchFirst: false,
        downgraded: false,
        pushing: true,
        reason: `电 ${Number.isFinite(pct) ? pct + '%' : '不够'} 低于 ${BIKE_MIN_PCT}%——按说明书推着走（比骑慢，但车跟着人）`,
      }
    }
    const _to = req === 'ebike' ? 'walk' : req
    return {
      by: _to,
      fetchFirst: false,
      downgraded: req === 'ebike',
      reason: `电 ${Number.isFinite(pct) ? pct + '%' : '不够'}，低于骑车线 ${BIKE_MIN_PCT}%——世界只给走路/公交，**车不会被骑走、留在原地**`,
    }
  }
  // 2026-12-19 放宽：车在别处又没让先取车时，别一律改走路——按路况挑省时间的走法（≤15 走，远了公交，没公交打车）
  if (req === 'ebike' || !req) {
    const nb = pickNoBike()
    if (nb) return { by: nb.by, fetchFirst: false, reason: `车在别处（电 ${pct}%），取车不划算；${nb.why}` }
  }
  return { by: req === 'ebike' ? 'walk' : req, fetchFirst: false, reason: '车在别处，拿不准取车耗时' }
}
