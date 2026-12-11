// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * 工作区解析验证：模拟「cwd 不是 im」的会话，确认任务账 / 首轮 / 交接 / 闲置状态都落到
 * 这个会话自己的工作区，不读也不写 im。
 *
 * 跑法：node _verify-workspace.mjs
 * 只动系统临时目录；不写 ~/.dsh/im，不开真会话。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveConfig } from './index.js'
import { installBoot } from './lib/boot.mjs'
import { createHandoff } from './lib/handoff.mjs'
import { createIdleArchive } from './lib/idle.mjs'
import { FALLBACK_WORKSPACE, resolveWorkspace, sessionCwd } from './lib/workspace.mjs'

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  — ' + detail : ''}`) }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}
function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return '' }
}
function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

/** 和 selftest 一样的假 ctx：够 installBoot / createIdleArchive 用。 */
function makeCtx() {
  const sections = []
  const services = { systemPrompt: { section: (opts) => { sections.push(opts); return { dispose() {} } } } }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: (n) => services[n] ?? null,
    on() {},
    effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } },
    inject: (deps, cb) => {
      const guard = {
        get: (n) => services[n] ?? null,
        effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } },
      }
      try { cb(guard) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/_verify-workspace.mjs", e) }
    },
  }
  return { ctx, sections }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-workspace-'))
const otherWs = path.join(tmp, 'other-workspace')
const otherWs2 = path.join(tmp, 'another-workspace')
writeText(path.join(otherWs, '任务.md'), '# 任务\n\n## 进行中\n\n- 别的会话的活\n\n## 待办\n\n- 别的会话的待办\n')
writeText(path.join(otherWs, 'shared', '接续.md'), '# 接续\n\n## 没完的\n\n- 别的会话的接续\n')

const sessionHeader = { id: 'session-other-1', header: { cwd: otherWs } }
const sessionMeta = { id: 'session-other-2', meta: { cwd: otherWs } }
const sessionNoCwd = { id: 'session-no-cwd' }

console.log('\n=== 1. 会话 cwd 解析 ===')
eq('header.cwd 取得到', sessionCwd(sessionHeader), otherWs)
eq('meta.cwd 取得到（老写法）', sessionCwd(sessionMeta), otherWs)
eq('没有 cwd 时为空', sessionCwd(sessionNoCwd), '')
const cfg = resolveConfig({})
eq('配置没写 workspace 时 workspaceExplicit=false', cfg.workspaceExplicit, false)
eq('会话 cwd 优先于默认 im', resolveWorkspace(cfg, sessionHeader), otherWs)
eq('拿不到 cwd 才回退 im', resolveWorkspace(cfg, sessionNoCwd), FALLBACK_WORKSPACE)
const cfgExplicit = resolveConfig({ workspace: otherWs2 })
eq('显式配置 workspace 仍优先', resolveWorkspace(cfgExplicit, sessionHeader), otherWs2)

console.log('\n=== 2. 首轮注入按会话 cwd 读 ===')
const bootCtx = makeCtx()
const boot = installBoot(bootCtx.ctx, cfg)
const bootText = bootCtx.sections[0].text({ agent: { session: sessionHeader } })
check('首轮读到别的工作区的任务', bootText.includes('别的会话的活'), bootText.slice(0, 200))
const seenOther = path.join(otherWs, 'state', 'boot-brief-seen.json')
const seenIm = path.join(path.join(os.homedir(), '.dsh', 'im'), 'state', 'boot-brief-seen.json')
check('seen 台账写进别的会话工作区', fs.existsSync(seenOther))
check('im 的 seen 台账没有被这次验证写', !JSON.parse(readText(seenIm) || '{"seen":{}}').seen['session-other-1'])
const bootPaths = boot.pathsFor(sessionHeader)
eq('boot 任务路径 = 会话工作区/任务.md', bootPaths.tasksFile, path.join(otherWs, '任务.md'))
eq('boot seen 路径 = 会话工作区/state/...', bootPaths.seenFile, seenOther)

console.log('\n=== 3. 交接按会话分文件、按 cwd 落盘 ===')
fs.rmSync(path.join(otherWs, 'shared', '交接'), { recursive: true, force: true })
fs.rmSync(path.join(otherWs, 'shared', '交接.md'), { force: true })
const handoff = createHandoff({ cfg: resolveConfig({}) })
const w1 = handoff.write({ sessionId: 'session-other-1', sessionCwd: otherWs, afterTrim: true, prunedCount: 2 })
eq('交接写入成功', [w1.written, w1.ok], [true, true])
const f1 = path.join(otherWs, 'shared', '交接', 'session-other-1.md')
const w2 = handoff.write({ sessionId: 'session-other-2', sessionCwd: otherWs, afterTrim: true, prunedCount: 1 })
const f2 = path.join(otherWs, 'shared', '交接', 'session-other-2.md')
check('会话 1 的交接文件在', fs.existsSync(f1))
check('会话 2 的交接文件在', fs.existsSync(f2))
const text1 = readText(f1)
const text2 = readText(f2)
check('交接 1 只写会话 1 的 id', text1.includes('session-other-1') && !text1.includes('session-other-2'))
check('交接 2 只写会话 2 的 id', text2.includes('session-other-2') && !text2.includes('session-other-1'))
check('后压的没覆盖前一个', text1.includes('session-other-1') && text1.includes('兜底压缩 2 条'))
check('交接读的是别的工作区的任务账', text1.includes('别的会话的活'), text1.slice(0, 300))
check('最近一份镜像也在这个工作区', fs.existsSync(path.join(otherWs, 'shared', '交接.md')))
check('im 下没有写这两个会话的交接', !fs.existsSync(path.join(os.homedir(), '.dsh', 'im', 'shared', '交接', 'session-other-1.md')))
eq('交接返回的本会话文件路径', w1.file, f1)

console.log('\n=== 4. 闲置归档 state / 任务账按 cwd 拆 ===')
const idle = createIdleArchive(makeCtx().ctx, resolveConfig({}))
const idlePaths = idle._workspaceStateFor(sessionHeader)
eq('闲置 state 落在会话工作区', idlePaths.file, path.join(otherWs, 'state', 'idle-archive.json'))
eq('闲置任务账落在会话工作区', idlePaths.tasksFile, path.join(otherWs, '任务.md'))
const idleIm = idle._workspaceStateFor(sessionNoCwd)
eq('没有 cwd 时闲置 state 才回退 im', idleIm.file, path.join(FALLBACK_WORKSPACE, 'state', 'idle-archive.json'))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/_verify-workspace.mjs", e) }
process.exit(fail ? 1 : 0)
