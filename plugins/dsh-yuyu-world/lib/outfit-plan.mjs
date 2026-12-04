// 出门/在家体感判断（2026-12-04 master 定）：从 world_now 文本读体感、温度、穿着、配件、车电，
// 决定「摘/穿/带/充」该做什么。纯函数，不自己发命令。
const RE = {
  feelHot: /体感[：:]?\s*有点热|体感[：:]?\s*热/,
  feelCold: /体感[：:]?\s*有点冷|体感[：:]?\s*冷/,
  indoorTemp: /屋里\s*(-?\d+)\s*°C/,
  outdoorTemp: /屋外\s*(-?\d+)\s*°C/,
  wearing: /穿着[：:]\s*([^\n]+)/,
  wornAcc: /戴着[：:]\s*([^\n]+)/,
  battery: /电还有\s*(\d+)%/,
}

const ACC_IDS = [
  { id: 'acc-scarf-plaid', name: '围巾' },
  { id: 'acc-glove-camel', name: '手套' },
  { id: 'acc-hat-navy', name: '帽子' },
]

export function parseComfort(nowText) {
  const t = String(nowText || '')
  const worn = []
  const accLine = t.match(RE.wornAcc)
  if (accLine) {
    const KEY = { 'acc-scarf-plaid': ['围巾', '围脖'], 'acc-glove-camel': ['手套'], 'acc-hat-navy': ['帽'] }
    for (const a of ACC_IDS) if ((KEY[a.id] || [a.name]).some((k) => accLine[1].includes(k))) worn.push(a.id)
  }
  const bat = t.match(RE.battery)
  return {
    hot: RE.feelHot.test(t),
    cold: RE.feelCold.test(t),
    indoor: Number((t.match(RE.indoorTemp) || [])[1]),
    outdoor: Number((t.match(RE.outdoorTemp) || [])[1]),
    wearing: (t.match(RE.wearing) || [])[1]?.trim() || '',
    wornAcc: worn,
    battery: bat ? Number(bat[1]) : null,
  }
}

// 返回建议：actions 里每项 { kind, id?, why }
export function outfitPlan(nowText, opts = {}) {
  const st = parseComfort(nowText)
  const indoor = Number.isFinite(st.indoor) ? st.indoor : null
  const outdoor = Number.isFinite(st.outdoor) ? st.outdoor : null
  const actions = []
  const notes = []

  // 屋里热：先摘配件（在最安全的一步，谁都别热出毛病）
  if (st.hot && st.wornAcc.length) {
    for (const id of st.wornAcc) actions.push({ kind: 'take-off', id, why: '屋里热，摘配件' })
  }
  // 屋里冷：戴配件
  if (st.cold && st.wornAcc.length < 3) {
    const missing = ACC_IDS.filter((a) => !st.wornAcc.includes(a.id))
    if (missing.length) actions.push({ kind: 'put-on', id: missing[0].id, why: '屋里冷，加配件' })
  }
  // 屋外冷一档：出门前提醒带棉服/围巾
  if (outdoor !== null && outdoor <= 5) {
    const thin = /短袖|单衣/.test(st.wearing)
    if (thin) actions.push({ kind: 'wear-warmer', why: `屋外 ${outdoor}°C，穿太薄` })
    else notes.push(`屋外 ${outdoor}°C，身上这身够挡风`)
  }
  if (outdoor !== null && outdoor >= 25 && /棉服|羽绒/.test(st.wearing)) {
    actions.push({ kind: 'take-off-layer', why: `屋外 ${outdoor}°C，棉服太厚` })
  }
  if (st.battery !== null && st.battery < 20) actions.push({ kind: 'charge', why: `车电 ${st.battery}%，低于两成先充` })

  return { ...st, actions, notes }
}
