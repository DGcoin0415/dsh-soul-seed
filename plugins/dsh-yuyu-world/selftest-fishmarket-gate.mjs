// 2026-12-14 自测：鱼市闸只管卖鱼，不许拦卖菜。
// 事故背景：08:12 在菜园 world_do sell-1（卖 1 号畦的大白菜）被鱼市闸当成卖鱼拦下，
// 报「先去强盛鱼市卖」，命令被拒后还触发了 3 次跟进重试。
// 判定已抽成 mcp-call.mjs 的纯函数 isFishSale()，这里逐条钉死。
import { isFishSale } from './lib/mcp-call.mjs'

let pass = 0
let fail = 0
function eq(actual, expect, name) {
  if (actual === expect) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}：期望 ${expect}，实际 ${actual}`) }
}

console.log('鱼市闸判定 isFishSale()：')

// —— 卖菜：纯数字畦号，绝不能被拦 ——
eq(isFishSale('sell-1'), false, 'sell-1（1 号畦白菜）不是卖鱼')
eq(isFishSale('sell-2'), false, 'sell-2（2 号畦白菜）不是卖鱼')
eq(isFishSale('sell-12'), false, 'sell-12（两位数畦号）不是卖鱼')

// —— 卖鱼：非数字 id，要拦 ——
eq(isFishSale('sell-鲫鱼'), true, 'sell-鲫鱼 是卖鱼')
eq(isFishSale('sell-carp'), true, 'sell-carp 是卖鱼')
eq(isFishSale('sell-crucian'), true, 'sell-crucian 是卖鱼')
eq(isFishSale('sell-小黄鱼'), true, 'sell-小黄鱼 是卖鱼')

// —— 不是卖东西的，一律不管 ——
eq(isFishSale('water'), false, 'water 不是卖鱼')
eq(isFishSale('pick-1'), false, 'pick-1（收菜）不是卖鱼')
eq(isFishSale(''), false, '空 id 不是卖鱼')
eq(isFishSale(null), false, 'null 不是卖鱼')

console.log('')
console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
