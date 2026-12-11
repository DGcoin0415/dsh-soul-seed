import { remainMinutesOf, busyBlock } from './lib/inprogress.mjs'

// 21:58 那次实录：文本写「21:58 结束」，真实时间 21:57 → 应该拦（还有 1 分钟，快吃完了）
// 真实时间 22:00（已经过了）→ 应该放行（吃完了，走）
const TEXT = '12-09 周三 21:57 · 晴 0°C\n你在：海鲜排档\n在做：点一份烧烤（21:58 结束）\n身体：没感到饿'

const T_BEFORE = Date.parse('2026-12-09T21:57:00+08:00')
const T_AFTER = Date.parse('2026-12-09T22:00:00+08:00')

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

ok(remainMinutesOf(TEXT, T_BEFORE) === 1, '21:57 → 还剩 1 分钟')
ok(remainMinutesOf(TEXT, T_AFTER) === 0, '22:00 → 已经到点（0）')

// 还没到：剩 1 分钟，吃过大半 → 等它吃完（拦）
{
  const b = busyBlock({ nowText: TEXT, toolName: 'world_go', now: T_BEFORE, lastNowAt: T_BEFORE })
  ok(b.blocked === true, '还剩 1 分钟 → 等吃完再走（拦）')
  ok(/还剩 1 分钟/.test(b.message), `提示还剩 1 分钟（${b.message}）`)
}

// 已经过了：吃完了 → 放行（这就是 21:58 卡住的那个 bug）
{
  const b = busyBlock({ nowText: TEXT, toolName: 'world_go', now: T_AFTER, lastNowAt: T_AFTER })
  ok(b.blocked === false, '已经过点 → 放行（21:58 卡住的 bug）')
}

// 快照旧了（10 分钟）→ 不能拿旧快照拦
{
  const b = busyBlock({ nowText: TEXT, toolName: 'world_go', now: T_AFTER, lastNowAt: T_BEFORE - 10 * 60_000 })
  ok(b.blocked === false, '快照超过 3 分钟 → 不拿它拦')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)