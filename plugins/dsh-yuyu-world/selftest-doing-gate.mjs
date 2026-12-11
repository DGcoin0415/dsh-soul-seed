/**
 * 鱼世界 · 「已经在做了」闸自测（2026-12-09 加）
 *
 * master 截图：一天里格式错误 18 次，到 30 次会被暂停，
 * 最近一次 15:56 是 `world_do [E_RULE] 你已经在吃一顿海鲜了，16:27 结束`。
 * 人正在吃 40 分钟的海鲜，每 45 秒一拍就有几十次机会再发一次——攒到 30 次账号就废。
 */
import { alreadyDoing, doingTextOf, doingUntilMin, busyReasonOf } from './lib/doing-gate.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const EATING = '12-09 周三 15:56\n你在：海鲜排档\n在做：吃一顿海鲜（16:27 结束）\n身体：没感到饿'
const WORKING = '12-09 周三 16:37\n你在：海鲜排档\n在做：在海鲜排档打零工（17:34 下班；处理了 1 件活，没顾上 0 件）'
const FISHING = '你在：海边·北堤\n在做：钓鱼（在防波堤上）\n你的竿：已经甩下去 3 分钟'
const IDLE = '你在：海鲜排档\n身体：没感到饿'

// ① 真事：15:56 那次
const r1 = alreadyDoing('seafood-meal', EATING)
ok(r1.same === true, '正在吃海鲜 → 再发 seafood-meal 要拦（15:56 那次）')
ok(/正在吃|已经在做/.test(r1.why), `说明写清楚（${r1.why}）`)

// ② 同类吃饭也拦（bbq / eat-* 都算吃饭，别刚吃完就点烧烤）
ok(alreadyDoing('bbq', EATING).same === true, '正在吃海鲜 → 别再点烧烤')
ok(alreadyDoing('eat-gut-med', EATING).same === false, '吃药不算吃饭，照发（要治病）')

// ③ 上班：在班上别再按上班
ok(alreadyDoing('work', WORKING).same === true, '正在班上 → 别再 world_do work')
ok(alreadyDoing('work', IDLE).same === false, '没在上班 → work 照发')

// ④ 钓鱼：挂着竿别再甩
ok(alreadyDoing('cast-1', FISHING).same === true, '正在钓鱼 → 别再甩竿')
ok(alreadyDoing('cast-1', IDLE).same === false, '没在钓 → 照发')

// ⑤ 睡觉/洗澡
ok(alreadyDoing('sleep', '在做：睡觉').same === true, '正在睡 → 别再发 sleep')
ok(alreadyDoing('sleep', IDLE).same === false, '没在睡 → 照发')

// ⑥ 不相干的动作不该被拦
ok(alreadyDoing('tank', EATING).same === false, '看水箱跟吃海鲜不冲突')
ok(alreadyDoing('order-2825', EATING).same === false, '吃饭时接单不冲突')
ok(alreadyDoing('throw-fish-mixed', EATING).same === false, '扔坏鱼不冲突')

// ⑦ 解析
ok(doingTextOf(EATING).includes('吃一顿海鲜'), '能取到「在做」那行')
ok(doingUntilMin(EATING) === 16 * 60 + 27, '能算出结束时间 16:27')
ok(doingUntilMin(WORKING) === 17 * 60 + 34, '能算出下班时间 17:34')

// ⑧ 空输入不炸
ok(alreadyDoing('', EATING).same === false, '没 id 不拦')
ok(alreadyDoing('work', '').same === false, '没状态不拦')

// ⑨ 2026-12-09 master 逐条定（上一轮我判反了）
ok(busyReasonOf('在做：睡觉') === '正在睡觉', '睡觉 → 真拦（别的动作会把人叫醒）')
ok(busyReasonOf('你在：家 · 正在读《老城旧话》') === '', '读书 → 不拦（书可以下次接着读）')
ok(busyReasonOf('你在：海边·北堤\n在做：看海') === '', '看海 → 不拦（没收益，该打断）')
ok(busyReasonOf('在做：洗个热水澡') === '', '洗澡 → 不拦（晚上在家，没急事）')
ok(busyReasonOf('在做：洗衣服') === '', '洗衣服 → 不拦')
ok(busyReasonOf('你在：海鲜排档\n在做：在海鲜排档打零工（17:34 下班）') === '', '上班不算「不能打断」（班活要随时处理）')
ok(busyReasonOf('你在：海鲜排档') === '', '闲着 → 不拦')

// ⑩ 看海这种持续动作：已经在做就别再发
ok(alreadyDoing('sea-watch', '在做：看海').same === true, '正在看海 → 别再发 sea-watch')
ok(alreadyDoing('sea-watch', '你在：松园小区').same === false, '没在看 → 照发')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
