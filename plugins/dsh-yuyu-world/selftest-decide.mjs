// 决策条件自测（2026-12-04 补：营业时间/路程、体力分档、一趟估时、物价线）
import assert from 'node:assert'
import { parsePlaces, decideNext } from './lib/decide.mjs'

const BJ = (hh, mm) => Date.UTC(2026, 11, 4, hh - 8, mm, 0)
const NOW_TEXT = (over = {}) => [
  '12-04 周五 · 晴 0°C',
  '你在：家 · 卧室',
  `身体：${over.body || '没感到饿 · 精力充沛 · 体感正合适'}`,
  `钱包：${over.wallet ?? 500} 贝`,
  '电动车：停在家楼下（电还有 80%）',
  '今天到现在：到过 家',
].join('\n')

const PLACES = [
  { name: '甲店', id: 'jia', minutes: 20, transports: [{ by: 'ebike', minutes: 20, cost: 0 }], closeMin: 22 * 60 },
  { name: '乙店', id: 'yi', minutes: 5, transports: [{ by: 'ebike', minutes: 5, cost: 0 }], closeMin: 24 * 60 },
]

let n = 0
const ok = (name, fn) => { fn(); n++; }

ok('parsePlaces 认「营业到 22:00」', () => {
  const p = parsePlaces('· 甲店 jia（大学城 · 卖菜）步行 90 分钟；骑电动车 20 分钟，营业到 22:00')
  assert.equal(p[0].closeMin, 22 * 60)
})
ok('parsePlaces 认「全天」', () => {
  const p = parsePlaces('· 乙店 yi（大学城 · 卖菜）骑电动车 5 分钟，全天开放')
  assert.equal(p[0].allDay, true)
})

ok('21:50 时唯一一家 20 分钟外、22:00 关门的店算「赶不到」', () => {
  const only = [PLACES[0]]
  const r = decideNext({ now: BJ(21, 50), nowText: NOW_TEXT(), places: only })
  assert.ok(r.all.some((d) => d.kind === 'closed'), '应有 closed 提示')
})
ok('白天去同一家店不会误报赶不到', () => {
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT(), places: PLACES })
  assert.ok(!r.all.some((d) => d.kind === 'closed'), '白天不该报 closed')
})

ok('有点累时 25 分钟的点算远（阈值 30 → 不算远，35 才算）', () => {
  const far = [{ name: '丙店', id: 'bing', minutes: 35, transports: [], closeMin: null }]
  const r1 = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ body: '没感到饿 · 有点累' }), places: far })
  assert.ok(r1.all.some((d) => d.kind === 'nearby'), '35 分钟应触发 nearby')
  const near = [{ name: '丁店', id: 'ding', minutes: 25, transports: [], closeMin: null }]
  const r2 = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ body: '没感到饿 · 有点累' }), places: near })
  assert.ok(!r2.all.some((d) => d.kind === 'nearby'), '25 分钟不该触发 nearby（阈值 30）')
})
ok('很累时 15 分钟的点也算远（阈值 10）', () => {
  const p = [{ name: '戊店', id: 'wu', minutes: 15, transports: [], closeMin: null }]
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ body: '没感到饿 · 很累' }), places: p })
  assert.ok(r.all.some((d) => d.kind === 'nearby'))
})

ok('离睡觉只剩 40 分钟、来回 55 分钟 → tight 带上估时', () => {
  const p = [{ name: '己店', id: 'ji', minutes: 20, transports: [], closeMin: null }]
  const r = decideNext({ now: BJ(22, 20), nowText: NOW_TEXT(), places: p })
  const t = r.all.find((d) => d.kind === 'tight')
  assert.ok(t, '应有 tight')
  assert.ok(/来回约 55 分钟/.test(t.why), 'tight 文案应带估时：' + (t && t.why))
})

ok('10:17 去 10 分钟外、11:00 关门的店 → 到了也接不了一整班', () => {
  const p = [{ name: '包子铺', id: 'buns', minutes: 10, transports: [], closeMin: 11 * 60 }]
  const r = decideNext({ now: BJ(10, 17), nowText: NOW_TEXT(), places: p })
  assert.ok(!r.all.some((d) => d.kind === 'closed'), '15 分钟能赶到，不该报 closed')
  assert.ok(r.all.some((d) => d.kind === 'shift-short'), '应有 shift-short 提示')
})

ok('钱包 20 贝（不够一天吃喝 35）→ save 且 urgent 2', () => {
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ wallet: 20 }), places: [] })
  const s = r.all.find((d) => d.kind === 'save')
  assert.ok(s && s.urgent === 2, 'save urgent 应为 2')
})
ok('钱包 100 贝（够两天不够三天 105）→ save 但 urgent 0', () => {
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ wallet: 100 }), places: [] })
  const s = r.all.find((d) => d.kind === 'save')
  assert.ok(s && s.urgent === 0, 'save urgent 应为 0')
})
ok('钱包 120 贝（够三天）→ 不报 save', () => {
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ wallet: 120 }), places: [] })
  assert.ok(!r.all.some((d) => d.kind === 'save'), '够三天不该报 save')
})
ok('钱包 500 贝不报 save', () => {
  const r = decideNext({ now: BJ(10, 0), nowText: NOW_TEXT({ wallet: 500 }), places: [] })
  assert.ok(!r.all.some((d) => d.kind === 'save'))
})

console.log(`决策条件自测：${n} 通过 / 0 失败`)
