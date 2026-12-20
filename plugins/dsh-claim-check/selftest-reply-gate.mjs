// 回话闸自测（2026-12-16）：pass/fail 计数，末尾 fail 退出码 1
import { checkReply, extractQuestion, splitQuestions } from './lib/reply-gate.mjs'

let pass = 0, fail = 0
function check(name, cond) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name) }
}

// 1 判断类先给结论 → 通过
check('R2 判断类先给结论', checkReply('要不要现在翻身？', '要，等验完就翻。').length === 0)
// 2 判断类没结论 → 抓
check('R2 判断类没结论被抓', checkReply('要不要现在翻身？', '咱们刚查了日志，有个插件版本旧了，回头看看。').some((x) => x.id === 'R2'))
// 3 空话 → 抓
check('R1 空话被抓', checkReply('这个同步开关在哪关？', '好了').some((x) => x.id === 'R1'))
// 4 多问点没答到 → 抓
check('R3 多问点漏答被抓', checkReply('电还有多少？车在哪？外卖跑了几单？', '外卖跑了 0 单，其他没查。').some((x) => x.id === 'R3'))
// 5 多问点都答 → 通过
check('R3 多问点都答通过', checkReply('电还有多少？车在哪？', '电还有 56%，车在楼下充电。').length === 0)
// 6 引用里的问句当主问题
const q = extractQuestion('<dsh_im_reply_to>{"content":"论文查到了几篇确实能用的"}</dsh_im_reply_to>\n真能有说的效果？')
check('引用无问句时用外面的话', q.main === '真能有说的效果？')
const q2 = extractQuestion('<dsh_im_reply_to>{"content":"那要不要先问清？"}</dsh_im_reply_to>\n你说吧')
check('引用里有问句时用引用', q2.main.startsWith('那要不要先问清'))
// 7 答非所问 → 抓
check('R4 答非所问被抓', checkReply('图片里两个机器人在线吗？', '今天天气不错，适合出去钓鱼。').some((x) => x.id === 'R4'))
// 8 拆问点
check('拆 3 个问点', splitQuestions('电还有多少？车在哪？外卖跑了几单？').length === 3)

// R5 光说不练：承诺了后续动作但本轮没落账
check('R5 说了后续没落账被抓', checkReply('现在几点？', '到点咱接着钓，先撒窝料再甩竿。').some((x) => x.id === 'R5'))
check('R5 有落账工具不误报', !checkReply('现在几点？', '到点咱接着钓，已经记进 track 了。', [{ name: 'track' }]).some((x) => x.id === 'R5'))
check('R5 普通回答不误报', !checkReply('图里两个机器人在线吗？', '在线，两个都运行正常。').some((x) => x.id === 'R5'))

// R6 根因/看面类回答只引一处依据被抓
check('R6 只看一处依据被抓', checkReply('什么问题？', '是地点台账挡住了，那个 id 不在表里。').some((x) => x.id === 'R6'))
check('R6 两处依据通过', !checkReply('什么问题？', '日志里地点 id 闸说 songyuan-office 不在表里；代码里 guard.mjs 的重复出行又把它去重了。').some((x) => x.id === 'R6'))
check('R6 明说只查一处不误报', !checkReply('什么问题？', '只查了日志，没核别的：是地点台账挡的。').some((x) => x.id === 'R6'))

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
