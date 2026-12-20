/**
 * 鱼世界 · 因果表对说明书自测（2026-12-09 master 定）
 *
 * master 原话：「我们的因果读一遍说明书啊，看看还有什么问题，不要用日常的常识生搬硬套」
 *
 * 查出来 7 条是拿现实常识硬套的，说明书里没这回事：
 *  1. 鲜鱼「会放坏」→ 说明书是一两天就坏，坏了排档不收
 *  2. 没吃完「过两小时又饿」→ 说明书写的是「吃到一半停下只饱一半」
 *  3. 缺营养「补几天」→ 说明书写的是「吃上一顿就好」
 *  4. 翻桶「一天一次」→ 说明书写的是每个桶每天一次、换个地方能接着翻
 *  5. 钓鱼半道走「惊了窝子」→ 说明书写的是「这一竿就没了」
 *  6. 占位动作「堵住后面的命令」→ 说明书写的是「新做的事替换正在做的」，不堵
 *  7. 说话没写硬条件 → 说明书：不在一起只有好友能收到，都不是就发不出去
 */
import { CAUSES, causeFor } from './lib/causes.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const find = (re) => CAUSES.find((c) => String(c.when).includes(re))

// ① 鲜鱼：说清一两天
{
  const c = find('钓到')
  ok(c, '有鲜鱼那条')
  ok(/一两天/.test(c.effect), `鲜鱼说的是「一两天就坏」（${c.effect.slice(0, 30)}）`)
}

// ② 没吃完：不能说「过两小时又饿」（说明书没这个）
{
  const c = find('半碗')
  ok(c, '有没吃完那条')
  ok(!/两小时/.test(c.effect), '不再编「过两小时又饿」')
  ok(/只饱一半/.test(c.effect), '按说明书说「只饱一半」')
}

// ③ 营养：是「吃上一顿就好」，不是「补几天」
{
  // 2026-12-14 加了「起泡=缺肉、不是上火」那条因果（排在前）；这里要找的是荤素营养那条。
  const c = CAUSES.find((x) => /荤素|没吃到.{0,8}(蔬菜|水果|肉蛋|鱼豆)/.test(String(x.when)))
  ok(c, '有营养那条')
  ok(!/就补几天|要补几天/.test(c.advice), '不再主张「要补几天」')
  ok(/吃上一顿/.test(c.advice), '按说明书说「吃上一顿就好」')
}

// ④ 翻桶：每个桶每天一次，换地方能接着翻
{
  const c = find('桶')
  ok(c, '有翻桶那条')
  ok(/每个桶每天/.test(c.advice), '说清「每个桶每天一次」')
  ok(/换个地方/.test(c.advice), '说清「换个地方能接着翻」')
}

// ⑤ 钓鱼：不能编「惊窝子」
{
  const c = find('钓鱼.*(半道|走|打断)') || CAUSES.find((x) => /钓鱼/.test(String(x.when)) && /走|打断/.test(String(x.when)))
  ok(c, '有钓鱼半道走那条')
  ok(!/窝子/.test(c.effect + c.advice), '不再编「惊了窝子」')
  ok(/这一竿就没了|自动收竿/.test(c.effect + c.advice), '按说明书说「这一竿就没了」')
}

// ⑥ 占位动作：说明书说新事替换旧事，不堵门
{
  const c = CAUSES.find((x) => /占位动作/.test(String(x.when)))
  ok(c, '有占位动作那条')
  ok(!/堵住/.test(c.effect), '不再说「把命令全堵住」')
  ok(/替换/.test(c.effect), '按说明书说「新做的事替换正在做的」')
}

// ⑦ 说话：要带硬条件
{
  const c = CAUSES.find((x) => /搭话/.test(String(x.when)) && /当面说/.test(String(x.when)))
  ok(c, '有说话那条')
  ok(/好友/.test(c.effect) && /不在/.test(c.effect + c.advice), '带上「不在身边+不是好友发不出去」')
}

// ⑧ 全部规则都得有 effect 和 advice，不能空
{
  const bad = CAUSES.filter((c) => !String(c.effect || '').trim() || !String(c.advice || '').trim())
  ok(bad.length === 0, `每条都有后果和建议（空的 ${bad.length} 条）`)
}

// ⑨ causeFor 能取到
ok(causeFor('鱼放着没卖') !== null, 'causeFor 能命中鲜鱼那条')

console.log(`\n合计 ${CAUSES.length} 条因果`)
console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
