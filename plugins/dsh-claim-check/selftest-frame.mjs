import { checkFrame, countCandidates, FRAME_RULES } from './lib/frame.mjs'

let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

ok('候选计数：编号 3 个', countCandidates('1. A\n2. B\n3. C') === 3)
ok('候选计数：圈号 3 个', countCandidates('①甲 ②乙 ③丙') === 3)
ok('候选计数：没有候选', countCandidates('就一个办法') === 0)

const planQ = checkFrame({ userText: '这个怎么优化？', text: '我觉得可以这样：直接改代码就行，别的都不用管，因为现在这样已经能跑通了，先这么办。', toolCalls: [], hasTool: false })
ok('F1 问方案没列候选 → 报', planQ.some(x => x.id === 'F1'))
const planGood = checkFrame({ userText: '这个怎么优化？', text: '三条路：\n1. 方案甲\n2. 方案乙\n3. 方案丙\n淘汰丙因为太慢。', toolCalls: [], hasTool: false })
ok('F1 列了 3 个候选 → 不报', !planGood.some(x => x.id === 'F1'))

const doneNoTool = checkFrame({ userText: '改好了吗', text: '改好了，测试都过了。', toolCalls: [], hasTool: false })
ok('F4 说改好了但没调工具 → 报', doneNoTool.some(x => x.id === 'F4'))
const doneWithTool = checkFrame({ userText: '改好了吗', text: '改好了，测试都过了。', toolCalls: [{ name: 'pwsh' }], hasTool: true })
ok('F4 真调了工具 → 不报', !doneWithTool.some(x => x.id === 'F4'))

const retry = checkFrame({ userText: '继续', text: '我再试一次。', toolCalls: [{ name: 'pwsh' }], toolFails: { pwsh: 2 }, hasTool: true })
ok('F5 同工具失败两次还试 → 报', retry.some(x => x.id === 'F5'))
const retryOnce = checkFrame({ userText: '继续', text: '我再试一次。', toolCalls: [{ name: 'pwsh' }], toolFails: { pwsh: 1 }, hasTool: true })
ok('F5 只失败一次 → 不报', !retryOnce.some(x => x.id === 'F5'))

ok('规则表 ≥7 条', FRAME_RULES.length >= 7)
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
