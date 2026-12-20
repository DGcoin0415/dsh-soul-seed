// 连续性闸自测（2026-12-19）
import { checkContinuity, checkSelfConsistency, checkSpacetime, checkCausality, checkEvent } from './lib/continuity-gate.mjs'
import { checkReply } from './lib/reply-gate.mjs'

let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name) } }

// ① 自相矛盾
ok('同一命题肯定又否定 → 抓到', checkSelfConsistency('咱在家。咱不在家。').some(i => i.kind === '自相矛盾'))
ok('前后一致不误报', checkSelfConsistency('咱在家。咱在客厅。').length === 0)

// ② 时空连续性
ok('说的时间差 15 分钟以上 → 抓到', checkSpacetime('现在已经 23:50 了', { now: '23:10' }).some(i => i.kind === '时间对不上'))
ok('时间对得上不误报', checkSpacetime('现在已经 23:12 了', { now: '23:10' }).length === 0)
ok('说的地点不在现场/最近去过 → 抓到', checkSpacetime('咱在老街面馆', { place: '家' }).some(i => i.kind === '地点对不上'))
ok('地点对得上不误报', checkSpacetime('咱在家', { place: '家' }).length === 0)

// ③ 因果连续性
ok('同一原因推出相反结果 → 抓到', checkCausality('因为下雨，所以不出门。因为下雨，所以出门。').some(i => i.kind === '因果对不上'))
ok('因果一致不误报', checkCausality('因为下雨，所以不出门。因为路滑，所以慢点走。').length === 0)

// 总闸 + 接进回话闸
ok('总闸：干净话通过', checkContinuity('咱现在在家，23:10 了。', { now: '23:10', place: '家' }).ok === true)
const issues = checkReply('现在在哪？', '咱现在在老街面馆。', [], { place: '家', now: '23:10' })
ok('checkReply 接上连续性（C1）', issues.some(i => i.id === 'C1'))

// ④ 事件连续性
ok('说已经到家、现场不在家 → 抓到', checkEvent('已经到家了。', { place: '银杏里' }).some(i => i.kind === '事件对不上'))
ok('说已经到家、现场在家 → 不误报', checkEvent('已经到家了。', { place: '家·客厅' }).length === 0)
ok('同一件事既说做了又说没做 → 抓到', checkEvent('已经吃了。还没吃。', {}).some(i => i.kind === '事件自相矛盾'))
ok('普通叙述不误报', checkEvent('咱在吃饭。', { place: '家' }).length === 0)

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
