// 2026-12-16 自测：电不到六成不去海边（硬闸，不只靠日程文字）
//
// 事故：14:57 鱼世界那边电 45%，答「去海边」——master 说「根本没跟着规则来」，
// 本来该是：没电了插电 → 就近打工 → 尽可能充满再跑远路。
import { guardCall } from './lib/guard.mjs'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) }
}

const NOW = new Date('2026-12-16T07:00:00Z').getTime() // 15:00 北京
const ctx = (pct, extra = '') => ({
  now: NOW,
  lastNowAt: NOW,
  lastNowText: [
    '你在：老街面馆',
    `电动车：停在你身边（电还有 ${pct}%）`,
    '身体：还行',
    '海边·北堤 beach-north（钓鱼）',
    extra,
  ].join('\n'),
})

console.log('电不够别跑海边：')

const r1 = guardCall('world_go', { place: '海边·北堤' }, ctx(45))
ok(r1.blocked === true && /不到六成/.test(r1.message), `45% 去海边 → 拦，实际 ${JSON.stringify(r1)}`)

const r2 = guardCall('world_go', { place: '海边·北堤' }, ctx(45))
ok(r2.blocked === true, `45% 去北堤 → 拦，实际 ${JSON.stringify(r2)}`)

const r3 = guardCall('world_go', { place: '海边·北堤' }, ctx(70))
ok(!r3.blocked, `70% 去海边 → 放行，实际 ${JSON.stringify(r3)}`)

const r4 = guardCall('world_go', { place: '老街面馆' }, ctx(45))
ok(!(r4.blocked && /不到六成/.test(r4.message || '')), `45% 去面馆（近）→ 不拦，实际 ${JSON.stringify(r4)}`)

const r5 = guardCall('world_go', { place: '海边·北堤' }, { now: NOW, lastNowAt: NOW, lastNowText: '你在：老街面馆' })
ok(!(r5.blocked && /不到六成/.test(r5.message || '')), `没电量信息 → 不按这条拦，实际 ${JSON.stringify(r5)}`)

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
