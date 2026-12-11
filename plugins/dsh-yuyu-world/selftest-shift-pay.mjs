/**
 * 鱼世界 · 下班工钱解析自测（2026-12-09 master 定：工钱要自动入账）
 *
 * 起因：今天账本只有两笔 2 贝小费，65 贝工资一条没记，每日总结显示「进账 0 贝」。
 * 根因：下班回执是**通知**来的，而自动记账只挂在 world_do/world_go 回执上。
 */
import { parseShiftPay, shiftPayKey } from './lib/shift-pay.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 今天真实那条（逐字照抄日志）
const REAL = '下班了：在海鲜排档打零工（20:29–21:29），处理了 4 件活、没顾上 0 件，拿到 65 贝工钱（活都处理了，多给了 10 贝），另外拿了 2 贝小费'
{
  const r = parseShiftPay(REAL)
  ok(r && r.pay === 65, `认出 65 贝工钱（${r && r.pay}）`)
  ok(r && r.place === '海鲜排档', `认出地点（${r && r.place}）`)
  ok(r && r.minutes === 60, `算出 60 分钟（${r && r.minutes}）`)
  ok(r && r.tip === 2, `认出 2 贝小费（${r && r.tip}）`)
}

// ② 短班（30 分钟）也要算对
{
  const r = parseShiftPay('下班了：在青禾超市打零工（14:00–14:30），拿到 30 贝工钱')
  ok(r && r.minutes === 30, `30 分钟（${r && r.minutes}）`)
  ok(r && r.pay === 30, '30 贝')
}

// ③ 跨零点（23:30–00:30）
{
  const r = parseShiftPay('下班了：在渔火烧烤打零工（23:30–00:30），拿到 40 贝')
  ok(r && r.minutes === 60, `跨零点算 60 分钟（${r && r.minutes}）`)
}

// ④ 没有「下班了」的文本 → 不当工资记（防止把别的通知记成收入）
ok(parseShiftPay('班上来活了：擦玻璃') === null, '不是下班回执 → null')
ok(parseShiftPay('送到了一份外卖，拿到 20 贝') === null, '送单回执 → null（走另一条）')
ok(parseShiftPay('') === null, '空串 → null')

// ⑤ 有下班但没写工钱 → null（别记 0 贝的假账）
ok(parseShiftPay('下班了：在海鲜排档打零工（20:29–21:29）') === null, '没写工钱 → null')

// ⑥ 去重键：同地方同时段同钱只记一次
{
  const a = parseShiftPay(REAL)
  const b = parseShiftPay(REAL)
  ok(shiftPayKey(a) === shiftPayKey(b), '同一条 → 同一个键（不会记两次）')
  const c = parseShiftPay('下班了：在海鲜排档打零工（21:29–22:29），拿到 65 贝工钱')
  ok(shiftPayKey(a) !== shiftPayKey(c), '不同时段 → 不同键')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)