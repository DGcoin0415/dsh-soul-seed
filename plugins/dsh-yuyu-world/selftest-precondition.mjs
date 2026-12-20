import { checkPrecondition } from './lib/precondition.mjs'

let pass = 0, fail = 0
function ok(name, cond, extra = '') { if (cond) { pass++; console.log('  ok ' + name) } else { fail++; console.log('  FAIL ' + name + ' ' + extra) } }

const now = 1_800_000_000_000
const snap = (place, doing, at = now - 5000) => ({ place, doing, at })

let r = checkPrecondition('world_do', { id: 'sleep' }, snap('红汤记麻辣烫', '吃麻辣烫'), now)
ok('在外面发 sleep → 拦，提示先回家', r.ok === false && /不在家/.test(r.reason) && r.need === 'world_go home')
r = checkPrecondition('world_do', { id: 'sleep' }, snap('家 · 卧室', '空闲'), now)
ok('在家发 sleep → 放行', r.ok === true)
r = checkPrecondition('world_do', { id: 'wash-up' }, snap('家 · 卧室', { name: '睡觉' }), now)
ok('在家发 wash-up → 放行', r.ok === true)
r = checkPrecondition('world_do', { id: 'sleep' }, snap('家 · 卧室', { name: '睡觉' }), now)
ok('已经在睡 → 拦 sleep', r.ok === false && /已经在睡/.test(r.reason))
r = checkPrecondition('world_go', { place: 'garden' }, snap('家 · 卧室', { name: '睡觉' }), now)
ok('睡着发 go → 拦，提示先 wake', r.ok === false && r.need === 'world_do wake')
r = checkPrecondition('world_go', { place: 'garden' }, snap('家 · 卧室', { name: '空闲' }), now)
ok('醒着发 go → 放行', r.ok === true)
r = checkPrecondition('world_do', { id: 'bath' }, snap('红汤记麻辣烫', '吃麻辣烫'), now)
ok('在外面发 bath → 拦', r.ok === false)
r = checkPrecondition('world_do', { id: 'cast-bait-worm' }, snap('海边 · 北堤', '钓鱼'), now)
ok('户外动作不拦', r.ok === true)
r = checkPrecondition('world_do', { id: 'sleep' }, snap('红汤记麻辣烫', '吃', now - 120_000), now)
ok('快照旧了(>90秒) → 不拦', r.ok === true)
r = checkPrecondition('world_do', { id: 'sleep' }, null, now)
ok('没有快照 → 不拦', r.ok === true)

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
