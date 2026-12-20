/**
 * 自测：接单前硬前提（canTakeOrder）
 * 2026-12-20 master 定：车在充电不接单；海边单只在本来要去海边时接；海边回程顺路接。
 */
import { canTakeOrder, isSeasideDirection } from './lib/order-pick.mjs'

let pass = 0
let fail = 0
function ok(name, got, want, why = '') {
  if (got === want) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name} — 期望 ${want}，实得 ${got} ${why}`) }
}

console.log('selftest-order-gate')

// 1. 车在充电 → 不接（master 今天问的就是这个）
{
  const r = canTakeOrder({ bikeAtHand: true, charging: true, batteryPct: 50, toText: '北山药房' })
  ok('车在充电不接单', r.ok, false, r.why)
  ok('理由写充电', r.code, 'charging')
}
// 2. 车不在身边 → 不接
{
  const r = canTakeOrder({ bikeAtHand: false, charging: false, batteryPct: 80, toText: '老街面馆' })
  ok('车不在身边不接', r.ok, false, r.why)
  ok('理由写没车', r.code, 'no-bike')
}
// 3. 电太低 → 不接
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, batteryPct: 18, toText: '二食堂' })
  ok('电 18% 不接', r.ok, false, r.why)
  ok('理由写电不够', r.code, 'low-battery')
}
// 4. 普通近单、车在手电够 → 接
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, batteryPct: 70, toText: '北山药房' })
  ok('普通单能接', r.ok, true, r.why)
  ok('理由写 ok', r.code, 'ok')
}
// 5. 去海边的单、这次不本来去海边 → 不接
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, batteryPct: 80, fromArea: '老城区', toText: '海边·北堤' })
  ok('专程往海边不接', r.ok, false, r.why)
  ok('理由写不本来去海边', r.code, 'to-sea-not-needed')
}
// 6. 去海边的单、本来就要去海边 → 接
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, batteryPct: 80, fromArea: '老城区', toText: '浅滩奶茶', purposeToSea: true })
  ok('本来去海边就顺路接', r.ok, true, r.why)
  ok('理由写顺路去海', r.code, 'to-sea-on-purpose')
}
// 7. 人在海边、办完事回城 → 顺路回程单要接（master 纠过）
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, batteryPct: 60, fromArea: '海边·南湾', toText: '老街面馆' })
  ok('海边回程顺路接', r.ok, true, r.why)
  ok('理由写回程顺路', r.code, 'sea-back-home')
}
// 8. 海边方向识别
{
  ok('认得出浅滩奶茶是海边', isSeasideDirection('浅滩奶茶'), true)
  ok('认得出北山药房不是海边', isSeasideDirection('北山药房'), false)
}
// 9. 电量未知时不误拦（老调用方没传）
{
  const r = canTakeOrder({ bikeAtHand: true, charging: false, toText: '二食堂' })
  ok('电未知但不拦', r.ok, true, r.why)
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
