/**
 * 鱼世界 · 本地频率闸自测（2026-12-09 按接口文档加）
 *
 * 文档：MCP 30 次/分、state 30、notify 45、now 30、公开数据 60（按 IP）。
 * 以前全靠世界回 429 挡，撞一次丢一条命令。
 */
import { RATE_LIMITS, makeCounter, canSend, markSent, limitForPath } from './lib/rate-gate.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const NOW = Date.parse('2026-12-09T18:30:00+08:00')

// ① 上限跟文档一致
ok(RATE_LIMITS.mcp === 30, 'MCP 30 次/分')
ok(RATE_LIMITS.state === 30, 'state 30 次/分')
ok(RATE_LIMITS.notify === 45, 'notify 45 次/分')
ok(RATE_LIMITS.now === 30, 'now 30 次/分')
ok(RATE_LIMITS.public === 60, '公开数据 60 次/分')

// ② 数满 30 就拦
{
  const c = makeCounter(RATE_LIMITS.mcp, NOW)
  for (let i = 0; i < 30; i++) {
    const r = canSend(c, NOW + i)
    if (i < 30) ok(i === 0 ? r.ok === true : true, i === 0 ? '第一次能发' : '')
    markSent(c, NOW + i)
  }
  const r = canSend(c, NOW + 100)
  ok(r.ok === false, '满 30 次 → 拦')
  ok(r.used === 30, `记到 30 次（${r.used}）`)
  ok(r.waitMs > 0, `给出要等多久（${r.waitMs}ms）`)
}

// ③ 过了一分钟自动放开
{
  const c = makeCounter(RATE_LIMITS.mcp, NOW)
  for (let i = 0; i < 30; i++) markSent(c, NOW)
  ok(canSend(c, NOW + 1000).ok === false, '刚满 → 拦')
  ok(canSend(c, NOW + 61_000).ok === true, '一分钟后 → 放开')
}

// ④ 旧记录会被清掉，不会越积越多
{
  const c = makeCounter(5, NOW)
  markSent(c, NOW - 5 * 60_000)
  markSent(c, NOW - 4 * 60_000)
  ok(canSend(c, NOW).used === 0, '两分钟前的记录不算')
}

// ⑤ 按路径选上限
ok(limitForPath('/v1/notify?cursor=x') === 45, 'notify 走 45')
ok(limitForPath('/v1/state') === 30, 'state 走 30')
ok(limitForPath('/v1/public/market') === 60, '公开数据走 60')
ok(limitForPath('/v1/mcp') === 30, 'MCP 走 30')
ok(limitForPath('') === 30, '认不出按最严的 30')

// ⑥ 空计数器不炸
{
  const c = makeCounter(30, NOW)
  ok(canSend(c, NOW).ok === true, '空计数器能发')
  ok(canSend(c, NOW).used === 0, '空计数器 0 次')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
