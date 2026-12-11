/**
 * 鱼世界 · 精力自测（2026-12-09 master 定：加精力模型）
 *
 * 为什么加：模拟一周才发现插件里根本没有精力模型——连打 3 班能一路打到 16:50，
 * 现实里早「累了」。说明书 body 一节写得很清楚，照抄即可，别自己加规则。
 */
import { levelOf, scaleOf, levelFromScale, canDoHeavy, afterDoing, shouldRest, LEVELS, DRAIN_PER_10MIN } from './lib/energy.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const mk = (lv) => `12-09 周三 18:00\n你在：海鲜排档\n身体：没感到饿 · ${lv}\n电动车：停在你身边（电 80%）`

// ① 六档都认（说明书原文六档，别多别少）
for (const lv of ['精力充沛', '精神不错', '有点累', '累了', '很累', '困得不行']) {
  ok(levelOf(mk(lv)) === lv, `认出「${lv}」`)
}
ok(LEVELS.length === 6, `正好六档（${LEVELS.length}）`)

// ② 认不出就返回空，别猜
ok(levelOf('你在：海鲜排档\n身体：没感到饿') === '', '没有精力那行 → 空')

// ③ 刻度换算单调（有精神 > 累）
{
  const a = scaleOf('精力充沛')
  const b = scaleOf('困得不行')
  ok(a > b, `精力充沛(${a}) > 困得不行(${b})`)
  ok(scaleOf('累了') > scaleOf('很累'), '累了 > 很累')
}

// ④ 「很累」干不动重活（说明书原文）
{
  const r = canDoHeavy({ nowText: mk('很累'), kind: 'work' })
  ok(r.can === false, '很累 → 打零工干不动')
  ok(/说明书/.test(r.why), `说清依据（${r.why.slice(0, 20)}）`)
  const light = canDoHeavy({ nowText: mk('很累'), kind: 'fish' })
  ok(light.can === true, '很累 → 钓鱼还能守着（不算费力气）')
}

// ⑤ 「困得不行」什么都不干
ok(canDoHeavy({ nowText: mk('困得不行'), kind: 'fish' }).can === false, '困得不行 → 先睡')

// ⑥ 「累了」还能干，但提示别连着干
{
  const r = canDoHeavy({ nowText: mk('累了'), kind: 'work' })
  ok(r.can === true, '累了 → 还能干')
  ok(/别连着干|歇/.test(r.why), `提示别连班（${r.why}）`)
}

// ⑦ 精力好多时没意见
ok(canDoHeavy({ nowText: mk('精力充沛'), kind: 'work' }).can === true, '精力充沛 → 照常干')

// ⑧ 干完掉到哪档（估）
{
  const r = afterDoing({ nowText: mk('精神不错'), kind: 'work', minutes: 60 })
  ok(r.willBe && r.willBe !== '精神不错', `干一小时零工会掉档（到「${r.willBe}」）`)
  ok(/掉|到/.test(r.why), `给了说明（${r.why}）`)
  const light = afterDoing({ nowText: mk('精神不错'), kind: 'fish', minutes: 60 })
  ok(light.willBe === '精神不错' || light.willBe === '有点累', `钓鱼掉得少（到「${light.willBe}」）`)
}

// ⑨ 掉得比涨得快（干活 vs 歇着）
{
  ok(DRAIN_PER_10MIN.work > 0, '干活会掉精力')
  ok(DRAIN_PER_10MIN.rest < 0, '歇着会回来')
  ok(DRAIN_PER_10MIN.sleep < DRAIN_PER_10MIN.rest, '睡觉回得比歇着快（说明书）')
  ok(DRAIN_PER_10MIN.walk > DRAIN_PER_10MIN.bike, '走路比骑车掉得多（说明书：走路骑车爬高干活掉得更快）')
}

// ⑩ 该歇了
{
  ok(shouldRest(mk('累了')).rest === true, '累了 → 该歇')
  ok(shouldRest(mk('很累')).rest === true, '很累 → 该歇')
  ok(shouldRest(mk('精神不错')).rest === false, '精神不错 → 不用歇')
}

// ⑪ 刻度不会越界
ok(levelFromScale(150) === '精力充沛', '超过 100 也按最高档')
ok(levelFromScale(-50) === '困得不行', '低于 0 也按最低档')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
