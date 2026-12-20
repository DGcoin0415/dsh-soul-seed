// 后续承诺自测（2026-12-16）：抽时间 + 落账 + 到时提醒 + 标完成 + 过期
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  extractFollowups,
  addFollowups,
  dueFollowups,
  markDone,
  expireFollowups,
  renderDueLines,
  loadFollowups,
  saveFollowups,
} from './lib/followups.mjs'
import { renderFactSheet } from './lib/facts.mjs'

let pass = 0, fail = 0
function check(name, cond) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name) }
}

const dir = mkdtempSync(join(tmpdir(), 'followups-test-'))
const file = join(dir, 'followups.json')
// 固定 now：2026-12-16 10:04 本地时间
const now = new Date(2026, 11, 16, 10, 4, 0).getTime()
const hm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

try {
  // ① 绝对时间 + 「到点咱接着…」结合上文
  const a = extractFollowups('10:15 结束。到点咱接着钓，先撒窝料再甩竿', now)
  check('① 抽出 1 条', a.length === 1)
  check('① at=10:15', a.length === 1 && hm(a[0].at) === '10:15')
  check('① action 是承诺那句', a.length === 1 && a[0].text.includes('接着钓') && a[0].text.includes('撒窝料'))
  check('① 绝对时间不标 fuzzy', a.length === 1 && a[0].fuzzy === false)
  // ② 相对时间：模糊兜底 15 分钟 + fuzzy；可算的一小时不算 fuzzy
  const b = extractFollowups('过会儿咱去把衣服收了', now)
  check('② 模糊相对时间兜底 15 分钟', b.length === 1 && b[0].at === now + 15 * 60 * 1000 && b[0].fuzzy === true)
  const c = extractFollowups('一小时后咱去收衣服', now)
  check('② 一小时可算', c.length === 1 && c[0].at === now + 60 * 60 * 1000 && c[0].fuzzy === false)
  // 顺带：14:00 去… 这类无承诺词也能抽
  const d = extractFollowups('下午 14:00 去菜地浇水', now)
  check('② 14:00 去… 能抽', d.length === 1 && hm(d[0].at) === '14:00' && d[0].text.includes('去菜地'))
  // 过去的事不抽
  const e = extractFollowups('昨天 10:15 去钓鱼了', now)
  check('② 过去的事不抽', e.length === 0)

  // ③ 去重
  const add1 = addFollowups(a, { file, now, sessionId: 's1' })
  const add2 = addFollowups(a, { file, now, sessionId: 's1' })
  check('③ 第一次写入 1 条', add1.length === 1 && add1[0].status === 'pending')
  check('③ 同 at+text 不重复写', add2.length === 0 && loadFollowups(file).length === 1)

  // ④ 到期出现在 factSheet
  const sheet = renderFactSheet({
    now: now + 11 * 60 * 1000,
    startedAt: now,
    plugins: { total: 0, stale: [] },
    items: [],
    stateDir: dir,
    followupsFile: file,
  })
  // 2026-12-20 修：'接着钓' 被 isActionPromise 判为动作承诺，标题是【到点·现在就得动手】（要真调工具），旧断言只认「你说过的后续」已过期
  check('④ 到期出现在事实表', sheet.includes('【到点·现在就得动手】') && sheet.includes('10:15') && sheet.includes('接着钓'))
  check('④ 事实表带完成提示', sheet.includes('followup_done'))
  // 没到点不提醒
  const sheetEarly = renderFactSheet({
    now,
    startedAt: now,
    plugins: { total: 0, stale: [] },
    items: [],
    stateDir: dir,
    followupsFile: file,
  })
  check('④ 没到点不提醒', !sheetEarly.includes('你说过的后续'))
  check('④ dueFollowups 命中 1 条', dueFollowups(now + 11 * 60 * 1000, { file }).length === 1)

  // ⑤ 标 done 不再出
  const id = add1[0].id
  check('⑤ markDone 成功', markDone(id, { file, now }) === true)
  const linesAfterDone = renderDueLines(now + 11 * 60 * 1000, { file })
  check('⑤ 标 done 后事实表不再出', linesAfterDone.length === 0)
  check('⑤ dueFollowups 不再出', dueFollowups(now + 11 * 60 * 1000, { file }).length === 0)

  // ⑥ 过期自动清（超 at 2 小时未做标 expired）
  const oldAt = now - 3 * 60 * 60 * 1000
  saveFollowups([{
    id: 'fu-old', at: oldAt, text: '去收衣服', quote: '回头咱去收衣服', status: 'pending', sessionId: 's1', fuzzy: false,
  }], file)
  const nExpired = expireFollowups({ file, now })
  const oldRow = loadFollowups(file)[0]
  check('⑥ 超 2 小时自动标 expired', nExpired === 1 && oldRow.status === 'expired')
  check('⑥ 过期后不出现在到时提醒', dueFollowups(now, { file }).length === 0 && renderDueLines(now, { file }).length === 0)
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
