// 2026-12-14 自测：身体文本必须按游戏口径解读，不许用现实常识。
// 事故背景：08:52 看到「嘴里起了个泡」说成「上火」，master 纠「游戏内是营养不均衡」。
// 判定在 lib/body-read.mjs，这里逐条钉死。
import { explainBody, bodyHasIssue } from './lib/body-read.mjs'

let pass = 0
let fail = 0
function eq(actual, expect, name) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expect)
  if (a === e) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}：期望 ${e}，实际 ${a}`) }
}

console.log('身体解读 explainBody()：')

// —— 事故原文：这条绝不能再说成「上火」，也不能说成「缺蔬菜水果」——
const r1 = explainBody('没感到饿 · 精力充沛 · 体感正合适（屋里 22°C） · 嘴里起了个泡')
eq(r1 && r1.cause, '缺肉（营养不均衡）', '「嘴里起了个泡」= 缺肉（不是上火、也不是缺菜）')
eq(/多吃肉|吃点肉/.test(r1 && r1.fix), true, '补法要指向「多吃肉」（2026-11-28 master 定）')
eq(/不用吃药/.test(r1 && r1.fix), true, '补法要说明不用吃药，吃一顿就好')

// —— 别的身体异常也照说明书口径 ——
eq((explainBody('有点冷，打了个喷嚏') || {}).cause, '冷着了（着凉前兆）', '打喷嚏 = 冷着了')
eq((explainBody('感冒（轻）') || {}).cause, '着凉', '感冒 = 着凉')
eq((explainBody('肠胃不适') || {}).cause, '吃撑了还接着吃', '肠胃不适 = 吃撑了')
eq((explainBody('累病了') || {}).cause, '累到见底还撑着不睡', '累病 = 累到见底还撑着')

// —— 正常的身体行不该报异常 ——
eq(explainBody('没感到饿 · 精力充沛 · 体感正合适'), null, '正常的身体行不报异常')
eq(bodyHasIssue('没感到饿 · 精力充沛'), false, 'bodyHasIssue 对正常行返回 false')
eq(bodyHasIssue('嘴里起了个泡'), true, 'bodyHasIssue 对异常行返回 true')

// —— 空输入不炸 ——
eq(explainBody(''), null, '空字符串返回 null')
eq(explainBody(null), null, 'null 返回 null')

console.log('')
console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
