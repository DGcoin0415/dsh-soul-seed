/** selftest-periodic.mjs —— 定期体检三条自测（不联网、假数据） */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scanSlimLog, scanToolGroups, scanContext, runOnce, formatReport, installPeriodic, PERIODIC_DEFAULTS } from './lib/periodic.mjs'

let pass = 0, fail = 0
const ok = (n, c, extra = '') => { if (c) { pass++; console.log('PASS ', n) } else { fail++; console.log('FAIL ', n, extra) } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'periodic-'))

// slim 日志：连续 0 条
const slim = path.join(tmp, 'slim.log')
fs.writeFileSync(slim, ['工具批次 → 归档 0 条 · 会话 a', '工具批次 → 归档 0 条 · 会话 b', '工具批次 → 归档 0 条 · 会话 c'].join('\n'), 'utf8')
const s1 = scanSlimLog(slim)
ok('读到归档条数', s1.ok && s1.counts.join(',') === '0,0,0', JSON.stringify(s1))

// 工具组闲置
const tg = path.join(tmp, 'tool-gate-stats.json')
fs.writeFileSync(tg, JSON.stringify({
  协作: { count: 231, lastUsedAt: Date.now() - 10 * 86400000, open: true },
  修图: { count: 0, open: true },
  旧组: { count: 5, lastUsedAt: Date.now() - 8 * 86400000, open: false },
}), 'utf8')
const t1 = scanToolGroups(tg, 3)
ok('闲置组抓到 2 个', t1.ok && t1.idle.length === 2, JSON.stringify(t1.idle))
ok('关掉的不算', !t1.idle.some((g) => g.name === '旧组'))

// 上下文
ok('上下文到线', scanContext(72, 70).nearLimit === true)
ok('上下文没到线', scanContext(30, 70).nearLimit === false)
ok('上下文读不到', scanContext(NaN).ok === false)

// 合一跑一次：该出 3 类提醒
const rep = runOnce({ slimLog: slim, toolGateStats: tg, pct: 75, zeroArchiveStreak: 3, idleGroupDays: 3 })
ok('三类都有', rep.items.length >= 3, JSON.stringify(rep.items))
ok('报出零归档', rep.alerts.some((a) => a.includes('0 条')))
ok('报出闲置组', rep.alerts.some((a) => a.includes('工具组')))
ok('报出上下文', rep.alerts.some((a) => a.includes('上下文')))
ok('报告文案可读', formatReport(rep).includes('体检'))

// 目录缺文件时不炸
const rep2 = runOnce({ slimLog: path.join(tmp, 'nope.log'), toolGateStats: path.join(tmp, 'nope.json'), pct: NaN })
ok('缺文件只记 errors', rep2.errors.length >= 3 && rep2.alerts.length === 0, JSON.stringify(rep2.errors))

// installPeriodic：能 tick、能 health、能 stop
let pushed = 0
const g = installPeriodic({}, { slimLog: slim, toolGateStats: tg, pct: 75, intervalMs: 600000, push: true, notify: () => { pushed++ } })
g.runOnce()
ok('tick 推了一次', pushed === 1, String(pushed))
g.runOnce()
ok('同一天不重复推', pushed === 1, String(pushed))
ok('health 可用', g.health().ok === true)
g.stop()

// 默认不推（只写日志）
let quiet = 0
const g2 = installPeriodic({}, { slimLog: slim, toolGateStats: tg, pct: 75, intervalMs: 600000, notify: () => { quiet++ } })
g2.runOnce()
ok('默认不往手机上推', quiet === 0, String(quiet))
g2.stop()

ok('缺省值齐', PERIODIC_DEFAULTS.intervalMs > 0 && Array.isArray(PERIODIC_DEFAULTS.quietHours))
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
