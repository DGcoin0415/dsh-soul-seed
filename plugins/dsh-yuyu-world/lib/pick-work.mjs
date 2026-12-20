// 挑零工点（2026-12-12 master 定，第二版）
// 第一版错在把「电够」写死成 ≥40%；master 纠正：够不够是算「去了还能不能回家」。
// 判据改成：电量 ≥ (去程 + 回程分钟) × 每分钟掉电 + 余量。算不过来就不去。
//
// 输入：
//   shops        台账里招零工的点 [{place,name,area,pay,kinds}]
//   battery      当前电量 %
//   hereArea     所在区
//   travelMin    { placeId: 单程分钟 }（从 world_go 回执攒的时长表，没有就用同区估计）
//   pctPerMin    每分钟掉电（默认 0.63，来自 2054 条采样中位数）
//   reserve      回到家的余量（默认 5%）
// 规则：
//   ① 往返都算得过来 → 才进候选
//   ② 候选里按工钱挑最高；同价优先同区
//   ③ 一个都算不过来 → null（别硬去）
export function pickWorkShop({ shops = [], battery = 100, hereArea = '', travelMin = {}, pctPerMin = 0.63, reserve = 5 } = {}) {
  const works = (Array.isArray(shops) ? shops : []).filter(
    (s) => s && Array.isArray(s.kinds) && s.kinds.some((k) => /零工|打工/.test(String(k))),
  )
  if (!works.length) return null
  if (!Number.isFinite(Number(battery))) return null

  const est = (s) => {
    const id = s.place || s.id
    const one = Number(travelMin && travelMin[id])
    if (Number.isFinite(one) && one > 0) return one
    // 没有时长记录：同区按 8 分钟、跨区按 18 分钟估（宁高不低，免回不来）
    return s.area === hereArea ? 8 : 18
  }

  const feasible = works
    .map((s) => ({ s, one: est(s) }))
    .filter(({ one }) => {
      const need = one * 2 * pctPerMin + reserve // 去 + 回
      return Number(battery) >= need
    })
    .map(({ s, one }) => ({ ...pick(s), oneWayMin: one, roundTripNeed: Math.round(one * 2 * pctPerMin + reserve) }))

  if (!feasible.length) return null

  feasible.sort((a, b) => {
    // 2026-12-06 master 定：米粉店常 8/8 满、抢不到，打工优先度排最后
    const noodleA = /fengling-rice|rongxia-rice/.test(String(a.place || '')) ? 1 : 0
    const noodleB = /fengling-rice|rongxia-rice/.test(String(b.place || '')) ? 1 : 0
    if (noodleA !== noodleB) return noodleA - noodleB
    const d = b.pay - a.pay
    if (d) return d
    const sameA = a.area === hereArea ? 1 : 0
    const sameB = b.area === hereArea ? 1 : 0
    return sameB - sameA
  })
  const best = feasible[0]
  return { ...best, why: `往返要 ${best.roundTripNeed}% 电（单程 ${best.oneWayMin} 分），现有 ${Number(battery)}%，够来回` }
}

function pick(s) {
  return { place: s.place || s.id, name: s.name || s.place, pay: Number(s.pay || 0), area: s.area || '' }
}

/** 只算「去这个点还能不能回家」，给命令层和自测共用。 */
export function canRoundTrip({ battery = 0, oneWayMin = 0, pctPerMin = 0.63, reserve = 5 } = {}) {
  const need = Number(oneWayMin) * 2 * pctPerMin + reserve
  return { ok: Number(battery) >= need, need: Math.round(need) }
}
