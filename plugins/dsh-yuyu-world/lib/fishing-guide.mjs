/**
 * 鱼世界 · 钓鱼补甩对说明书（2026-12-09 master 定：照着说明书，不要生搬硬套）
 *
 * 说明书「钓鱼」原文：
 *   - 「world_do 填 cast- 加鱼饵 id 甩一竿，用掉一份鱼饵。**最多等 5 分钟**：
 *     鱼哪一分钟咬钩，那一分钟就收竿…等满了没咬钩，就空竿收回来。
 *     **等的时候去做别的事、离开，这一竿就没了**」
 *   - 每天最多 20 竿。
 *
 * 三件要说清的事：
 *   ① 鱼是自动上的，不用抢「收竿时机」——以前我以为是「咬了不收就跑了」，那是编的；
 *   ② 一竿还在等的时候别再甩（等的时候去做别的事，这一竿就没了 = 白丢一份饵）；
 *   ③ 一种饵用完就换另一种，别死磕同一个 id（以前补甩写死一份饵，用完只会报「需要买」）。
 */

/** 一竿最多等 5 分钟（说明书）。 */
export const CAST_WAIT_MIN = 5

/** 一天最多 20 竿。 */
export const CASTS_PER_DAY = 20

/**
 * 现在这一竿还在不在等。
 * @param {string} nowText world_now 原文
 * @returns {{waiting:boolean, leftMin:number|null, baitId:string}}
 */
export function castWaiting(nowText) {
  const t = String(nowText || '')
  // 「你的竿：已经甩下去 3 分钟」/「钓鱼（在防波堤上）」
  const m = t.match(/(?:你的竿|竿)[：:][^\n]{0,20}?(\d+)\s*分钟/)
  const fishing = /在做：\s*钓鱼/.test(t) || /在防波堤上|在礁石上/.test(t)
  if (!fishing) return { waiting: false, leftMin: null, baitId: '' }
  const used = m ? Number(m[1]) : null
  const leftMin = used == null ? null : Math.max(0, CAST_WAIT_MIN - used)
  return { waiting: true, leftMin, baitId: (t.match(/cast-bait-[a-z0-9-]+/) || [])[0] || '' }
}

/**
 * 手上还有哪些饵（从 world_now / profile 的「能用的」里读）。
 * @returns {Array<{id:string,left:number}>} 按剩余份数从多到少
 */
export function baitsOf(text) {
  const t = String(text || '')
  const out = []
  const re = /cast-(bait-[a-z0-9-]+)[^\n]{0,24}?剩\s*(\d+)\s*份/g
  let m
  while ((m = re.exec(t)) !== null) {
    const id = `cast-${m[1]}`
    const left = Number(m[2])
    if (!out.some((x) => x.id === id)) out.push({ id, left })
  }
  return out.sort((a, b) => b.left - a.left)
}

/**
 * 这一拍该不该补甩。
 * @param {object} p
 * @param {string} p.nowText    world_now 原文
 * @param {string} p.lastBait  上次用的饵 id（用完了要换）
 * @param {number} p.castsToday 今天已经甩了几竿
 * @param {number} p.hourCasts  这一小时补了几竿
 * @param {number} p.maxPerHour 一小时上限
 * @returns {{cast:boolean, baitId:string, why:string}}
 */
export function shouldRecast({ nowText = '', lastBait = '', castsToday = 0, hourCasts = 0, maxPerHour = 12 } = {}) {
  const w = castWaiting(String(nowText || ''))
  if (w.waiting) {
    // 说明书：等的时候去做别的事、离开，这一竿就没了 → 什么都别做，等它
    return { cast: false, baitId: '', why: `这一竿还在等（${w.leftMin == null ? '不到 5 分钟' : `还剩 ${w.leftMin} 分钟`}），别动` }
  }
  if (Number(castsToday) >= CASTS_PER_DAY) {
    return { cast: false, baitId: '', why: `今天 20 竿已经钓满` }
  }
  if (Number(hourCasts) >= Number(maxPerHour)) {
    return { cast: false, baitId: '', why: `这一小时已经补了 ${hourCasts} 竿，到上限` }
  }
  const baits = baitsOf(nowText)
  if (!baits.length) {
    // 2026-12-09 修：状态里没有饵料那一段（拿不到状态/格式不一样）不能当成「饵用完了」——
    // 那样会把补甩整个卡死。只有明确写着用光才拦，看不到就照老规矩用配置里那份。
    if (/饵[^\n]{0,8}(用完|用光|没了)|没有饵/.test(String(nowText || ''))) {
      return { cast: false, baitId: '', why: '饵都用完了，得先买' }
    }
    return { cast: true, baitId: lastBait || '', why: '看不到饵料清单，按上次那种甩' }
  }
  // 优先用上次那种，用完了就换份数最多的另一种
  const same = baits.find((b) => b.id === lastBait && b.left > 0)
  const pick = same || baits.find((b) => b.left > 0)
  if (!pick) return { cast: false, baitId: '', why: '饵都用完了，得先买' }
  return {
    cast: true,
    baitId: pick.id,
    why: same ? `还有 ${pick.left} 份，接着用这一种` : `换 ${pick.id}（${pick.left} 份）`,
  }
}

/** 这次收竿有没有渔获（用于记账）。 */
export function catchOf(receiptText) {
  const t = String(receiptText || '')
  if (/空竿|没咬钩/.test(t)) return { caught: false, fish: '' }
  const m = t.match(/([\u4e00-\u9fa5]{1,6})\s+(fish-[a-z0-9-]+)/)
  if (m && /钓|上鱼|钓到/.test(t)) return { caught: true, fish: m[2], name: m[1] }
  if (/钓到|上鱼/.test(t)) return { caught: true, fish: '', name: (t.match(/钓到\s*([\u4e00-\u9fa5]{1,6})/) || [])[1] || '' }
  return { caught: false, fish: '' }
}

export default { CAST_WAIT_MIN, CASTS_PER_DAY, castWaiting, baitsOf, shouldRecast, catchOf }
