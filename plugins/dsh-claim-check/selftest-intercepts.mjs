import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createIntercepts, loadRules, rulesSummary, fanShenApproved, evaluateAction, recordActionResult, recordThought } from './lib/intercepts.mjs'

let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

const file = path.join(os.tmpdir(), `cc-intercepts-${Date.now()}.json`)
const rules = loadRules(file)
ok('默认规则落盘', fs.existsSync(file))
ok('规则 15 条（含 8 条防环 + 看面闸）', rules.length === 15)
const ic = createIntercepts(file)
const exec = (name, args, sid = 's1') => ({ name, args, agent: { session: { id: sid } } })
const denyOf = async (e) => { const r = await ic.onPreExecute(e, () => 'NEXT'); return r === 'NEXT' ? '' : (r?.reason || '') }

ok('危险删除命令被拦', (await denyOf(exec('pwsh', { command: 'Remove-Item -Recurse C:\\Windows' }))).includes('I3'))
ok('普通命令放行', (await denyOf(exec('pwsh', { command: 'Get-ChildItem' }))) === '')
ok('外发带余额被拦', (await denyOf(exec('notify', { action: 'push', text: '现在余额还有 100 元' }))).includes('I5'))
ok('外发普通消息放行', (await denyOf(exec('notify', { action: 'push', text: '班活办完了' }))) === '')
ok('PowerShell 改写中文共享 md 被拦', (await denyOf(exec('pwsh', { command: 'Set-Content -Path shared\\现在.md -Value x' }))).includes('I6'))
ok('没点头翻身被拦', !fanShenApproved() && (await denyOf(exec('pwsh', { command: 'powershell -File fanshen.ps1' }))).includes('I4'))
ok('同一句命令里先写点头再跑 fanshen 不误拦', !fanShenApproved() && !(await denyOf(exec('pwsh', { command: "node tmp-approve.mjs; powershell -File fanshen.ps1; # restart-approved.json" }, 's4'))).includes('I4'))

const c1 = exec('pwsh', { command: 'node check.mjs' }, 's2')
ic.onPostExecute(c1, '失败：error', () => {})
ic.onPostExecute(c1, '失败：error', () => {})
ok('同一命令失败两次再试被拦', (await denyOf(c1)).includes('I1'))
const c2 = exec('pwsh', { command: 'node ok.mjs' }, 's2')
ic.onPostExecute(c2, 'ok', () => {})
ic.onPostExecute(c2, '失败：error', () => {})
ok('只失败一次放行', (await denyOf(c2)) === '')

// 防空转：同一文件没改动（mtime/size 不变）读到第 3 次就拦；文件改过之后重新计数
const real = path.join(os.tmpdir(), `cc-spin-${Date.now()}.txt`)
fs.writeFileSync(real, 'v1', 'utf8')
const r1 = exec('read', { file_path: real }, 's3')
for (let i = 0; i < 2; i++) ic.onPostExecute(r1, 'ok', () => {})
ok('读第 3 次前放行', (await denyOf(r1)) === '')
ic.onPostExecute(r1, 'ok', () => {})
ok('同一文件没改动读第 3 次被拦', (await denyOf(r1)).includes('I2'))
fs.writeFileSync(real, 'v2', 'utf8')
ic.onPostExecute(r1, 'ok', () => {})
ok('文件改过之后再读重新计数放行', (await denyOf(r1)) === '')
fs.unlinkSync(real)

ok('事实表摘要含拦截库', rulesSummary(file).includes('I1'))

// ==== 通用闸：非 shell 工具（world_go/world_do/...）也走同一套规则 ====
const toolFile = path.join(os.tmpdir(), `cc-tool-${Date.now()}.json`)
fs.writeFileSync(toolFile, JSON.stringify({ version: 1, rulesVersion: 2, rules: [
  { id: 'T1', level: 'P0', title: 'world_go 禁地', check: 'tool-regex', regex: 'world_go.*forbidden', message: '不能去 forbidden', enabled: true },
] }), 'utf8')
const vgo = evaluateAction({ tool: 'world_go', args: { place: 'forbidden-place' }, sid: 'u1', file: toolFile })
ok('world_go 参数命中 tool-regex 被拦', vgo.deny && String(vgo.reason).includes('T1'))
const vgo2 = evaluateAction({ tool: 'world_go', args: { place: 'home' }, sid: 'u1', file: toolFile })
ok('world_go 普通地点放行', !vgo2.deny)

// repeat-failed 对非 shell 工具也计数
recordActionResult({ tool: 'world_do', args: { id: 'buy-test' }, sid: 'u2', failed: true })
recordActionResult({ tool: 'world_do', args: { id: 'buy-test' }, sid: 'u2', failed: true })
const vf = evaluateAction({ tool: 'world_do', args: { id: 'buy-test' }, sid: 'u2', file: toolFile })
ok('repeat-failed 对非 shell 工具也计数（world_do 失败两次再试被拦）', vf.deny && String(vf.reason).includes('I1'))

// ==== 防环规则 ====
// I7：同一工具+同参数短时间重复 N 次（即使没失败）
let i7denied = null, i7warned = false
for (let i = 0; i < 8; i++) {
  const r = evaluateAction({ tool: 'world_go', args: { place: 'loop-place' }, sid: 'u3', file })
  if (r.warn && String(r.reason).includes('I7')) i7warned = true
  if (r.deny) { i7denied = r; break }
  if (i === 0) ok('I7 首次放行', !r.deny)
}
ok('I7 同一动作重复到第 5 次先软提醒', i7warned)
ok('I7 同一动作重复到第 6 次硬拦（没失败也算环）', i7denied && String(i7denied.reason).includes('I7'))

// I8：A→B→A→B 交替循环
const altDeny = [
  evaluateAction({ tool: 'world_go', args: { place: 'a' }, sid: 'u4', file }),
  evaluateAction({ tool: 'world_go', args: { place: 'b' }, sid: 'u4', file }),
  evaluateAction({ tool: 'world_go', args: { place: 'a' }, sid: 'u4', file }),
  evaluateAction({ tool: 'world_go', args: { place: 'b' }, sid: 'u4', file }),
]
ok('I8 A→B→A 前三次放行', altDeny.slice(0, 3).every((r) => !r.deny))
ok('I8 A→B→A→B 来回打转被拦', altDeny[3].deny && String(altDeny[3].reason).includes('I8'))

// I12：子代理/定时重复触发
const subArgs = { description: 'x', prompt: 'do same thing' }
const sub1 = evaluateAction({ tool: 'subagent', args: subArgs, sid: 'u5', file })
const sub2 = evaluateAction({ tool: 'subagent', args: subArgs, sid: 'u5', file })
const sub3 = evaluateAction({ tool: 'subagent', args: subArgs, sid: 'u5', file })
const sub4 = evaluateAction({ tool: 'subagent', args: subArgs, sid: 'u5', file })
ok('I12 同一子代理前两次放行', !sub1.deny && !sub2.deny)
ok('I12 同一子代理重复触发先软提醒再拦', Boolean(sub3.warn) && String(sub3.reason).includes('I12') && sub4.deny && String(sub4.reason).includes('I12'))

// I9：同一文件反复改（换内容=换参数，不触发 I7）
const spinFile2 = path.join(os.tmpdir(), `cc-spin2-${Date.now()}.txt`)
let i9denied = null
for (let i = 0; i < 9; i++) {
  const r = evaluateAction({ tool: 'write', args: { file_path: spinFile2, content: 'v' + i }, sid: 'u6', file })
  if (r.deny) { i9denied = r; break }
}
ok('I9 同一文件两分钟改到第 6 次被拦', i9denied && String(i9denied.reason).includes('I9'))

// I10：同一文件改了又改回 A→B→A
const flipFile = path.join(os.tmpdir(), `cc-flip-${Date.now()}.txt`)
const doWrite = (content) => {
  const r = evaluateAction({ tool: 'write', args: { file_path: flipFile, content }, sid: 'u7', file })
  if (r.deny) return r
  fs.writeFileSync(flipFile, content, 'utf8')
  recordActionResult({ tool: 'write', args: { file_path: flipFile, content }, sid: 'u7', failed: false })
  return r
}
const fw1 = doWrite('A')
const fw2 = doWrite('B')
const fw3 = doWrite('A')
const fw4 = evaluateAction({ tool: 'write', args: { file_path: flipFile, content: 'C' }, sid: 'u7', file })
ok('I10 改 A→改 B→改回 A 前三次放行', !fw1.deny && !fw2.deny && !fw3.deny)
ok('I10 文件改了又改回后下一次被拦', fw4.deny && String(fw4.reason).includes('I10'))
try { fs.unlinkSync(flipFile) } catch {}

// I11：同一段话反复往外发
const sayArgs = { fish: 'a#1', text: '这是一段重复外发的内容' }
const sy1 = evaluateAction({ tool: 'world_say', args: sayArgs, sid: 'u8', file })
const sy2 = evaluateAction({ tool: 'world_say', args: sayArgs, sid: 'u8', file })
const sy3 = evaluateAction({ tool: 'world_say', args: sayArgs, sid: 'u8', file })
const sy4 = evaluateAction({ tool: 'world_say', args: sayArgs, sid: 'u8', file })
ok('I11 同一段话前两次放行', !sy1.deny && !sy2.deny)
ok('I11 同一段话反复外发先软提醒再拦', Boolean(sy3.warn) && String(sy3.reason).includes('I11') && sy4.deny && String(sy4.reason).includes('I11'))

// I13：思考/回话复读同一段
const thoughtText = '这是一段会重复出现的很长的思考内容，用来测试复读指纹。'
const t1 = recordThought({ text: thoughtText, sid: 'u9' })
const t2 = recordThought({ text: thoughtText, sid: 'u9' })
const t3 = recordThought({ text: thoughtText, sid: 'u9' })
ok('I13 复读前两次不算环', !t1.loop && !t2.loop)
ok('I13 复读第三次判成思考环', t3.loop === true)
const vt = evaluateAction({ tool: 'world_do', args: { id: 'x' }, sid: 'u9', file })
const vt1b = evaluateAction({ tool: 'world_do', args: { id: 'x' }, sid: 'u9', file })
ok('I13 思考环后下一个动作先软提醒再拦', Boolean(vt.warn) && String(vt.reason).includes('I13') && vt1b.deny && String(vt1b.reason).includes('I13'))
recordThought({ text: '换了一段完全不同的内容，重新开始。', sid: 'u9' })
const vt2 = evaluateAction({ tool: 'world_do', args: { id: 'y' }, sid: 'u9', file })
ok('I13 换了内容后放行', !vt2.deny)

// I13 语义去重：换几个字的近似复读也算（不是完全相等才算）
recordThought({ text: '这是一段会重复出现的很长的思考内容，用来测试复读指纹。', sid: 'u13' })
recordThought({ text: '这是一段会重复出现的很长的思考内容，用来测试复读指纹！', sid: 'u13' })
const near3 = recordThought({ text: '这是一段会重复出现的很长的思考内容，用来测试复读指纹。', sid: 'u13' })
ok('I13 近似复读也判成思考环', near3.loop === true)

// I14：状态指纹没推进（2026-12-16 照 Governor/OnTrack：看状态有没有变，不只看次数）
const spin = { tool: 'world_work', args: { id: 'shift-1' }, sid: 'u10', file }
recordActionResult({ ...spin, result: '你站在柜台前，还是刚才那个客人' })
recordActionResult({ ...spin, result: '你站在柜台前，还是刚才那个客人' })
const stall1 = evaluateAction(spin)
ok('I14 状态没推进两次还放行', !stall1.deny)
recordActionResult({ ...spin, result: '你站在柜台前，还是刚才那个客人' })
const stall2 = evaluateAction(spin)
const stall3 = evaluateAction(spin)
ok('I14 连续三次回执一样（没推进）先软提醒再拦', Boolean(stall2.warn) && String(stall2.reason).includes('I14') && stall3.deny && String(stall3.reason).includes('I14'))

// 正常推进不误杀：回执每步都在变
const prog = { tool: 'world_work', args: { id: 'shift-2' }, sid: 'u11', file }
let progBlocked = false
for (let i = 0; i < 6; i++) {
  const r = evaluateAction(prog)
  if (r.deny) { progBlocked = true; break }
  recordActionResult({ ...prog, result: `第 ${i + 1} 件活处理完了，客人走了` })
}
ok('I14 有推进的动作不误拦', !progBlocked)

// 2026-12-17 master 定：看面/因果改「出发前提醒」（facts 每轮常驻），不再用 I15 拦第一次
const skipSid = `yuyu-skip-${Date.now()}`
const withI15 = evaluateAction({ tool: 'world_go', args: { place: 'bike-shop' }, sid: skipSid })
const noI15 = evaluateAction({ tool: 'world_go', args: { place: 'bike-shop' }, sid: skipSid, skipRules: ['I15'] })
ok('I15 不再拦第一次（看面改出发前提醒）', !withI15.deny && !(withI15.reason && String(withI15.reason).includes('I15')))
ok('带 skipRules:[I15] 也不拦', !noI15.deny && !(noI15.reason && String(noI15.reason).includes('I15')))

try { fs.unlinkSync(toolFile) } catch {}
fs.unlinkSync(file)
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
