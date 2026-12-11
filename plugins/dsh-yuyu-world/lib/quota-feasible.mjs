/**
 * 鱼世界 · 「今天还跑得完吗」（2026-12-09 master 定）
 *
 * master 原话：**如果剩下的时间跑不满了，那就不要强求。**
 *
 * 为什么单独做：以前到处写着「额度没清就是不许收工」——
 *   decide.mjs  「今天外卖还剩 N 单没用完…累了也别提前回家」
 *   wake-tick    「额度还剩…别窝在家里——就近找活干」
 * 于是 20:00 只剩 2 小时、外卖还差 5 单时，照样把人往店门口推，最后落个白跑 + 挨累。
 * 现在先把「剩下这几样，按最快速度到底还够不够做」算清楚，不够就不催、也不当欠账。
 *
 * 口径（都按最乐观算，算出来不够才算真的不够）：
 *   外卖：一单大约 25 分钟（看单 5 + 送到 20，说明书里单子限时多为 40–55 分钟）
 *   零工：一班 60 分钟，且必须在店的营业时段内开完（到点前至少留 55 分钟）
 *   菜园：打理一次约 15 分钟
 * 例：现在 20:30、贴单到 23:30 = 180 分钟 → 外卖最多还能 7 单，够了就别催；
 *     现在 22:30、还差 3 单 → 只剩 60 分钟，最多 2 单 → 跑不满，就地收手。
 */

/** 一件事要占多少分钟（乐观值）。 */
export const MINUTES_PER = {
  order: 25, // 一单外卖：看单 5 + 送到 20
  work: 60, // 一班零工
  garden: 15, // 菜园打理一次
}

/** 外卖/零工当天到几点还允许开新活（和 delivery-window / 世界的 22:00 回家线一致）。 */
export const HARD_STOP_MIN = 22 * 60

/** 把分钟数换成「还剩几分钟」。nowMin 是北京时间当天分钟数。 */
function leftMinutes(nowMin, deadlineMin) {
  const n = Number(nowMin)
  const d = Number(deadlineMin)
  if (!Number.isFinite(n) || !Number.isFinite(d)) return 0
  return Math.max(0, d - n)
}

/**
 * 算今天还做不做得到。
 *
 * @param {object} p
 * @param {number} p.nowMin      现在（北京时间当天分钟数）
 * @param {number} p.orderLeft   外卖还剩几单
 * @param {number} p.workLeft    零工还剩几班
 * @param {boolean} [p.gardenLeft] 菜园今天还没打理
 * @param {number} [p.deadlineMin] 今天最晚还能干到几点（默认 22:00）
 * @returns {{order:number,work:number,garden:number,minutesLeft:number,feasible:object,doable:boolean,why:string}}
 */
export function remainingCapacity({
  nowMin,
  orderLeft = 0,
  workLeft = 0,
  gardenLeft = false,
  deadlineMin = HARD_STOP_MIN,
} = {}) {
  const mins = leftMinutes(nowMin, deadlineMin)
  const feasible = {
    order: Math.floor(mins / MINUTES_PER.order),
    work: Math.floor(mins / MINUTES_PER.work),
    garden: gardenLeft && mins >= MINUTES_PER.garden ? 1 : 0,
  }
  const canOrder = Math.min(Number(orderLeft) || 0, feasible.order)
  const canWork = Math.min(Number(workLeft) || 0, feasible.work)
  const canGarden = Math.min(gardenLeft ? 1 : 0, feasible.garden)
  const doable = canOrder > 0 || canWork > 0 || canGarden > 0
  const parts = []
  if (Number(orderLeft) > 0) parts.push(`外卖 ${orderLeft} 单（这会儿到收工最多跑 ${feasible.order} 单）`)
  if (Number(workLeft) > 0) parts.push(`零工 ${workLeft} 班（最多 ${feasible.work} 班）`)
  if (gardenLeft) parts.push(`菜园（要 ${MINUTES_PER.garden} 分钟）`)
  const why = !parts.length
    ? '今天该做的都做完了'
    : doable
      ? `还剩 ${mins} 分钟，能跑的：${[canOrder ? `外卖 ${canOrder} 单` : '', canWork ? `零工 ${canWork} 班` : '', canGarden ? '菜园' : ''].filter(Boolean).join('、')}`
      : `只剩 ${mins} 分钟，跑不满了（${parts.join('、')}）——不强求`
  return { order: canOrder, work: canWork, garden: canGarden, minutesLeft: mins, feasible, doable, why }
}

/** 还值不值得继续催（不够就 false，各处催促前都问这一句）。 */
export function worthPushing(opts = {}) {
  const r = remainingCapacity(opts)
  return r.doable
}

export default { MINUTES_PER, HARD_STOP_MIN, remainingCapacity, worthPushing }
