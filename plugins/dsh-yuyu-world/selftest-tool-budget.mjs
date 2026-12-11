import { noteCall, callCount, budgetHint, resetCalls } from './lib/tool-budget.mjs'

let pass = 0
let fail = 0
const ok = (c, n) => { if (c) pass++; else { fail++; console.log('FAIL ' + n) } }

resetCalls()
ok(callCount() === 0, '初始 0 次')
ok(budgetHint(0) === '', '没调用 → 不提示')

noteCall(); noteCall()
ok(callCount() === 2, '记了 2 次')
ok(budgetHint() === '', '2 次以内不提示（正常需要两步）')

noteCall()
ok(callCount() === 3, '第 3 次')
ok(/第 3 次/.test(budgetHint()), '第 3 次开始提示')
ok(/合并/.test(budgetHint()), '提示里要说合并')

noteCall(); noteCall(); noteCall()
ok(callCount() === 6, '到 6 次')
ok(/6 次/.test(budgetHint()) && /⚠/.test(budgetHint()), '6 次起口气更重')

// 窗口过期后清零
resetCalls()
const base = Date.now() - 10 * 60 * 1000
noteCall(base); noteCall(base + 1000)
ok(callCount() === 0, '10 分钟前的调用算过期，不计')

// 混合：一条老的、两条新的
resetCalls()
noteCall(base)
noteCall(); noteCall()
ok(callCount() === 2, '老的过期、新的留着')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
