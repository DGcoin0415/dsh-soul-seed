import { purposeOf, DAY_TARGET } from './lib/purpose.mjs'

let pass = 0
let fail = 0
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL ' + n) } }

// 早上 9 点、什么都没干 → 该去看单
let r = purposeOf({ nowText: '你在：家里', done: {}, hour: 9 })
ok(r && /看单/.test(r.next), '早上 9 点空闲 → 去看单')
ok(/还差 6 单/.test(r.purpose), '目的里报还差几单')

// 正在专心做事 → 不打扰
r = purposeOf({ nowText: '在做：在海鲜排档打零工（17:34 下班）', done: {}, hour: 10 })
ok(r === null, '在上班 → 不提醒目的')

// 在看热闹 → 该提醒
r = purposeOf({ nowText: '你在：铁马修车铺\n在做：看顾师傅修车', done: {}, hour: 9 })
ok(r && /看单/.test(r.next), '看修车看太久 → 提醒回去看单')

// 坐长椅发呆 → 该提醒
r = purposeOf({ nowText: '你在：银杏里楼下\n在做：在银杏树下的长椅上坐一会儿', done: {}, hour: 9 })
ok(r && r.next, '坐长椅 → 提醒下一步')

// 下午 → 去钓鱼
r = purposeOf({ nowText: '你在：家里', done: { delivery: 6 }, hour: 14 })
ok(r && /钓鱼/.test(r.next), '下午 14 点 → 去钓鱼')

// 外卖跑完、傍晚 → 零工
r = purposeOf({ nowText: '你在：家里', done: { delivery: 6, work: 2 }, hour: 21 })
ok(r && /零工/.test(r.next), '晚上还剩零工 → 去上工')

// 全做完了 → 自由
r = purposeOf({ nowText: '你在：家里', done: { delivery: 6, work: 4, fish: 20 }, hour: 21 })
ok(r && /自由|齐了/.test(r.next), '目标达成 → 自由安排')

// 刚到某地 → why 里点明「你刚到」
r = purposeOf({ nowText: '你在：早春包子铺\n上次看过之后：\n09:21  到达：早春包子铺', done: {}, hour: 9 })
ok(r && /刚到/.test(r.why), '刚到地方 → why 说清你刚到')

// 目标数字要对
ok(DAY_TARGET.delivery === 6 && DAY_TARGET.work === 4 && DAY_TARGET.fish === 20, '一天目标 6/4/20')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
