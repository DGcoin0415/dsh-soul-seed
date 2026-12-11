/**
 * 鱼世界 · 出行防循环（2026-12-09 master 定）
 *
 * 起因：今早被反复拽去关门的海鲜排档，在两个地方来回跑，把出行额度烧了十几趟。
 * master 定：额度不能这么烧——一旦「就在两个/几个地方来回跑」，就拦住，不再发 world_go。
 *
 * 判据（只看最近的出发记录，不猜）：
 *   ① 40 分钟内出发 ≥4 次，且只涉及 ≤2 个地点 → 判定来回跑
 *   ② 最近 4 次呈 A,B,A,B 交替 → 判定来回跑
 *   ③ 拦住后要「换一件不在这几个地方里的事」才放行（记录 blocked 时的地点集合）
 *
 * 纯函数，方便单测；状态由调用方存在 wake.goSeq。
 */

export const LOOP_WINDOW_MS = 40 * 60_000
export const LOOP_MIN_TRIPS = 4

/**
 * @param {Array<{place:string,at:number}>} seq 历史出发记录（旧的在前）
 * @param {number} now
 * @param {string} nextPlace 这次想去的
 * @returns {{loop:boolean, places:string[], count:number, reason:string}}
 */
export function detectTripLoop(seq, now, nextPlace = '') {
  const list = (Array.isArray(seq) ? seq : [])
    .filter((x) => x && x.place && Number.isFinite(Number(x.at)))
    .filter((x) => now - Number(x.at) <= LOOP_WINDOW_MS)
  if (list.length < LOOP_MIN_TRIPS) return { loop: false, places: [], count: list.length, reason: '' }

  const places = [...new Set(list.map((x) => String(x.place)))]
  const next = String(nextPlace || '')
  const goalChanged = next && !places.includes(next)
  // ① 两个地方来回跑（≥4 趟）或三个地方轮着跑（≥6 趟）
  if ((places.length <= 2 && list.length >= LOOP_MIN_TRIPS)
    || (places.length === 3 && list.length >= LOOP_MIN_TRIPS + 2)) {
    if (goalChanged) {
      return { loop: false, places, count: list.length, reason: 'goal-changed' }
    }
    return { loop: true, places, count: list.length, reason: `40 分钟里只在这 ${places.length} 个地方来回跑（${list.length} 趟）` }
  }
  // ② 最近 4/6 次按 A,B,A,B（或 A,B,C,A,B,C）循环
  for (const period of [2, 3]) {
    const n = period * 2
    if (list.length < n) continue
    const recent = list.slice(-n).map((x) => String(x.place))
    let cyc = true
    for (let i = 0; i < period; i += 1) if (recent[i] !== recent[i + period]) { cyc = false; break }
    if (!cyc) continue
    const uniq = [...new Set(recent)]
    if (uniq.length !== period) continue
    if (goalChanged) return { loop: false, places, count: list.length, reason: 'goal-changed' }
    return { loop: true, places, count: list.length, reason: `在 ${uniq.join(' → ')} 之间来回跑` }
  }
  return { loop: false, places, count: list.length, reason: '' }
}

/** 记一次出发（只留最近 20 条，避免 wake.json 无限长）。 */
export function pushTrip(seq, place, now, max = 20) {
  const arr = Array.isArray(seq) ? seq.slice(-max) : []
  arr.push({ place: String(place || ''), at: now })
  return arr.slice(-max)
}
