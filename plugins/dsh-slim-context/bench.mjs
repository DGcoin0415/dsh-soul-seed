/**
 * dsh-slim-context · 隔离测试台（不需要真 DSH 进程、不调模型、不碰 desktop）
 *
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & "F:\dafeiyu\DeepSeek Harness.exe" bench.mjs
 *
 * 干的事：造一个假 ctx + 假 session（surface / eventAt / deriveEventMessage / append 全按
 * DSH 的语义实现），喂真实规模的多轮对话，然后 fire 'agent/pre-step'，看插件到底动了什么。
 *
 * 场景：
 *   A 正常会话（真实占用 40%）：必须一刀不裁，用户说过的每一轮都在，交接不写
 *   B 灌到 95%：只能压缩最老的工具输出，真人对话 / 注入块一条不许少；压到 ≤45% 估算；交接写一条
 *   C 70% 边界：到线就压；C2 69%：不到线不压
 *   H 迟滞：69% 不压 → 70% 压到 ≤45% → 19% 不再压 → 涨回 70% 才再压；交接只在两次压缩后各写一条
 *   I 闲置门槛：19 分钟一条不裁、不写交接；20 分钟才归档
 *   J 归档后消息体检：无孤儿 tool 结果、无空消息、当前轮完整、注入块不少、角色顺序合法
 *   K 停工具后接话：追加下一轮 user + assistant，同一套体检仍通过
 *   L 只归档一次：同一段闲置连跑三次 pre-step，只归档一次
 *   M 不误伤：最近 2 轮真人对话、当前轮、最近工具对都还在
 *   N 事件结束 · 任务.md 某条从进行中改成已完成 → 下一次 pre-step 立即归档
 *   O 事件结束 · 主人说「好了，就这样」且本轮动过工具 → 归档；下一条普通闲聊不触发
 *   P 重复触发不二次归档：水位线生效，append 次数不再涨
 *   Q 一轮 12 次工具调用 → 工具批次归档老批次，保留最近 3 对，孤儿 0
 *   R 一轮只有 7 次工具调用（不到门槛）→ 一条不动
 *   S 工具批次归档后追问 + 又一次工具调用 → 体检全 0
 *   T 连续两次 pre-step 不重复归档（水位线）
 *   U 真实会话只读回放：工具调用多的已结束会话，报归档段数 / 保留对数 / 孤儿 0
 *   V 稳定前缀模板：连续 5 次压缩，逐段 hash（模板段 / 占位段 / 对话段）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { planTrim, planToolPrune, buildPlaceholder, buildToolDigest, classify, messageChars } from './lib/plan.mjs'
import { installTrim } from './lib/trim.mjs'
import { installHandoff } from './lib/handoff.mjs'
import { createIdleArchive, planIdleArchive, planToolBatchArchive } from './lib/idle.mjs'
import { makePlaceholderMessage } from './lib/surface.mjs'
import { splitStablePrefix, segmentMessages, hashSegment, compressionCost } from './lib/prefix.mjs'
import { resolveConfig } from './index.js'

/** bench 的假会话 append 是同步落盘的；给 trim/idle 一个等价 appender（生产里是 safe-append） */
const syncAppender = {
  append(session, type, data, opts) {
    session.append(type, data, opts)
    return true
  },
}

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`) }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}
function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/* ---------------------------------------------------------------- 假会话 */

function makeFakeSession(build) {
  const events = []
  const nodes = []
  let seq = 0
  for (const { type, message } of build()) {
    const event = { type, seq, data: { message } }
    events.push(event)
    nodes.push(seq)
    seq++
  }
  const bySeq = new Map(events.map(e => [e.seq, e]))
  const appended = []
  return {
    id: 'session-bench-0000',
    events,
    appended,
    surface: { get nodes() { return nodes.slice() } },
    eventAt(s) { return bySeq.get(s) },
    deriveEventMessage(event) { return event?.data?.message },
    append(type, data, opts) {
      const event = { type, seq: seq++, data }
      events.push(event)
      bySeq.set(event.seq, event)
      appended.push({ type, data, opts })
      if (opts?.surfaceOp?.op === 'replace') {
        const { startSeq, endSeq } = opts.surfaceOp
        const at = nodes.indexOf(startSeq)
        const drop = nodes.filter(s => s >= startSeq && s <= endSeq)
        nodes.splice(at, drop.length, event.seq)
      } else {
        nodes.push(event.seq)
      }
      return event
    },
  }
}

function fakeCtx() {
  const handlers = new Map()
  const logs = []
  return {
    logs,
    logger: {
      info: (...a) => logs.push(['info', a.join(' ')]),
      warn: (...a) => logs.push(['warn', a.join(' ')]),
      error: (...a) => logs.push(['error', a.join(' ')]),
    },
    on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn) },
    get: () => null,
    fire(ev, payload) {
      const next = async () => 'next'
      return Promise.all((handlers.get(ev) || []).map(fn => fn(payload, next)))
    },
  }
}

/** 造一段「工具输出很大」的对话：每轮 1 次工具调用 + N 字输出 */
function conversation(turns, toolChars) {
  const out = []
  out.push({ type: 'system/message', message: { id: 'sys', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S'.repeat(9000) }] } })
  out.push({ type: 'developer/message', message: { id: 'inj', role: 'developer', source: { kind: 'inject', plugin: 'dsh-speak' }, content: [{ type: 'text', text: '【注入】根页/规矩/记忆'.repeat(200) }] } })
  for (let i = 1; i <= turns; i++) {
    out.push({ type: 'user/message', message: { id: `u${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `第 ${i} 轮：帮我看下这个东西` }] } })
    out.push({ type: 'assistant/message', message: { id: `at${i}`, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: `call_${i}`, name: 'bash', arguments: '{"command":"dir"}' }] } })
    out.push({ type: 'tool/result', message: { id: `tr${i}`, role: 'tool', toolCallId: `call_${i}`, source: { kind: 'tool', toolName: 'bash' }, content: [{ type: 'text', text: `输出${i}:` + '工'.repeat(toolChars) }] } })
    out.push({ type: 'assistant/message', message: { id: `a${i}`, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: `第 ${i} 轮结论：` + '结'.repeat(400) }] } })
  }
  return out
}

function surfaceMessages(session) {
  const out = []
  for (const s of session.surface.nodes) {
    const ev = session.eventAt(s)
    out.push(ev.data.message)
  }
  return out
}

function stats(session) {
  const msgs = surfaceMessages(session)
  const kinds = msgs.map(classify)
  return {
    total: msgs.length,
    user: kinds.filter(k => k === 'user').length,
    assistant: kinds.filter(k => k === 'assistant' || k === 'assistant-tool').length,
    tool: kinds.filter(k => k === 'tool').length,
    injected: kinds.filter(k => k === 'injected').length,
    system: kinds.filter(k => k === 'system').length,
    chars: msgs.reduce((a, m) => a + messageChars(m), 0),
    toolChars: msgs.filter(m => classify(m) === 'tool').reduce((a, m) => a + messageChars(m), 0),
  }
}

function handoffWrites(cfg) {
  return readText(cfg.handoffLogFile).split('\n').filter(l => l.includes('压缩后写入交接')).length
}

/** 任意触发（压缩/闲置/事件）写了几次交接 */
function handoffWritesAll(cfg) {
  return readText(cfg.handoffLogFile).split('\n').filter(l => l.includes('写入交接')).length
}

/**
 * 消息体检（master 最关心的三项）：
 *   孤儿 tool 结果、空消息/空 content、角色顺序（tool-call 必须成对、user 不许插在工具调用中间）。
 * @returns {{problems:string[], orphan:number, empty:number, order:number}}
 */
function auditMessages(msgs) {
  const problems = []
  const pending = new Set()
  msgs.forEach((m, i) => {
    const content = Array.isArray(m?.content) ? m.content : []
    const text = content.filter(b => b && typeof b.text === 'string').map(b => b.text).join('').trim()
    const calls = content.filter(b => b && (b.type === 'tool-call' || b.type === 'tool_call'))
    if (content.length === 0) problems.push(`第 ${i} 条 content 为空`)
    if (m?.role === 'assistant' && calls.length === 0 && text === '') problems.push(`第 ${i} 条 assistant 是空的`)
    if (m?.role === 'tool') {
      const id = String(m.toolCallId || '')
      if (!pending.has(id)) problems.push(`第 ${i} 条 tool 结果是孤儿（前面没有对应 tool-call）`)
      pending.delete(id)
      if (text === '') problems.push(`第 ${i} 条 tool 结果为空`)
    } else if (m?.role === 'assistant') {
      for (const b of calls) if (b.id) pending.add(String(b.id))
      if (calls.length === 0) pending.clear()
    } else {
      if (pending.size) problems.push(`第 ${i} 条 ${m?.role || '?'} 插在工具调用和结果中间`)
      pending.clear()
    }
  })
  if (pending.size) problems.push('有 tool-call 却找不到 tool 结果')
  return {
    problems,
    orphan: problems.filter(p => p.includes('孤儿')).length,
    empty: problems.filter(p => p.includes('空')).length,
    order: problems.filter(p => !p.includes('孤儿') && !p.includes('空')).length,
  }
}

/** 结尾留一个「当前轮 user」的对话（模拟 pre-step 触发时历史的样子） */
function pendingConversation(turns, toolChars) {
  const out = conversation(turns, toolChars)
  out.push({
    type: 'user/message',
    message: {
      id: `u${turns + 1}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: `第 ${turns + 1} 轮：接着干` }],
    },
  })
  return out
}

/** 一个真人轮里连续跑 N 次工具调用（每对 assistant tool-call + tool 结果） */
function toolChainConversation(calls, toolChars) {
  const out = [
    { type: 'system/message', message: { id: 'sys', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S'.repeat(9000) }] } },
    { type: 'developer/message', message: { id: 'inj', role: 'developer', source: { kind: 'inject', plugin: 'dsh-speak' }, content: [{ type: 'text', text: '【注入】根页/规矩/记忆'.repeat(200) }] } },
    { type: 'user/message', message: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第 1 轮：长任务，工具要跑很多下' }] } },
  ]
  for (let i = 1; i <= calls; i++) {
    out.push({ type: 'assistant/message', message: { id: `at${i}`, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: `call_${i}`, name: 'bash', arguments: '{"command":"dir"}' }] } })
    out.push({ type: 'tool/result', message: { id: `tr${i}`, role: 'tool', toolCallId: `call_${i}`, source: { kind: 'tool', toolName: 'bash' }, content: [{ type: 'text', text: `输出${i}:` + '工'.repeat(toolChars) }] } })
  }
  return out
}

/** 「永远不变的前缀」：system + 每轮注入块（模拟根页/说话规矩/人设卡/记忆） */
function templateMessages() {
  return [
    { id: 'vsys', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S'.repeat(4000) }] },
    { id: 'vinj1', role: 'developer', source: { kind: 'inject', plugin: 'dsh-speak' }, content: [{ type: 'text', text: '根页+说话规矩'.repeat(120) }] },
    { id: 'vinj2', role: 'user', source: { kind: 'injected', plugin: 'dsh-misa-soul' }, content: [{ type: 'text', text: '人设卡+记忆'.repeat(120) }] },
  ]
}

function turnsMessages(from, to) {
  const out = []
  for (let i = from; i <= to; i++) {
    out.push({ id: `vu${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `第 ${i} 轮：做点事` }] })
    out.push({ id: `va${i}`, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: `第 ${i} 轮结论：` + '结'.repeat(300) }] })
  }
  return out
}

/** 按规划把若干段替换成确定性占位（模拟插件落 surface） */
function applyPlanToMessages(messages, plan, archiveName = 'dropped-x.jsonl') {
  const out = []
  let cursor = 0
  for (const run of plan.runs) {
    for (; cursor < run.start; cursor++) out.push(messages[cursor])
    const dropped = messages.slice(run.start, run.end + 1)
    const parts = [buildPlaceholder(dropped, archiveName), ...buildToolDigest(dropped)]
    out.push(makePlaceholderMessage(parts.join('\n')))
    cursor = run.end + 1
  }
  for (; cursor < messages.length; cursor++) out.push(messages[cursor])
  return out
}

/** 造一个带闲置归档的真实装配（trim 那个 pre-step 一起挂上，走真钩子） */
function setupIdleWith(tag, buildFn, { lastActivityOffsetMs = 0, cfgOver = {} } = {}) {
  const work = setupWork(tag)
  const session = makeFakeSession(buildFn)
  session.lastActivityAt = Date.now() - lastActivityOffsetMs
  const cfg = resolveConfig({ workspace: work, archiveDir: path.join(work, 'archive'), ...cfgOver })
  const meter = { measure: () => ({ pct: 20, tokens: 209715, window: 1048576, source: 'bench-idle' }) }
  const ctx = fakeCtx()
  const handoff = installHandoff(ctx, cfg)
  const idle = createIdleArchive(ctx, cfg, { handoff, appender: syncAppender })
  const trim = installTrim(ctx, cfg, { meter, handoff, idle, appender: syncAppender })
  return { work, session, cfg, ctx, handoff, idle, trim }
}

function setupIdle(tag, opts = {}) {
  return setupIdleWith(tag, () => pendingConversation(opts.turns ?? 6, opts.toolChars ?? 4000), opts)
}

function firePreStep(ctx, session) {
  return ctx.fire('agent/pre-step', { step: 1, agent: { session } })
}

function setupWork(tag) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `slim-bench-${tag}-`))
  writeText(path.join(work, '任务.md'), [
    '# 任务',
    '',
    '## 进行中',
    '',
    '- [2026-11-28] 把交接写成接续那种',
    '',
    '## 待办',
    '',
    '- [2026-11-29] 装进测试 profile 验一轮',
  ].join('\n'))
  writeText(path.join(work, 'shared', '接续.md'), [
    '# 接续',
    '',
    '## 没完的',
    '',
    '- [11-28 20:34] master：压缩从 70 压到 45',
    '',
    '## 刚完成',
    '',
    '- （没有）',
  ].join('\n'))
  return work
}

async function runScenario(tag, { pct, turns = 24, toolChars = 40000, cfgOver = {} }) {
  console.log(`\n=== ${tag} ===`)
  const work = setupWork(tag)
  const session = makeFakeSession(() => conversation(turns, toolChars))
  const before = stats(session)
  const cfg = resolveConfig({ workspace: work, archiveDir: path.join(work, 'archive'), ...cfgOver })
  const meter = { measure: () => ({ pct, tokens: Math.round(1048576 * pct / 100), window: 1048576, source: 'bench' }) }
  const ctx = fakeCtx()
  const handoff = installHandoff(ctx, cfg)
  const trim = installTrim(ctx, cfg, { meter, handoff, appender: syncAppender })
  const result = trim.trim({ session }, 1)
  const after = stats(session)
  return { session, before, after, ctx, trim, handoff, work, cfg, result }
}

// ---------------------------------------------------------------- A 正常
const a = await runScenario('A 正常会话（真实占用 40%，一刀不裁）', { pct: 40 })
eq('A · 没到起裁线不裁', a.result.trimmed, false)
eq('A · 消息条数不变', a.after.total, a.before.total)
eq('A · 用户说过的轮数全在', a.after.user, 24)
eq('A · 注入块没动', a.after.injected, a.before.injected)
eq('A · 工具输出一字没少', a.after.toolChars, a.before.toolChars)
eq('A · 一次 surface 替换都没做', a.session.appended.length, 0)
eq('A · 日志里没有裁剪记录', a.ctx.logs.filter(([lv]) => lv === 'info').length, 0)
eq('A · 没压缩就不写交接', fs.existsSync(a.cfg.handoffFile), false)
check('A · 总字数原样（约 100 万）', a.after.chars > 900000, `实际 ${a.after.chars}`)

// ---------------------------------------------------------------- B 95%
const b = await runScenario('B 灌到 95%（只许压最老的工具输出，压到 45% 左右）', { pct: 95 })
check('B · 真的动手了', b.session.appended.length > 0, `追加 ${b.session.appended.length} 条`)
eq('B · 每一次替换都只换 tool/result', b.session.appended.every(x => x.type === 'tool/result'), true)
eq('B · 替换都是单点原地替换', b.session.appended.every(x => x.opts?.surfaceOp?.op === 'replace'
  && x.opts.surfaceOp.startSeq === x.opts.surfaceOp.endSeq), true)
eq('B · 用户说过的轮数一条没少', b.after.user, 24)
eq('B · 注入块一条没少', b.after.injected, b.before.injected)
eq('B · system 还在', b.after.system, 1)
eq('B · assistant 正文一条没少', b.after.assistant, b.before.assistant)
const bSaved = b.before.toolChars - b.after.toolChars
check('B · 腾出的字数够到目标（95%→45% ≈ 50 万 token）', bSaved >= 300000, `实际腾出 ${bSaved}`)
check('B · 总字数相应变小', b.after.chars < b.before.chars - 300000, `${b.after.chars} vs ${b.before.chars}`)
check('B · 估算压到 ≤45%', b.result.estimatedAfterPct <= 45.5, `实际 ${b.result.estimatedAfterPct}`)
const prunedTexts = surfaceMessages(b.session).filter(m => classify(m) === 'tool' && JSON.stringify(m.content).includes('兜底压缩'))
check('B · 被压的都留了说明', prunedTexts.length === b.session.appended.length, `${prunedTexts.length} vs ${b.session.appended.length}`)
const lastTool = surfaceMessages(b.session).filter(m => classify(m) === 'tool').at(-1)
check('B · 当前轮最新那条工具输出没被压', !JSON.stringify(lastTool.content).includes('兜底压缩'))
const archiveDir = path.join(b.work, 'archive')
const archived = fs.existsSync(archiveDir) ? fs.readdirSync(archiveDir).filter(f => f.startsWith('dropped-')) : []
check('B · 原文本归档了（dropped-*.jsonl）', archived.length === 1, JSON.stringify(archived))
if (archived.length) {
  const lines = fs.readFileSync(path.join(archiveDir, archived[0]), 'utf8').trim().split('\n')
  const first = JSON.parse(lines[0])
  check('B · 归档里是压缩前的原文（4 万字）', String(first.message.content[0].text).length > 40000,
    `实际 ${String(first.message?.content?.[0]?.text || '').length}`)
  eq('B · 归档条数 = 压缩条数', lines.length, b.session.appended.length)
}
const bHandoff = readText(b.cfg.handoffFile)
check('B · 压缩后写了交接', bHandoff.includes('# 会话交接（压缩后自动写）'))
check('B · 交接写的是没完的活/下一步/最近干到哪',
  bHandoff.includes('## 没完的活') && bHandoff.includes('## 下一步') && bHandoff.includes('## 最近干到哪'))
check('B · 交接带任务账里的活', bHandoff.includes('把交接写成接续那种'))
check('B · 交接不带百分比', !/\d+(\.\d+)?%/.test(bHandoff))
check('B · 交接不写换会话', !/换(新)?会话/.test(bHandoff))
eq('B · 压一次只写一条交接', handoffWrites(b.cfg), 1)

// ---------------------------------------------------------------- C 70% 边界
const c = await runScenario('C 刚好 70%（起裁线，边界）', { pct: 70, turns: 24, toolChars: 40000 })
check('C · 到线就动手', c.session.appended.length > 0, `追加 ${c.session.appended.length} 条`)
check('C · 压完估算 ≤45%', c.result.estimatedAfterPct <= 45.5, `实际 ${c.result.estimatedAfterPct}`)
const c2 = await runScenario('C2 69%（不到线）', { pct: 69, turns: 8, toolChars: 40000 })
eq('C2 · 不到线一刀不砍', c2.session.appended.length, 0)
eq('C2 · 不到线不写交接', fs.existsSync(c2.cfg.handoffFile), false)

// ---------------------------------------------------------------- H 迟滞
console.log('\n=== H 迟滞 · 70 起压 → 压到 ≤45 → 低于 20 不动 → 涨回 70 才再压 ===')
const hWork = setupWork('hysteresis')
const hSession = makeFakeSession(() => conversation(30, 40000))
let hPct = 69
const hCfg = resolveConfig({ workspace: hWork, archiveDir: path.join(hWork, 'archive') })
const hMeter = { measure: () => ({ pct: hPct, tokens: Math.round(1048576 * hPct / 100), window: 1048576, source: 'bench-h' }) }
const hCtx = fakeCtx()
const hHandoff = installHandoff(hCtx, hCfg)
const hTrim = installTrim(hCtx, hCfg, { meter: hMeter, handoff: hHandoff, appender: syncAppender })

const h1 = hTrim.trim({ session: hSession }, 1)
eq('H · 69% 不压', [h1.trimmed, hSession.appended.length, handoffWrites(hCfg)], [false, 0, 0])

hPct = 70
const h2 = hTrim.trim({ session: hSession }, 2)
check('H · 70% 触发压缩', h2.trimmed === true)
check('H · 压到 ≤45%', h2.estimatedAfterPct <= 45.5, `实际 ${h2.estimatedAfterPct}`)
const hAppendsAfterFirst = hSession.appended.length
eq('H · 这次压缩写了一条交接', handoffWrites(hCfg), 1)

hPct = 19
const h3 = hTrim.trim({ session: hSession }, 3)
eq('H · 压完 19% 后续轮次不再触发', [h3.trimmed, hSession.appended.length], [false, hAppendsAfterFirst])
eq('H · 19% 不重复写交接', handoffWrites(hCfg), 1)

hPct = 70
const h4 = hTrim.trim({ session: hSession }, 4)
check('H · 涨回 70% 才再触发', h4.trimmed === true)
check('H · 第二次压缩又压掉了新的工具输出', hSession.appended.length > hAppendsAfterFirst,
  `${hAppendsAfterFirst} → ${hSession.appended.length}`)
eq('H · 第二次压缩再写一条交接（一压一条，不写两遍）', handoffWrites(hCfg), 2)
check('H · 交接正文仍然是接续式', readText(hCfg.handoffFile).includes('## 没完的活'))

// ---------------------------------------------------------------- I 闲置门槛
console.log('\n=== I 闲置门槛 · 19 分钟不裁，20 分钟才归档 ===')
const iIdle = setupIdle('idle-gate', { turns: 6, toolChars: 4000, lastActivityOffsetMs: 19 * 60e3 + 5000 })
const iBefore = stats(iIdle.session)
await firePreStep(iIdle.ctx, iIdle.session)
eq('I · 19 分钟不动：一条不裁', [iIdle.idle.stats.archives, iIdle.session.appended.length], [0, 0])
eq('I · 19 分钟不动：消息条数不变', stats(iIdle.session).total, iBefore.total)
eq('I · 19 分钟不动：不写交接', fs.existsSync(iIdle.cfg.handoffFile), false)
iIdle.session.lastActivityAt = Date.now() - 20 * 60e3 - 5000
await firePreStep(iIdle.ctx, iIdle.session)
check('I · 20 分钟才动', iIdle.idle.stats.archives === 1 && iIdle.session.appended.length > 0,
  `archives=${iIdle.idle.stats.archives} appended=${iIdle.session.appended.length}`)
eq('I · 归档后写一次交接', handoffWritesAll(iIdle.cfg), 1)
eq('I · 交接写明是闲置触发', readText(iIdle.cfg.handoffFile).includes('闲置 20 分钟归档'), true)

// ---------------------------------------------------------------- J 归档体检
console.log('\n=== J 归档后还能正常对话（孤儿 / 空消息 / 顺序） ===')
const jMsgs = surfaceMessages(iIdle.session)
const jAudit = auditMessages(jMsgs)
eq('J · 没有孤儿 tool 结果', jAudit.orphan, 0)
eq('J · 没有空 assistant / 空 content', jAudit.empty, 0)
eq('J · 角色顺序合法（tool-call 成对、user 不插中间）', jAudit.order, 0)
check('J · 体检问题清单为空', jAudit.problems.length === 0, JSON.stringify(jAudit.problems))
const jLast = jMsgs[jMsgs.length - 1]
eq('J · 最后一条是当前轮的 user', [jLast?.role, jLast?.content?.[0]?.text], ['user', '第 7 轮：接着干'])
eq('J · 当前轮完整（末尾没有多出空消息）', jMsgs.filter(m => classify(m) === 'user').length, 2)
eq('J · 注入块一条不少', stats(iIdle.session).injected, iBefore.injected)
eq('J · system 还在', stats(iIdle.session).system, 1)
check('J · 归档后消息条数变少', stats(iIdle.session).total < iBefore.total, `${iBefore.total} → ${stats(iIdle.session).total}`)

// ---------------------------------------------------------------- M 不误伤
console.log('\n=== M 不误伤：最近 2 轮 / 当前轮 / 最近工具对 ===')
const mUserTexts = jMsgs.filter(m => classify(m) === 'user').map(m => m.content[0].text)
eq('M · 最近 2 轮真人对话都在', mUserTexts, ['第 6 轮：帮我看下这个东西', '第 7 轮：接着干'])
check('M · 最近工具对（call_6 + tr6）都在', jMsgs.some(m => m.role === 'assistant'
  && Array.isArray(m.content) && m.content.some(b => b && b.id === 'call_6'))
  && jMsgs.some(m => m.role === 'tool' && m.id === 'tr6'))
const mPlaceholder = jMsgs.find(m => m.source?.kind === 'slim-context')
check('M · 被裁的老内容留了索引占位', Boolean(mPlaceholder) && mPlaceholder.content[0].text.includes('已裁 20 条'),
  mPlaceholder ? mPlaceholder.content[0].text.slice(0, 80) : '没有占位')
check('M · 占位里带被裁工具输出的一行摘要', Boolean(mPlaceholder) && mPlaceholder.content[0].text.includes('原文在归档'))

// ---------------------------------------------------------------- K 停工具后接话
console.log('\n=== K 停了工具之后还能接话 ===')
iIdle.session.append('user/message', {
  message: { id: 'u8', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '下一轮普通请求' }] },
})
iIdle.session.append('assistant/message', {
  message: { id: 'a8', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '收到，接着说' }] },
})
const kMsgs = surfaceMessages(iIdle.session)
const kAudit = auditMessages(kMsgs)
eq('K · 停工具后接话：没有孤儿 tool 结果', kAudit.orphan, 0)
eq('K · 停工具后接话：没有空消息', kAudit.empty, 0)
eq('K · 停工具后接话：角色顺序合法', kAudit.order, 0)
check('K · 新一问一答都在', kMsgs.at(-2)?.content?.[0]?.text === '下一轮普通请求'
  && kMsgs.at(-1)?.content?.[0]?.text === '收到，接着说')
check('K · 老工具输出摘要还在（停工具不是删对话）', kMsgs.some(m => m.source?.kind === 'slim-context'
  && m.content[0].text.includes('原文在归档')))

// ---------------------------------------------------------------- L 只归档一次
console.log('\n=== L 同一段闲置连续跑三次 pre-step，只归档一次 ===')
const lIdle = setupIdle('idle-once', { turns: 6, toolChars: 4000, lastActivityOffsetMs: 20 * 60e3 + 5000 })
await firePreStep(lIdle.ctx, lIdle.session)
const lAppended = lIdle.session.appended.length
eq('L · 第一次归档了', lIdle.idle.stats.archives, 1)
await firePreStep(lIdle.ctx, lIdle.session)
await firePreStep(lIdle.ctx, lIdle.session)
eq('L · 连跑三次归档次数还是 1', lIdle.idle.stats.archives, 1)
eq('L · 第二次起 append 次数为 0', lIdle.session.appended.length, lAppended)
const lState = JSON.parse(readText(lIdle.cfg.idleStateFile)).sessions[lIdle.session.id]
eq('L · state 里记了已归档 + 水位线', [lState.archived, lState.watermarkSeq > 0], [true, true])
eq('L · 交接只写一次', handoffWritesAll(lIdle.cfg), 1)

// ---------------------------------------------------------------- N 任务.md 办完
console.log('\n=== N 事件结束 · 任务.md 某条从进行中改成已完成 ===')
const nIdle = setupIdle('task-done', { turns: 6, toolChars: 2000, lastActivityOffsetMs: 0 })
await firePreStep(nIdle.ctx, nIdle.session)
eq('N · 第一次只记任务快照，不归档', [nIdle.idle.stats.archives, nIdle.session.appended.length], [0, 0])
writeText(path.join(nIdle.work, '任务.md'), [
  '# 任务', '', '## 进行中', '', '- [2026-11-29] 装进测试 profile 验一轮',
  '', '## 已完成', '', '- [2026-11-28] 把交接写成接续那种',
].join('\n'))
await firePreStep(nIdle.ctx, nIdle.session)
check('N · 任务.md 某条改完成 → 立即归档（没等 20 分钟）',
  nIdle.idle.stats.archives === 1 && nIdle.session.appended.length > 0,
  `archives=${nIdle.idle.stats.archives} appended=${nIdle.session.appended.length}`)
eq('N · 触发记的是任务办完', nIdle.idle.stats.triggers['task-done'], 1)
eq('N · 交接写明任务.md 办完', readText(nIdle.cfg.handoffFile).includes('任务.md 办完'), true)
eq('N · 归档后消息体检通过', auditMessages(surfaceMessages(nIdle.session)).problems, [])

// ---------------------------------------------------------------- O 主人说办完
console.log('\n=== O 事件结束 · 主人说「好了，就这样」+ 本轮动过工具 ===')
const oBuild = () => {
  const base = conversation(5, 3000)
  base.push({ type: 'user/message', message: { id: 'u6', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '好了，就这样' }] } })
  base.push({ type: 'assistant/message', message: { id: 'at6', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: 'call_6', name: 'bash', arguments: '{}' }] } })
  base.push({ type: 'tool/result', message: { id: 'tr6', role: 'tool', toolCallId: 'call_6', source: { kind: 'tool', toolName: 'bash' }, content: [{ type: 'text', text: '输出6:' + '工'.repeat(3000) }] } })
  return base
}
const oIdle = setupIdleWith('done-words', oBuild, { lastActivityOffsetMs: 0 })
await firePreStep(oIdle.ctx, oIdle.session)
eq('O · 主人说办完 + 本轮有工具调用 → 归档一次', oIdle.idle.stats.archives, 1)
eq('O · 触发记的是主人说办完', oIdle.idle.stats.triggers['user-done'], 1)
oIdle.session.append('assistant/message', { message: { id: 'a6', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '好，收工' }] } })
oIdle.session.append('user/message', { message: { id: 'u7', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '再聊会儿' }] } })
oIdle.session.append('assistant/message', { message: { id: 'a7', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '行' }] } })
const oAppended = oIdle.session.appended.length
await firePreStep(oIdle.ctx, oIdle.session)
eq('O · 下一条普通闲聊（没工具调用）不触发归档', [oIdle.idle.stats.archives, oIdle.session.appended.length], [1, oAppended])
eq('O · 归档后消息体检通过', auditMessages(surfaceMessages(oIdle.session)).problems, [])

// ---------------------------------------------------------------- P 水位线
console.log('\n=== P 重复触发不二次归档（水位线只往前推） ===')
const pAppended = nIdle.session.appended.length
const pWatermark = JSON.parse(readText(nIdle.cfg.idleStateFile)).sessions[nIdle.session.id].watermarkSeq
await firePreStep(nIdle.ctx, nIdle.session)
await firePreStep(nIdle.ctx, nIdle.session)
eq('P · 任务.md 没再变：不重复归档', [nIdle.idle.stats.archives, nIdle.session.appended.length], [1, pAppended])
writeText(path.join(nIdle.work, '任务.md'), [
  '# 任务', '', '## 进行中', '', '（没有）', '', '## 已完成', '',
  '- [2026-11-28] 把交接写成接续那种', '- [2026-11-29] 装进测试 profile 验一轮',
].join('\n'))
await firePreStep(nIdle.ctx, nIdle.session)
eq('P · 再触发一次但老内容已归档过：append 不再涨', [nIdle.idle.stats.archives, nIdle.session.appended.length], [1, pAppended])
const pWatermark2 = JSON.parse(readText(nIdle.cfg.idleStateFile)).sessions[nIdle.session.id].watermarkSeq
eq('P · 水位线不回头', pWatermark2, pWatermark)

// ---------------------------------------------------------------- Q 工具批次归档
console.log('\n=== Q 一轮 12 次工具调用 → 老批次归档，保留最近 3 对 ===')
const qIdle = setupIdleWith('tool-batch', () => toolChainConversation(12, 500), { lastActivityOffsetMs: 0 })
const qBefore = stats(qIdle.session)
await firePreStep(qIdle.ctx, qIdle.session)
check('Q · 一轮 12 次工具调用：动手归档', qIdle.idle.stats.archives === 1 && qIdle.session.appended.length > 0,
  `archives=${qIdle.idle.stats.archives} appended=${qIdle.session.appended.length}`)
eq('Q · 老批次 9 对被归档', qIdle.idle.stats.lastToolBatch?.droppedPairs, 9)
eq('Q · 保留最近 3 对', qIdle.idle.stats.lastToolBatch?.keptPairs, 3)
eq('Q · 触发记的是工具批次', qIdle.idle.stats.triggers['tool-batch'], 1)
const qMsgs = surfaceMessages(qIdle.session)
const qAudit = auditMessages(qMsgs)
eq('Q · 只剩 3 条工具结果', qMsgs.filter(m => m.role === 'tool').length, 3)
eq('Q · 孤儿 tool 结果 0', qAudit.orphan, 0)
eq('Q · 空消息 0', qAudit.empty, 0)
eq('Q · 顺序问题 0', qAudit.order, 0)
check('Q · 当前真人轮的 user 还在', qMsgs.some(m => m.role === 'user' && m.content[0].text.includes('长任务')))
eq('Q · 注入块一条不少', stats(qIdle.session).injected, qBefore.injected)
eq('Q · system 还在', stats(qIdle.session).system, 1)
check('Q · 原位有索引占位', qMsgs.some(m => m.source?.kind === 'slim-context' && m.content[0].text.includes('已裁')))
eq('Q · 交接写明是工具批次触发', readText(qIdle.cfg.handoffFile).includes('工具批次归档'), true)

// ---------------------------------------------------------------- R 不到门槛
console.log('\n=== R 一轮只有 7 次工具调用（不到门槛）→ 一条不动 ===')
const rIdle = setupIdleWith('tool-batch-small', () => toolChainConversation(7, 500), { lastActivityOffsetMs: 0 })
await firePreStep(rIdle.ctx, rIdle.session)
eq('R · 不到门槛一条不动', [rIdle.idle.stats.archives, rIdle.session.appended.length], [0, 0])
eq('R · 规划判定没到门槛', planToolBatchArchive(surfaceMessages(rIdle.session), {}).qualified, false)
eq('R · 工具结果还是 7 条', surfaceMessages(rIdle.session).filter(m => m.role === 'tool').length, 7)

// ---------------------------------------------------------------- S 归档后追问
console.log('\n=== S 工具批次归档后追问 + 又一次工具调用 → 体检全 0 ===')
qIdle.session.append('user/message', { message: { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '下一轮：问个事' }] } })
qIdle.session.append('assistant/message', { message: { id: 'at13', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: 'call_13', name: 'bash', arguments: '{}' }] } })
qIdle.session.append('tool/result', { message: { id: 'tr13', role: 'tool', toolCallId: 'call_13', source: { kind: 'tool', toolName: 'bash' }, content: [{ type: 'text', text: '输出13: ok' }] } })
qIdle.session.append('assistant/message', { message: { id: 'a2', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '答完了' }] } })
const sMsgs = surfaceMessages(qIdle.session)
const sAudit = auditMessages(sMsgs)
eq('S · 追问后孤儿 0', sAudit.orphan, 0)
eq('S · 追问后空消息 0', sAudit.empty, 0)
eq('S · 追问后顺序 0', sAudit.order, 0)
check('S · 新一问一答都在（user 还在、最后是答复）', sMsgs.some(m => m.role === 'user' && m.content[0].text === '下一轮：问个事')
  && sMsgs.at(-1)?.content?.[0]?.text === '答完了')
const sAppended = qIdle.session.appended.length
const sArchives = qIdle.idle.stats.archives
await firePreStep(qIdle.ctx, qIdle.session)
eq('S · 新一轮只有 1 对工具，不触发归档', [qIdle.idle.stats.archives, qIdle.session.appended.length], [sArchives, sAppended])

// ---------------------------------------------------------------- T 不重复归档
console.log('\n=== T 连续两次 pre-step 不重复归档（水位线） ===')
const tIdle = setupIdleWith('tool-batch-once', () => toolChainConversation(12, 500), { lastActivityOffsetMs: 0 })
await firePreStep(tIdle.ctx, tIdle.session)
const tAppended = tIdle.session.appended.length
eq('T · 第一次归档了', tIdle.idle.stats.archives, 1)
await firePreStep(tIdle.ctx, tIdle.session)
await firePreStep(tIdle.ctx, tIdle.session)
eq('T · 连续两次 pre-step 不重复归档', [tIdle.idle.stats.archives, tIdle.session.appended.length], [1, tAppended])
const tState = JSON.parse(readText(tIdle.cfg.idleStateFile)).sessions[tIdle.session.id]
eq('T · 水位线记下来了', tState.watermarkSeq > 0, true)
eq('T · 交接只写一次', handoffWritesAll(tIdle.cfg), 1)

// ---------------------------------------------------------------- U 真实会话回放
console.log('\n=== U 真实会话只读回放 · 工具批次归档 ===')
try {
  const SURFACE = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])
  const decodeFrames = (file) => {
    const buf = fs.readFileSync(file)
    const starts = []
    for (let i = 0; i + 4 <= buf.length; i++) {
      if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i)
    }
    const chunks = []
    for (let k = 0; k < starts.length; k++) {
      const slice = buf.subarray(starts[k], k + 1 < starts.length ? starts[k + 1] : buf.length)
      try { chunks.push(zlib.zstdDecompressSync(slice)) } catch {
        for (let cut = 1; cut <= 8; cut++) {
          try { chunks.push(zlib.zstdDecompressSync(slice.subarray(0, slice.length - cut))); break } catch { /* 半帧跳过 */ }
        }
      }
    }
    return Buffer.concat(chunks).toString('utf8').split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  }
  const asar = process.env.DSH_ASAR || 'F:\\dafeiyu\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\'
  const { deriveEventMessage } = await import('file:///' + asar.replace(/\\/g, '/') + 'dsh-session/lib/index.js')
  const reconstruct = (events) => {
    const out = []
    for (const ev of events) {
      if (!SURFACE.has(ev.type)) continue
      if (ev.type === 'developer/message' && ev.data?.message?.source?.kind === 'slim-context') continue
      if (ev.surfaceOp && ev.surfaceOp.op === 'replace') continue
      let msg
      try { msg = deriveEventMessage(ev) } catch { continue }
      if (msg) out.push(msg)
    }
    return out
  }
  const root = path.join(os.homedir(), '.dsh', 'sessions')
  const files = []
  for (const slug of fs.readdirSync(root, { withFileTypes: true })) {
    if (!slug.isDirectory()) continue
    const slugDir = path.join(root, slug.name)
    for (const idDir of fs.readdirSync(slugDir, { withFileTypes: true })) {
      if (!idDir.isDirectory()) continue
      const file = path.join(slugDir, idDir.name, 'session.v4.jsonl.zstd')
      if (!fs.existsSync(file)) continue
      files.push({ file, mtime: fs.statSync(file).mtimeMs })
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  let picked = null
  for (const entry of files) {
    if (Date.now() - entry.mtime < 10 * 60 * 1000) continue // 跳过还在跑的会话（工具对可能没落完）
    const msgs = reconstruct(decodeFrames(entry.file))
    const plan = planToolBatchArchive(msgs, {})
    if (plan.qualified && plan.droppedPairs > 0) { picked = { entry, msgs, plan }; break }
  }
  if (!picked) {
    console.log('  SKIP  U · 没找到工具调用 ≥8 的已结束会话')
  } else {
    const kept = picked.msgs.filter((_, i) => !picked.plan.candidate.includes(i))
    const uAudit = auditMessages(kept)
    eq('U · 真实会话回放 · 孤儿 tool 结果 0', uAudit.orphan, 0)
    eq('U · 真实会话回放 · 空消息 0', uAudit.empty, 0)
    eq('U · 真实会话回放 · 顺序问题 0', uAudit.order, 0)
    check('U · 归档段数 ≥1', picked.plan.runs.length >= 1, `实际 ${picked.plan.runs.length}`)
    eq('U · 保留最近 3 对', picked.plan.keepPairs, 3)
    console.log(`  INFO  U · 真实会话 ${path.basename(path.dirname(picked.entry.file))}: `
      + `${picked.msgs.length} 条消息 / ${picked.plan.completedCalls} 次工具调用 / `
      + `归档 ${picked.plan.droppedPairs} 对（${picked.plan.runs.length} 段 / ${picked.plan.droppedCount} 条），`
      + `保留 ${picked.plan.keepPairs} 对，孤儿 ${uAudit.orphan}`)
  }
} catch (error) {
  console.log(`  SKIP  U · 真机回放跑不了：${error?.message || error}`)
}

// ---------------------------------------------------------------- V 稳定前缀模板
console.log('\n=== V 稳定前缀模板 · 连续 5 次压缩逐段 hash ===')
let vMsgs = [...templateMessages(), ...turnsMessages(1, 12)]
const vRows = []
for (let round = 1; round <= 5; round++) {
  const plan = planIdleArchive(vMsgs, { idleKeepTurns: 2 })
  check(`V · 第 ${round} 次压缩确实动了`, plan.runs.length >= 1, `runs=${plan.runs.length}`)
  const before = vMsgs
  const after = applyPlanToMessages(before, plan)
  const cost = compressionCost(before, after)
  const seg = segmentMessages(after)
  const firstPlaceholder = seg.placeholders[0]
  const placeholderPos = after.findIndex(m => classify(m) === 'placeholder')
  check(`V · 第 ${round} 次占位在模板之后`, placeholderPos >= seg.templateEnd,
    `pos=${placeholderPos} templateEnd=${seg.templateEnd}`)
  vRows.push({
    round,
    templateHash: hashSegment(seg.template),
    firstPlaceholderHash: firstPlaceholder ? hashSegment([firstPlaceholder]) : '',
    templateStable: cost.templateStable,
    templateChars: seg.templateChars,
    templateShare: cost.templateShare,
    recalcChars: cost.recalcChars,
    recalcTokens: cost.recalcTokens,
    totalChars: cost.totalCharsBefore,
    placeholderCount: seg.placeholders.length,
  })
  console.log(`  INFO  V · 第 ${round} 次：模板 ${seg.templateChars} 字（占 ${cost.templateShare}%）`
    + `｜模板 hash ${hashSegment(seg.template).slice(0, 10)}`
    + `｜首个占位 hash ${firstPlaceholder ? hashSegment([firstPlaceholder]).slice(0, 10) : '-'}`
    + `｜重算 ${cost.recalcChars} 字 ≈ ${cost.recalcTokens} token｜占位 ${seg.placeholders.length} 个`)
  vMsgs = after.concat(turnsMessages(13 + (round - 1) * 2, 14 + (round - 1) * 2))
}
eq('V · 模板段 5 次 hash 全同', new Set(vRows.map(r => r.templateHash)).size, 1)
eq('V · 模板段每次都判为稳定', vRows.every(r => r.templateStable), true)
eq('V · 同一位置占位 5 次 hash 全同', new Set(vRows.map(r => r.firstPlaceholderHash)).size, 1)
check('V · 模板字数 > 0 且占比合理', vRows[0].templateChars > 0 && vRows[0].templateShare > 5,
  JSON.stringify({ chars: vRows[0].templateChars, share: vRows[0].templateShare }))
check('V · 每次压缩重算字符数 > 0 且小于压缩前总量', vRows.every(r => r.recalcChars > 0 && r.recalcChars < r.totalChars),
  JSON.stringify(vRows.map(r => [r.recalcChars, r.totalChars])))
const vPh1 = makePlaceholderMessage(buildPlaceholder([{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '同一段' }] }], 'dropped-x.jsonl'))
const vPh2 = makePlaceholderMessage(buildPlaceholder([{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '同一段' }] }], 'dropped-x.jsonl'))
eq('V · 同一段内容压两次：占位字节完全一致', JSON.stringify(vPh1), JSON.stringify(vPh2))
check('V · 占位文案不带日期/随机号', !vPh1.content[0].text.includes('dropped-2026')
  && /^slim-[0-9a-f]{16}$/.test(vPh1.id))

// ---------------------------------------------------------------- D 纯函数一致性
console.log('\n=== D · 纯函数与插件路径一致 ===')
const dMsgs = surfaceMessages(b.session)
const dPlan = planToolPrune(dMsgs, { digestChars: 200, needChars: 0 })
check('D · planToolPrune 不会挑中非 tool 消息', dPlan.prune.every(i => classify(dMsgs[i]) === 'tool'))
const dTrim = planTrim(dMsgs, {})
eq('D · 默认 planTrim 一条不裁', dTrim.droppedCount, 0)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
