/**
 * selftest-memguard.mjs —— 记忆页守卫生自测（不联网、不碰真 shared）
 * 跑：node selftest-memguard.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runOnce, formatReport, installMemGuard, MEMGUARD_DEFAULTS } from './lib/memguard.mjs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS ', name) } else { fail++; console.log('FAIL ', name, extra) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memguard-'))
const shared = path.join(tmp, 'shared')
fs.mkdirSync(shared, { recursive: true })

// 1) 小页：不喊、不切
fs.writeFileSync(path.join(shared, '正常页.md'), 'x'.repeat(1000), 'utf8')
let r = runOnce(shared, { warnBytes: 10 * 1024, rotateBytes: 10 * 1024, keepLines: 5 })
ok('小页不报警', r.big.length === 0 && r.rotated.length === 0, JSON.stringify(r))
ok('扫到 1 页', r.scanned === 1, String(r.scanned))

// 2) 大页（非日志）：只喊不切
fs.writeFileSync(path.join(shared, '大页.md'), 'y'.repeat(30 * 1024), 'utf8')
r = runOnce(shared, { warnBytes: 10 * 1024, rotateBytes: 10 * 1024, keepLines: 5 })
ok('大页进偏大名单', r.big.some((b) => b.name === '大页.md'), JSON.stringify(r.big))
ok('大页不被切档', !r.rotated.some((x) => x.name === '大页.md'))

// 3) 大日志：切档，原文件留尾巴 + 指针，归档里有全文
const logName = '折叠.md'
const bigLog = Array.from({ length: 300 }, (_, i) => `第${i + 1}行 这是一条比较长的日志内容用来把体积撑起来`).join('\n')
fs.writeFileSync(path.join(shared, logName), bigLog, 'utf8')
r = runOnce(shared, { warnBytes: 800, rotateBytes: 1000, keepLines: 5 })
const rot = r.rotated.find((x) => x.name === logName)
ok('大日志被切档', Boolean(rot), JSON.stringify(r.rotated))
ok('归档文件存在', rot ? fs.existsSync(rot.to) : false)
ok('归档含开头那行', rot ? fs.readFileSync(rot.to, 'utf8').includes('第1行') : false)
const after = fs.readFileSync(path.join(shared, logName), 'utf8')
ok('原文件留了指针', after.includes('旧内容已并进'))
ok('原文件只剩尾巴', after.includes('第300行') && !after.includes('第1行\n'))
ok('原文件变短', after.length < bigLog.length, `${after.length} vs ${bigLog.length}`)
ok('日志不再进偏大名单', !r.big.some((b) => b.name === logName))

// 4) 报告文案
ok('报告有内容', formatReport({ scanned: 2, big: [], rotated: [], errors: [] }).includes('扫了 2 页'))
ok('报告会写异常', formatReport({ scanned: 1, big: [{ name: 'a.md', bytes: 2048 }], rotated: [], errors: [] }).includes('偏大'))

// 5) installMemGuard：给不存在的目录也不崩，health 可用
const g = installMemGuard({}, { sharedDir: path.join(tmp, 'nope'), intervalMs: 60000, logFile: path.join(tmp, 'g.log') })
g.tick()
const h = g.health()
ok('缺目录不炸', h.ok === true, JSON.stringify(h))
g.stop()

// 6) 缺省值齐
ok('缺省有 logs 名单', Array.isArray(MEMGUARD_DEFAULTS.logs) && MEMGUARD_DEFAULTS.logs.includes('折叠.md'))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
