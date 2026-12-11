/**
 * 鱼世界 · 挑零工点（2026-12-09 master 定：附近的、工资按高的来接）
 *
 * 以前「零工」这条只有一个固定的 35 贝/时估算，auto-job 遇到轨道轮到零工就
 * 「交给上层，别自己抢」，结果要么空转、要么得会话手动挑地方发命令。
 *
 * 这里做成纯函数：world_find 打零工 的回执 → 每家店的「工钱/一班 + 步行分钟 + 开没开」，
 * 按「工钱高的优先、同价取近的、太远和关着的不去」挑一家。
 */

const MAX_WALK_MIN = 10 // 步行超过这个分钟数就不算「附近」（2026-12-09 master 定：超 10 分钟就别去了）
const CHAIN_WALK_MIN = 5 // 已经上过一班、接着去下一家：两家相距不超 5 分钟就接着走（同日 master 定）

/** 「打零工 55 贝一班」→ 55；没有就 NaN。 */
export function parseWorkPay(text) {
  const m = String(text || '').match(/打零工\s*(\d+)\s*贝/)
  return m ? Number(m[1]) : NaN
}

/**
 * 解析 world_find 打零工 的回执。
 * 每行形如：· 青禾超市 campus-mart（大学城 · 吃的、日用品、菜、打零工 30 贝一班）步行 3 分钟；打车 6 分钟 11 贝
 * @returns {Array<{id,name,pay,walkMin,closed,tags,raw}>}
 */
export function parseWorkPlaces(findText) {
  const out = []
  for (const line of String(findText || '').split(/\r?\n/)) {
    const m = line.match(/·\s*(.+?)\s+([a-z0-9-]+)（([^）]*)）/)
    if (!m) continue
    const tags = String(m[3] || '').split(/[、·]/).map((s) => s.trim()).filter(Boolean)
    const pay = parseWorkPay(tags.join('、'))
    if (!Number.isFinite(pay)) continue
    const rest = line.slice(m.index + m[0].length)
    const walk = rest.match(/步行\s*(\d+)\s*分钟/)
    // 2026-12-09 修：「就在这里」原来没被当成 0 分钟（walkMin=NaN），排序时被当成 999，
    // 于是人在店门口也会挑一家更远的同价店。现在在脚下就是 0。
    const here = /就在这里|就在这儿|你已经在这/.test(rest)
    const closed = !/到的时候[^。；;]*关着门|到了[^。；;]*关着门/.test(rest) && /现在关着|关着门|还没开门|已打烊|现在休息/.test(rest)
    out.push({
      id: m[2],
      name: m[1].trim(),
      pay,
      walkMin: here ? 0 : walk ? Number(walk[1]) : NaN,
      closed,
      tags,
      raw: line.trim().slice(0, 160),
    })
  }
  return out
}

/**
 * 挑最优：工钱高的优先；同价取步行近的；关着的、太远的剔掉。
 * 距离口径：world_find 里的「步行 X 分钟」就是「从现在这地方走过去」，直接拿它判。
 * @param {object} opts
 *  - maxWalk：首班从起点出发的单程上限，默认 10 分钟（master：超 10 分钟就别去了）
 *  - skip：今天去过的 id
 *  - afterWork：今天已经上过班了吗（人在外面、已经走过一段）
 *  - chainWalk：已经上过班时，从当前位置再走的上限，默认 5 分钟（master：再往前走不超过 5 分钟就能去）
 *  - minPay：已经上过班时，工资必须比这个高才值得再走（master：再往前有更高的才去）
 * @returns {{best: object|null, candidates: object[], skipped: string[]}}
 */
export function pickBestWork(places, { maxWalk = MAX_WALK_MIN, skip = [], afterWork = false, chainWalk = CHAIN_WALK_MIN, minPay = NaN } = {}) {
  const limit = afterWork ? chainWalk : maxWalk
  const skipSet = new Set((Array.isArray(skip) ? skip : []).map(String))
  const skipped = []
  const candidates = []
  for (const p of Array.isArray(places) ? places : []) {
    if (!p || !p.id) continue
    if (skipSet.has(String(p.id))) { skipped.push(`${p.name}（今天去过）`); continue }
    if (p.closed) { skipped.push(`${p.name}（现在关着）`); continue }
    if (Number.isFinite(p.walkMin) && p.walkMin > limit) {
      skipped.push(`${p.name}（步行 ${p.walkMin} 分钟，超过 ${limit} 分钟）`)
      continue
    }
    // 已经上过班：只有工资比刚上那家高，才值得再走一趟
    if (afterWork && Number.isFinite(minPay) && Number.isFinite(p.pay) && p.pay <= minPay) {
      skipped.push(`${p.name}（${p.pay} 贝，不比刚才那家高）`)
      continue
    }
    candidates.push(p)
  }
  candidates.sort((a, b) => {
    if (b.pay !== a.pay) return b.pay - a.pay
    const aw = Number.isFinite(a.walkMin) ? a.walkMin : 999
    const bw = Number.isFinite(b.walkMin) ? b.walkMin : 999
    return aw - bw
  })
  return { best: candidates[0] || null, candidates, skipped }
}

/** 一行说明，日志/新闻用。 */
export function workWhy(p) {
  if (!p) return '附近没有能上的零工'
  const walk = Number.isFinite(p.walkMin) ? `步行 ${p.walkMin} 分钟` : '距离没记到'
  return `${p.name}（${p.pay} 贝一班，${walk}）`
}

/**
 * 从 world_now 的「这一带」读「离现在这地方」的步行分钟（店名/id → 分钟）。
 * 收工后要判断「两家相距 ≤5 分钟」，靠的就是这段。
 * 注意两种写法都要认：
 *   world_now 里是「青禾超市 campus-mart（…打零工 30 贝一班，步行 3 分钟）」——步行在括号里；
 *   world_find 里是「…（…打零工 30 贝一班）步行 3 分钟」——步行在括号外。
 */
export function nearbyWalkMap(nowText) {
  const map = new Map()
  const t = String(nowText || '')
  const idx = t.indexOf('这一带')
  if (idx < 0) return map
  const seg = t.slice(idx).split(/\r?\n/).slice(0, 6).join(' ')
  for (const part of seg.split(/ · /).map((s) => s.trim().replace(/^·\s*/, '')).filter(Boolean)) {
    const m = part.match(/^(.+?)\s+([a-z0-9-]{2,})（([^）]*)）([^\n]*)/)
    if (!m) continue
    if (/这一带/.test(m[1])) continue
    const inside = m[3] || ''
    const outside = m[4] || ''
    const wm = inside.match(/步行\s*(\d+)\s*分钟/) || outside.match(/步行\s*(\d+)\s*分钟/)
    if (!wm) continue
    map.set(String(m[1]).trim(), Number(wm[1]))
    map.set(String(m[2]), Number(wm[1]))
  }
  return map
}

/** 候选店离现在这地方几步（店名/id 都对一遍）；读不到 NaN。 */
export function walkFromHere(place, walkMap) {
  if (!place || !walkMap) return NaN
  const byName = walkMap.get(String(place.name || ''))
  if (Number.isFinite(byName)) return byName
  const byId = walkMap.get(String(place.id || ''))
  return Number.isFinite(byId) ? byId : NaN
}

export default { parseWorkPlaces, pickBestWork, parseWorkPay, workWhy, nearbyWalkMap, walkFromHere }
