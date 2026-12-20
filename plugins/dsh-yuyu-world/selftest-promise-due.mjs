// 自测：答应的事提醒（2026-12-13 master 抓「三天后的书怎么天天催」）
// 根因：due 是日期时被拿去跟「21:13」这种时间字符串比，字符串比较下恒成立。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dueFromRows } from './lib/promise-due.mjs'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }

const bj = (ms) => new Date(ms + 8 * 3600e3)
const now = Date.now()
const d = bj(now)
const today = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
const tomorrow = new Date(bj(now).getTime() + 86400e3)
const tomorrowStr = `${tomorrow.getUTCFullYear()}-${String(tomorrow.getUTCMonth() + 1).padStart(2, '0')}-${String(tomorrow.getUTCDate()).padStart(2, '0')}`

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promise-due-'))
const file = path.join(dir, 'promises.jsonl')
const rows = [
  { id: 'future-date', who: 'master', what: '去书店买书', day: today, due: tomorrowStr },
  { id: 'today-date', who: 'master', what: '今天该办的', day: today, due: today },
  { id: 'today-time-past', who: 'master', what: '六点的事', day: today, due: '00:01' },
  { id: 'today-time-future', who: 'master', what: '深夜的事', day: today, due: '23:59' },
  { id: 'done-one', who: 'master', what: '已经办完', day: today, due: today, done: true },
]
fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
// 直接喂纯函数（不走磁盘：磁盘那条会优先读 ~/.dsh/yuyu/promises.jsonl 的真数据）
const got = dueFromRows(rows, { now: `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`, today })
const ids = got.map((x) => x.id)

ok(!ids.includes('future-date'), '三天后的书（due 是未来日期）不再被催')
ok(ids.includes('today-date'), '今天到期的（due=今天）照常提醒')
ok(ids.includes('today-time-past'), '今天的已过时间点照常提醒')
ok(!ids.includes('today-time-future') || (bj(now).getUTCHours() === 23 && bj(now).getUTCMinutes() >= 59), '今天还没到的时间点不提前催')
ok(!ids.includes('done-one'), '办完的不提醒')

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
