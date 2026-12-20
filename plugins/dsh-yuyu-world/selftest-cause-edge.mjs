#!/usr/bin/env node
// 2026-12-17：抽边判据 + causeFor 检索顺序自测（v2.1 波 0 的验收脚本）
// 跑法：node selftest-cause-edge.mjs
import { causeEdgeFrom, causeFor } from './lib/causes.mjs'

let pass = 0
let fail = 0
const fails = []

function ok(cond, name, extra = '') {
  if (cond) { pass += 1; console.log(`  ok   ${name}`) }
  else { fail += 1; fails.push(name); console.log(`  FAIL ${name}${extra ? '  ' + extra : ''}`) }
}

console.log('[1] 抽边判据')
{
  const e = causeEdgeFrom('好的，你递过去。 —— 现在 20:06 · 在海鲜排档 · 在做：打零工（20:47 下班；处理了 3 件活，没顾上 0 件）')
  ok(e === null, '没顾上 0 件 → 不算超时（返回 null）', e ? `实际: ${e.result}` : '')
}
{
  const e = causeEdgeFrom('处理了 3 件活，没顾上 2 件')
  ok(!!e && /漏处理2件/.test(e.result) && !/没赶上时限/.test(e.result),
    '没顾上 2 件 → 记「漏处理2件」，不记超时', e ? `实际: ${e.result}` : '返回 null')
}
{
  const e = causeEdgeFrom('20:47 该下班，没赶上，倒扣 6 贝')
  ok(!!e && /没赶上时限/.test(e.result) && /扣 6 贝/.test(e.result),
    '真超时 + 倒扣 → 两个结果都记', e ? `实际: ${e.result}` : '返回 null')
}
{
  const e = causeEdgeFrom('没被扣钱，正常')
  ok(e === null, '没被扣钱 → 不算扣', e ? `实际: ${e.result}` : '')
}
{
  const e = causeEdgeFrom('白跑一趟，店关门了')
  ok(!!e && /白跑一趟/.test(e.result), '白跑 → 记「白跑一趟」', e ? `实际: ${e.result}` : '返回 null')
}
{
  let bad = null
  for (let i = 0; i < 50; i += 1) {
    const e = causeEdgeFrom(`好的，你递过去。 —— 现在 20:${String(i % 60).padStart(2, '0')} · 在海鲜排档 · 在做：打零工（20:47 下班；处理了 ${i} 件活，没顾上 0 件）`)
    if (e !== null) { bad = e; break }
  }
  ok(bad === null, 'world_now 句式批量 50 条 → 不产生假边', bad ? `误报: ${bad.result}` : '')
}

console.log('[2] causeFor 检索顺序')
{
  const r = causeFor('这单低单价，才 8 贝')
  ok(!!r && /15 贝/.test(String((r && r.advice) || '') + String((r && r.effect) || '')),
    '低单价 → 命中写死表（advice/effect 提到 15 贝）', r ? `实际: ${JSON.stringify(r).slice(0, 120)}` : '返回 null')
}
{
  const saved = process.env.YUYU_CAUSE_LEDGER
  delete process.env.YUYU_CAUSE_LEDGER
  const r = causeFor('一个完全不存在的库边文本 zzz-no-such-edge')
  ok(r === null || !/记忆库/.test(String((r && r.advice) || '')),
    '库兜底默认关：不会返回「记忆库旧边」', r ? `实际: ${JSON.stringify(r).slice(0, 120)}` : '')
  if (saved !== undefined) process.env.YUYU_CAUSE_LEDGER = saved
}

console.log('[3] 边字段')
{
  const e = causeEdgeFrom('20:47 该下班，没赶上，倒扣 6 贝', { place: '海鲜排档', action: 'task-3' })
  ok(!!e && e.place === '海鲜排档' && e.action === 'task-3', 'place / action 能写进边', e ? JSON.stringify(e).slice(0, 120) : '返回 null')
}

console.log('')
console.log(`selftest-cause-edge: ${pass} passed, ${fail} failed`)
if (fail) { console.log('失败项：' + fails.join(' / ')); process.exit(1) }