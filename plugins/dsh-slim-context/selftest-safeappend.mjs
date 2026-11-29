/**
 * safe-append 自测：会话日志占位只在「开着的步」里写，而且补写要绕开发布重入守卫。
 *
 * 跑法（必须用 DSH 自带的 Electron-as-node，才有 asar 读取能力）：
 *   $env:ELECTRON_RUN_AS_NODE='1'; & "F:\dafeiyu\DeepSeek Harness.exe" --expose-internals selftest-safeappend.mjs
 *
 * 为什么以前那 30 项全绿还是漏了（2026-11-28 第二次事故）：
 *   老用例用的是假 ctx + 假 session：`h.emit('step/start')` 之后监听器里同步 append 也照样能进
 *   假日志，所以「DSH 发布期间 entry.appending=true、监听器里再 append 会被重入守卫拒绝」这条路
 *   完全没被覆盖。现在必须同时跑：
 *     A. 假 ctx 的时序用例（便宜、能测失败重排队/去重）；
 *     B. **真实 `@deepseek-ai/dsh-session` 的 SessionStore**：真实 append 发布、真实重入守卫、
 *        真实 surface 替换，最后用 DSH 自己的 `assertReleasedV4Relationships` 回放校验。
 *
 * 覆盖：
 *   1. 没有开着的步时 append 只排队、一条都不落盘，且 append() 返回 false（没写成）；
 *   2. step/start 后用 microtask 在**发布边界之外**补写，turn/step 用事件里的真实值；
 *   3. 补写排在本次 step 正文之前（先补写、后正文）；
 *   4. 补写失败放回队首、下一次 step/start 重试成功；同一条不会重复排队；
 *   5. 步内 append 当场写；step/end 之后又回到排队；
 *   6. 严格回放 walk 跑合成日志 0 违规；
 *   7. 真实 SessionStore：pre-step 时段写 developer/message → step/start 后真的落盘；
 *   8. 真实 trim 全链路：真实 store 上裁剪 → 补写 → 日志回放 0 违规；
 *   9. 没有 appender 时 trim / idle 抛「装配错误」，不再有裸后备；
 *  10. 装配（index.js）确实建了 appender。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { installSafeAppend } from './lib/safe-append.mjs'
import { installTrim, makePlaceholderMessage } from './lib/trim.mjs'
import { createIdleArchive } from './lib/idle.mjs'
import { apply } from './index.js'

let pass = 0
let fail = 0

function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  — ' + detail : ''}`) }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}

/** 等所有 microtask 跑完（补写是 queueMicrotask 排的） */
const tick = () => new Promise((resolve) => setImmediate(resolve))

function makeHarness(log = []) {
  const handlers = new Map()
  const session = {
    id: 'session-safe',
    append(type, data, opts) { log.push({ type, data: { ...data }, opts }) },
  }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(fn)
    },
  }
  const emit = (type, data) => {
    for (const fn of handlers.get('session/event') || []) fn(session, { type, data })
  }
  return { ctx, session, emit, log }
}

// ================================================================ 1. 没开着的步
console.log('\n=== 1. 没开着的步 · 只排队、如实说没写成 ===')
const h = makeHarness()
const app = installSafeAppend(h.ctx, { tag: 'selftest' })

check('接口 · append 可用', typeof app.append === 'function')
check('接口 · 只有一套名字（没有 submit）', app.submit === undefined)
check('接口 · 带 flush / pending / stats', typeof app.flush === 'function' && typeof app.pending === 'function' && typeof app.stats === 'object')

const accepted = app.append(h.session, 'developer/message', { turn: 1, step: 9, message: '排队占位' })
check('没开步 · append 如实返回 false（没写成）', accepted === false)
eq('没开步 · 一条都没落盘', h.log.length, 0)
eq('没开步 · 队列里一条', app.pending(h.session), 1)
eq('没开步 · 统计 queued', app.stats.queued, 1)
eq('没开步 · 统计 inline 还是 0', app.stats.inline, 0)

// ================================================================ 2. step/start 补写
console.log('\n=== 2. step/start · 发布边界外补写（microtask） ===')
h.emit('step/start', { turn: 7, step: 3 })
eq('step/start 同步返回时 · 补写还没落盘（不在发布里写）', h.log.length, 0)
eq('step/start 同步返回时 · 队列还在', app.pending(h.session), 1)
await tick()
eq('microtask 跑完 · 补写一条', h.log.length, 1)
eq('补写 · turn 用事件里的真实值', h.log[0].data.turn, 7)
eq('补写 · step 用事件里的真实值（不是排队时的 9）', h.log[0].data.step, 3)
eq('补写 · 队列清空', app.pending(h.session), 0)
eq('补写 · 统计 flushed', app.stats.flushed, 1)
eq('补写 · 一次都没失败', app.stats.failed, 0)

// ================================================================ 3. 步内当场写 / 补写期间排队
console.log('\n=== 3. 步内 append 与「先补写、后正文」 ===')
app.append(h.session, 'developer/message', { turn: 99, step: 99, message: '步内占位' })
eq('步内 append · 当场落盘', h.log.length, 2)
eq('步内 append · turn 覆盖成开着的步', h.log[1].data.turn, 7)
eq('步内 append · step 覆盖成开着的步', h.log[1].data.step, 3)
eq('步内 append · 返回 true', app.append(h.session, 'developer/message', { message: '步内第二条' }), true)

// 收步 → 排队 → 下一步 step/start 刚发布、补写 microtask 还没跑时又来一条：必须排在队后
h.emit('step/end', { turn: 7, step: 3 })
app.append(h.session, 'developer/message', { message: '要补写的' })
h.emit('step/start', { turn: 8, step: 1 })
const whileFlushing = app.append(h.session, 'developer/message', { message: '补写期间来的' })
eq('刚 step/start、补写未跑时 · 新记录继续排队', whileFlushing, false)
eq('补写期间 · 没有插队落盘', h.log.length, 3)
await tick()
eq('补写期间 · 两条按顺序落盘', h.log.length, 5)
eq('补写期间 · 第一条是原来的排队记录', h.log[3].data.message, '要补写的')
eq('补写期间 · 第二条是后到的记录', h.log[4].data.message, '补写期间来的')
eq('补写期间 · 都用新步 8/1', [h.log[3].data.turn, h.log[3].data.step, h.log[4].data.turn, h.log[4].data.step], [8, 1, 8, 1])

// ================================================================ 4. 失败重排队 / 去重
console.log('\n=== 4. 补写失败 · 放回队首、下次再补、同一条不重复排 ===')
const failLog = []
const hf = makeHarness(failLog)
const af = installSafeAppend(hf.ctx, { tag: 'selftest-retry' })
const realAppend = hf.session.append.bind(hf.session)
let attempts = 0
hf.session.append = (type, data, opts) => {
  if (type === 'developer/message' && attempts++ === 0) throw new Error('模拟补写失败')
  return realAppend(type, data, opts)
}
af.append(hf.session, 'developer/message', { message: '失败一次的占位' })
af.append(hf.session, 'developer/message', { message: '失败一次的占位' })
eq('同一段占位重复排队 · 只收一条', af.pending(hf.session), 1)
eq('去重统计', af.stats.deduped, 1)

hf.emit('step/start', { turn: 1, step: 1 })
await tick()
eq('第一次补写失败 · 记录没丢，还在队首', af.pending(hf.session), 1)
eq('第一次补写失败 · 没落盘', failLog.length, 0)
eq('第一次补写失败 · failed 计 1', af.stats.failed, 1)

hf.emit('step/end', { turn: 1, step: 1 })
hf.emit('step/start', { turn: 1, step: 2 })
await tick()
eq('下一次 step/start · 补写成功', failLog.length, 1)
eq('下一次补写 · 用新 step', failLog[0].data.step, 2)
eq('下一次补写 · 队列清空', af.pending(hf.session), 0)
eq('下一次补写 · flushed 计 1', af.stats.flushed, 1)

// ================================================================ 5. turn/end 清步
console.log('\n=== 5. turn/end · 也清步 ===')
hf.emit('turn/end', { turn: 1 })
const afterTurnEnd = af.append(hf.session, 'developer/message', { message: '轮结束后排队' })
eq('turn/end 后 · append 如实返回 false', afterTurnEnd, false)
eq('turn/end 后 · 不落盘', failLog.length, 1)
eq('turn/end 后 · 继续排队', af.pending(hf.session), 1)

// ================================================================ 6. 严格回放（合成日志）
console.log('\n=== 6. 严格回放 walk · 合成日志 0 违规 ===')
function strictWalk(log) {
  const violations = []
  let turn = null
  let step = null
  for (const entry of log) {
    const d = entry.data || {}
    if (entry.type === 'turn/start') {
      if (turn !== null) violations.push(`turn/start 叠开：turn ${turn}`)
      turn = d.turn
      step = null
      continue
    }
    if (entry.type === 'step/start') {
      if (turn === null) violations.push(`step/start 没有开着的 turn（turn ${d.turn}）`)
      else if (d.turn !== turn) violations.push(`step/start 的 turn ${d.turn} != 开着的 ${turn}`)
      if (step !== null) violations.push('step/start 时上一步还没关')
      step = { turn: d.turn, step: d.step }
      continue
    }
    if (entry.type === 'step/end') {
      if (!step) violations.push(`step/end 没有开着的步（turn ${d.turn} step ${d.step}）`)
      else if (d.turn !== step.turn || d.step !== step.step) {
        violations.push(`step/end ${d.turn}/${d.step} != 开着的 ${step.turn}/${step.step}`)
      }
      step = null
      continue
    }
    if (entry.type === 'turn/end') {
      if (step) violations.push('turn/end 时还有步没关')
      if (turn !== null && d.turn !== undefined && d.turn !== turn) {
        violations.push(`turn/end 的 turn ${d.turn} != 开着的 ${turn}`)
      }
      turn = null
      continue
    }
    if (entry.type.endsWith('/message')) {
      if (!step) violations.push(`${entry.type} 落在没有开着的步的缝里`)
      else if (d.turn !== step.turn || d.step !== step.step) {
        violations.push(`${entry.type} ${d.turn}/${d.step} != 开着的 ${step.turn}/${step.step}`)
      }
    }
  }
  if (step) violations.push('结束时有步一直没关')
  return violations
}

const walkLog = []
const w = makeHarness(walkLog)
const walkApp = installSafeAppend(w.ctx, { tag: 'selftest-walk' })

walkLog.push({ type: 'turn/start', data: { turn: 1 } })
walkLog.push({ type: 'step/start', data: { turn: 1, step: 1 } })
w.emit('step/start', { turn: 1, step: 1 })
await tick()
walkApp.append(w.session, 'developer/message', { turn: 1, step: 1, message: '步内写的' })

walkLog.push({ type: 'step/end', data: { turn: 1, step: 1 } })
w.emit('step/end', { turn: 1, step: 1 })
// 这里就是事故现场：pre-step 时上一步已关、下一步还没开
walkApp.append(w.session, 'developer/message', { turn: 1, step: 1, message: '缝里排队的' })
eq('回放 · 缝里没直接写（turn/start + 两步事件 + 步内一条 = 4）', walkLog.length, 4)

walkLog.push({ type: 'step/start', data: { turn: 1, step: 2 } })
w.emit('step/start', { turn: 1, step: 2 })
await tick()
walkLog.push({ type: 'step/end', data: { turn: 1, step: 2 } })
w.emit('step/end', { turn: 1, step: 2 })
walkLog.push({ type: 'turn/end', data: { turn: 1 } })
w.emit('turn/end', { turn: 1 })

const violations = strictWalk(walkLog)
eq('回放 · 违规数', violations.length, 0)
eq('回放 · 两条占位都在', walkLog.filter((e) => e.type === 'developer/message').length, 2)
const flushed = walkLog.find((e) => e.type === 'developer/message' && e.data.message === '缝里排队的')
eq('回放 · 补写落进下一步', flushed ? [flushed.data.turn, flushed.data.step] : null, [1, 2])

// ================================================================ 7-8. 真实 SessionStore
console.log('\n=== 7. 真实 SessionStore · 补写真的落盘 + DSH 回放校验 ===')

const DSH_INSTALL = process.env.DSH_INSTALL_DIR
  || 'F:/dafeiyu/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
const aiDir = path.dirname(DSH_INSTALL)
let Context = null
let SessionStore = null
let KNOWN_SESSION_EVENT_TYPES = null
let assertReleasedV4Relationships = null
let realStoreError = ''
try {
  ({ Context } = await import(pathToFileURL(path.join(aiDir, 'cordis/lib/index.js')).href))
  ;({ SessionStore, KNOWN_SESSION_EVENT_TYPES } = await import(pathToFileURL(path.join(aiDir, 'dsh-session/lib/index.js')).href))
  ;({ assertReleasedV4Relationships } = await import(pathToFileURL(path.join(aiDir, 'dsh-session-format-v3-to-v4/lib/index.js')).href))
} catch (error) {
  realStoreError = String(error?.message || error)
}
check('真实 DSH 包可加载（要 Electron-as-node 跑）', Boolean(Context && SessionStore), realStoreError)

function replayViolations(session) {
  const artifact = { header: { id: session.id }, events: session.snapshotEvents(0), inheritedEventCount: 0 }
  try {
    assertReleasedV4Relationships(artifact, new Set(KNOWN_SESSION_EVENT_TYPES))
    return []
  } catch (error) {
    return [String(error?.message || error)]
  }
}

const realTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-safe-real-'))
const tmpDirs = [realTmp]

if (Context && SessionStore) {
  const ctx = new Context()
  ctx.plugin(SessionStore)
  await new Promise((r) => setTimeout(r, 50))
  check('真实 store · ctx.sessions 起来了', typeof ctx.sessions?.create === 'function')

  const session = ctx.sessions.create('safe-append-real', { meta: { cwd: realTmp } })
  const realApp = installSafeAppend(ctx, { tag: 'selftest-real' })
  const userMsg = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

  session.append('user/message', userMsg('ru1', '第一轮问题'), { surfaceOp: 'append' })
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1,
    step: 1,
    message: { id: 'ra1', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: '第一轮回答' }] },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('user/message', userMsg('ru2', '第二轮问题'), { surfaceOp: 'append' })
  session.append('turn/start', { turn: 2 })
  session.append('step/start', { turn: 2, step: 1 })
  session.append('assistant/message', {
    turn: 2,
    step: 1,
    message: { id: 'ra2', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: '第二轮回答' }] },
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 2, step: 1 })
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  session.append('user/message', userMsg('ru3', '第三轮问题'), { surfaceOp: 'append' })
  session.append('turn/start', { turn: 3 })

  const beforeAppendSeq = session.seq
  const startNodeSeq = session.surface.nodes[0]
  const queuedWrite = realApp.append(session, 'developer/message', {
    message: makePlaceholderMessage('真实补写占位'),
  }, { surfaceOp: { op: 'replace', startSeq: startNodeSeq, endSeq: startNodeSeq }, sourceEventSeqs: [startNodeSeq] })
  eq('真实 store · 预步骤排队时 append 返回 false', queuedWrite, false)
  eq('真实 store · 排队时日志一条 developer 都没有', session.snapshotEvents(0).filter((e) => e.type === 'developer/message').length, 0)
  eq('真实 store · 队列里有 1 条', realApp.pending(session), 1)

  session.append('step/start', { turn: 3, step: 1 })
  eq('真实 store · step/start 返回时补写还没落（发布里不写）', session.snapshotEvents(0).filter((e) => e.type === 'developer/message').length, 0)
  // 模拟 DSH AgentLoop.step()：step/start 之后第一个 await（prepareRequest）过去，正文才写
  await Promise.resolve()
  const devEvents = session.snapshotEvents(0).filter((e) => e.type === 'developer/message')
  eq('真实 store · 发布边界外补写落盘', devEvents.length, 1)
  eq('真实 store · 落盘 turn/step 是真实步', devEvents[0] ? [devEvents[0].data.turn, devEvents[0].data.step] : null, [3, 1])
  eq('真实 store · 补写统计 flushed=1 / failed=0', [realApp.stats.flushed, realApp.stats.failed], [1, 0])
  eq('真实 store · 队列清空', realApp.pending(session), 0)

  const bodyEvent = session.append('assistant/message', {
    turn: 3,
    step: 1,
    message: { id: 'ra3', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: '第三轮回答' }] },
  }, { surfaceOp: 'append' })
  check('真实 store · 补写排在本次正文之前', devEvents[0].seq < bodyEvent.seq,
    `占位 seq ${devEvents[0].seq} vs 正文 seq ${bodyEvent.seq}`)
  const stepStartEvent = session.snapshotEvents(0).find((e) => e.type === 'step/start' && e.data.turn === 3)
  check('真实 store · 补写确实在 step/start 之后', Boolean(stepStartEvent) && devEvents[0].seq > stepStartEvent.seq,
    `step/start seq ${stepStartEvent?.seq} vs 占位 seq ${devEvents[0].seq}`)
  eq('真实 store · 日志确实变长（补写进了日志）', session.seq > beforeAppendSeq, true)
  session.append('step/end', { turn: 3, step: 1 })
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

  const rawViolations = replayViolations(session)
  eq('真实 store · DSH 官方回放校验 0 违规', rawViolations, [])
  eq('真实 store · surface 上就是那条占位', session.surface.nodes.length > 0 && session.deriveEventMessage(session.eventAt(session.surface.nodes[0]))?.content?.[0]?.text, '真实补写占位')
  console.log('  INFO  真实 store 日志：' + session.snapshotEvents(0)
    .map((e) => `${e.seq}:${e.type}${e.data?.turn === undefined ? '' : `(${e.data.turn}/${e.data.step ?? '-'})`}`).join(' '))

  // ---------------------------------------------------------------- 8. 真实 trim 全链路
  console.log('\n=== 8. 真实 trim 全链路 · 裁剪 → 排队 → step/start 补写 → 回放 ===')
  const trimCtx = new Context()
  trimCtx.plugin(SessionStore)
  await new Promise((r) => setTimeout(r, 50))
  const trimSession = trimCtx.sessions.create('safe-append-trim-real', { meta: { cwd: realTmp } })
  const trimApp = installSafeAppend(trimCtx, { tag: 'selftest-trim-real' })
  const trimMod = installTrim(trimCtx, {
    mode: 'turns', recentTurns: 1, maxChars: 0, maxMessages: 0, placeholder: true, toolDigest: false,
    archive: false, dryRun: false, notify: false, keepLastTool: true, onlyOnTurnStart: true,
    archiveDir: path.join(realTmp, 'archive'),
  }, { appender: trimApp })

  const mkUser = (id, text) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const mkAssistant = (id, text) => ({ id, role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text }] })
  for (let turn = 1; turn <= 2; turn++) {
    trimSession.append('user/message', mkUser(`tu${turn}`, `第 ${turn} 轮问题`), { surfaceOp: 'append' })
    trimSession.append('turn/start', { turn })
    trimSession.append('step/start', { turn, step: 1 })
    trimSession.append('assistant/message', { turn, step: 1, message: mkAssistant(`ta${turn}`, `第 ${turn} 轮回答`) }, { surfaceOp: 'append' })
    trimSession.append('step/end', { turn, step: 1 })
    trimSession.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  trimSession.append('user/message', mkUser('tu3', '第 3 轮问题'), { surfaceOp: 'append' })
  trimSession.append('turn/start', { turn: 3 })

  const nodesBeforeTrim = trimSession.surface.nodes.length
  const trimResult = trimMod.trim({ session: trimSession }, 1)
  check('真实 trim · 决定裁剪（trimmed）', trimResult?.trimmed === true, JSON.stringify(trimResult))
  eq('真实 trim · 还没落盘所以 pruned=0', trimResult?.pruned, 0)
  check('真实 trim · 如实报告排队条数', (trimResult?.queued ?? 0) > 0, JSON.stringify(trimResult))
  eq('真实 trim · 日志里还没有 developer 占位', trimSession.snapshotEvents(0).filter((e) => e.type === 'developer/message').length, 0)
  eq('真实 trim · 队列里 1 条占位', trimApp.pending(trimSession), 1)

  trimSession.append('step/start', { turn: 3, step: 1 })
  await Promise.resolve() // 同 DSH step() 里的第一个 await
  const trimDevs = trimSession.snapshotEvents(0).filter((e) => e.type === 'developer/message')
  eq('真实 trim · step/start 后占位真的落盘', trimDevs.length, 1)
  eq('真实 trim · 占位的 turn/step', trimDevs[0] ? [trimDevs[0].data.turn, trimDevs[0].data.step] : null, [3, 1])
  eq('真实 trim · 补写成功、失败 0', [trimApp.stats.flushed, trimApp.stats.failed], [1, 0])
  eq('真实 trim · 队列清空', trimApp.pending(trimSession), 0)
  check('真实 trim · surface 变短了', trimSession.surface.nodes.length < nodesBeforeTrim,
    `${nodesBeforeTrim} → ${trimSession.surface.nodes.length}`)
  check('真实 trim · surface 上第一条之外还有占位', trimSession.surface.nodes.some((seq) => {
    const ev = trimSession.eventAt(seq)
    return ev?.type === 'developer/message' && ev.data?.message?.source?.kind === 'slim-context'
  }))
  const requestMessages = trimSession.deriveMessages()
  const requestHasPlaceholder = requestMessages.some((m) => m?.source?.kind === 'slim-context')
  const requestHasDropped = requestMessages.some((m) => m?.id === 'tu1' || m?.id === 'ta1')
  check('真实 trim · 本次请求的 messages 已经是裁过的', requestHasPlaceholder && !requestHasDropped,
    `含占位=${requestHasPlaceholder} 仍含被裁消息=${requestHasDropped}`)

  const trimBody = trimSession.append('assistant/message', { turn: 3, step: 1, message: mkAssistant('ta3', '第 3 轮回答') }, { surfaceOp: 'append' })
  check('真实 trim · 补写排在正文之前', trimDevs[0].seq < trimBody.seq, `占位 ${trimDevs[0].seq} vs 正文 ${trimBody.seq}`)
  trimSession.append('step/end', { turn: 3, step: 1 })
  trimSession.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

  eq('真实 trim · DSH 官方回放校验 0 违规', replayViolations(trimSession), [])
  eq('真实 trim · 被裁的原消息已不在 surface', trimSession.surface.nodes.some((seq) => trimSession.eventAt(seq)?.data?.message?.id === 'tu1'), false)
  console.log('  INFO  真实 trim 日志：' + trimSession.snapshotEvents(0)
    .map((e) => `${e.seq}:${e.type}${e.data?.turn === undefined ? '' : `(${e.data.turn}/${e.data.step ?? '-'})`}`).join(' '))
  console.log('  INFO  真实 trim surface：' + trimSession.surface.nodes.map((seq) => {
    const ev = trimSession.eventAt(seq)
    return `${seq}:${ev?.type}`
  }).join(' '))
}

// ================================================================ 9. 没有 appender = 装配错误
console.log('\n=== 9. 没有 appender · trim / idle 必须抛装配错误（不再有裸后备） ===')
function surfaceSession(messages, id) {
  const events = messages.map((message, seq) => ({ type: 'message', seq, data: { message } }))
  const nodes = events.map((e) => e.seq)
  const bySeq = new Map(events.map((e) => [e.seq, e]))
  return {
    id,
    events,
    surface: { get nodes() { return nodes.slice() } },
    eventAt(s) { return bySeq.get(s) },
    deriveEventMessage(ev) { return ev?.data?.message },
    append() { throw new Error('不该直接 session.append') },
  }
}
const NoAppCtx = () => ({ logger: { info() {}, warn() {}, error() {} }, on() {} })
const bareSession = surfaceSession([
  { id: 's0', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S' }] },
  { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '旧问题' }] },
  { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '旧回答' }] },
  { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '新问题' }] },
], 'bare-trim')
const bareTrim = installTrim(NoAppCtx(), { workspace: realTmp, mode: 'turns', recentTurns: 1, archive: false })
let trimThrow = ''
try { bareTrim.trim({ session: bareSession }, 1) } catch (error) { trimThrow = String(error?.message || error) }
check('trim 没 appender · 抛错', trimThrow.includes('装配错误'), trimThrow)
check('trim 抛错说清是缺 appender', trimThrow.includes('appender'), trimThrow)

const bareIdleSession = surfaceSession([
  { id: 's0', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S' }] },
  { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '旧问题 1' }] },
  { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '旧回答 1' }] },
  { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '旧问题 2' }] },
  { id: 'a2', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '旧回答 2' }] },
  { id: 'u3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '新问题 3' }] },
  { id: 'a3', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '新回答 3' }] },
  { id: 'u4', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '新问题 4' }] },
  { id: 'a4', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '新回答 4' }] },
], 'bare-idle')
bareIdleSession.lastActivityAt = Date.now() - 60 * 60 * 1000
const bareIdle = createIdleArchive(NoAppCtx(), {
  workspace: realTmp,
  idleArchiveMinutes: 20,
  idleStateFile: path.join(realTmp, 'idle-state.json'),
  archiveDir: path.join(realTmp, 'archive'),
})
let idleThrow = ''
try { bareIdle.check({ session: bareIdleSession }) } catch (error) { idleThrow = String(error?.message || error) }
check('idle 没 appender · 抛错', idleThrow.includes('装配错误'), idleThrow)
check('idle 抛错说清是缺 appender', idleThrow.includes('appender'), idleThrow)

// ================================================================ 10. 装配
console.log('\n=== 10. 装配 · index.js 建了 appender ===')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-safe-'))
tmpDirs.push(tmp)
const wiringCtx = makeHarness().ctx
const wired = apply(wiringCtx, {
  workspace: tmp,
  enableTrim: false,
  enableMeter: false,
  enableHandoff: false,
  enableBoot: false,
  enableIdleArchive: false,
  enableAlarm: false,
})
check('装配 · modules.appender 带着 append', typeof wired.modules.appender?.append === 'function')
check('装配 · modules.appender 带着 pending/stats', typeof wired.modules.appender?.pending === 'function' && typeof wired.modules.appender?.stats === 'object')
const off = apply(makeHarness().ctx, { enabled: false })
eq('装配 · 插件关掉时什么都不挂', Object.keys(off.modules), [])

for (const dir of tmpDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败${fail ? '' : '（safe-append 全部通过）'}`)
if (fail > 0) process.exitCode = 1
