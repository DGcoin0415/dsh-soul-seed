// 2026-12-20 goal ⑦ 线程=轨道 第一步自测：步骤带 next/at/cond 时 dueTrackStep 判到点与条件，trackStepCall 转出调用参数
import { dueTrackStep, trackStepCall } from './lib/track.mjs'

let pass = 0, fail = 0
function ok(name, cond) { if (cond) { pass++; console.log('ok  ' + name) } else { fail++; console.log('FAIL ' + name) } }

const now = 1000000
const T = [
  { i: 1, text: '吃饭', state: 'done' },
  { i: 2, text: '去红汤记看单', action: 'go', place: 'hongtang-mlt', state: 'pending', at: now + 60000, next: { action: 'go', place: 'hongtang-mlt' } },
  { i: 3, text: '接单', action: 'do', id: 'order-1', state: 'pending', next: { action: 'do', id: 'order-1' } },
]

ok('未到 at 不发', dueTrackStep(T, now) === null)
const s2 = dueTrackStep(T, now + 60000)
ok('到点返回当前步', s2 && s2.i === 2)
ok('trackStepCall go', JSON.stringify(trackStepCall(s2)) === JSON.stringify({ tool: 'world_go', args: { place: 'hongtang-mlt' } }))
const T3 = [{ i: 1, text: '接单', state: 'pending', next: { action: 'do', id: 'order-2' } }]
ok('无 at 直接到期', dueTrackStep(T3, now).i === 1)
ok('trackStepCall do', trackStepCall(dueTrackStep(T3, now)).args.id === 'order-2')
const Tc = [{ i: 1, text: '去打工', state: 'pending', cond: '电 < 30', batteryText: '电 21%' }]
ok('条件不满足不发', dueTrackStep(Tc, now) === null)
Tc[0].batteryText = '电 60%'
ok('条件满足就发', dueTrackStep(Tc, now).i === 1)
ok('全部做完返回 null', dueTrackStep([{ i: 1, state: 'done' }], now) === null)

console.log(`\n${pass} 过 / ${fail} 挂`)
process.exit(fail ? 1 : 0)
