// 自测：挑零工点（第二版：电够不够按「去了能不能回家」算）
import { pickWorkShop, canRoundTrip } from './lib/pick-work.mjs'

let pass = 0, fail = 0
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++; else { fail++; console.log(`✗ ${name}: 得到 ${JSON.stringify(got)}，应为 ${JSON.stringify(want)}`) }
}

const shops = [
  { place: 'canteen', name: '二食堂', area: 'campus', pay: 35, kinds: ['打零工'] },
  { place: 'seafood', name: '海鲜排档', area: 'seaside', pay: 55, kinds: ['打零工'] },
  { place: 'campus-mart', name: '青禾超市', area: 'campus', pay: 30, kinds: ['打零工'] },
  { place: 'noodle', name: '老街面馆', area: 'oldtown', pay: 35, kinds: ['打零工'] },
  { place: 'cafe', name: '街角咖啡', area: 'oldtown', pay: 0, kinds: ['送外卖'] },
]

// 往返判据：单程 18 分 → 18×2×0.63+5 = 27.68 → 28%
check('18 分钟往返要 28%', canRoundTrip({ battery: 39, oneWayMin: 18 }).need, 28)
check('39% 够 18 分钟往返', canRoundTrip({ battery: 39, oneWayMin: 18 }).ok, true)
check('20% 不够 18 分钟往返', canRoundTrip({ battery: 20, oneWayMin: 18 }).ok, false)

// ① 电 39%、海边单程 18 分：往返刚好够 → 去 55 贝那家（master 那次的情况）
const a = pickWorkShop({ shops, battery: 39, hereArea: 'campus', travelMin: { seafood: 18, canteen: 8, 'campus-mart': 6, noodle: 10 } })
check('39% 够去海边且回得来 → 挑 55', [a && a.place, a && a.pay], ['seafood', 55])

// ② 电 20%：海边不够来回，退到同区 8 分钟的 35 贝
const b = pickWorkShop({ shops, battery: 20, hereArea: 'campus', travelMin: { seafood: 18, canteen: 8 } })
check('20% 去不了海边 → 挑同区 35', [b && b.place, b && b.pay], ['canteen', 35])

// ③ 电 10%：连同区 8 分钟的都不够来回 → null（别硬去）
check('10% 哪都回不来 → 不去', pickWorkShop({ shops, battery: 10, hereArea: 'campus', travelMin: { canteen: 8 } }), null)

// ④ 同价优先同区
const tie = [
  { place: 'x', name: 'X', area: 'oldtown', pay: 35, kinds: ['打零工'] },
  { place: 'y', name: 'Y', area: 'campus', pay: 35, kinds: ['打零工'] },
]
const d = pickWorkShop({ shops: tie, battery: 90, hereArea: 'campus', travelMin: { x: 10, y: 6 } })
check('同价优先同区', d && d.place, 'y')

// ⑤ 没有招零工的点 → null
check('没有零工点 → null', pickWorkShop({ shops: [shops[4]], battery: 80, hereArea: 'campus' }), null)

// ⑥ 没有时长记录时按区估（同区 8 分、跨区 18 分）
const e = pickWorkShop({ shops, battery: 60, hereArea: 'campus', travelMin: {} })
check('没记录也按区估，挑 55', e && e.pay, 55)

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
