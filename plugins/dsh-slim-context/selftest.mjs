/**
 * dsh-slim-context selftest —— 不需要 DSH 进程，直接跑：
 *   $env:ELECTRON_RUN_AS_NODE='1'; & "F:\dafeiyu\DeepSeek Harness.exe" selftest.mjs
 *
 * 覆盖：裁剪（归类/8 轮/工具对/maxChars/占位/toolDigest/归档/开关）、
 *       测量（tokenMeter/projections/usage/会话文件/zstd）、
 *       交接（档位/整份重写/幂等/持久化/原子写）、
 *       首轮注入（任务.md/接续.md/最多 6 行/只注入一次）、
 *       告警（轮次/阈值/绝对线/去重/推送/历史/收件箱）、
 *       装配（每个模块单独 false 关掉、关掉一个不影响别的）。
 * 全程用临时目录，不碰 shared/ 真文件。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  DEFAULTS, planTrim as planTrimBase, planToolPrune, pruneToolMessage,
  classify, buildPlaceholder, buildToolDigest, messageChars,
  pruneByKind, tfidfTopLines,
} from './lib/plan.mjs'
import { appendDropped } from './lib/archive.mjs'
import { resolveConfig, apply } from './index.js'
import { createMeter, measure, scanSessionFile, decodeZstdFrames, clearCaches } from './lib/meter.mjs'
import { buildHandoffText, createHandoff, installHandoff, HANDOFF_DEFAULTS } from './lib/handoff.mjs'
import { buildBrief, installBoot } from './lib/boot.mjs'
import {
  ALARM_DEFAULTS, stepRound, thresholdForRound, decide, alertKey, composeAlert,
  createAlarm, installAlarm, writeInbox, readState,
} from './lib/alarm.mjs'
import { installTrim, makePlaceholderMessage } from './lib/trim.mjs'
import { installSafeAppend } from './lib/safe-append.mjs'
import {
  parseSavedChars, savedTokensFromChars, parseHitRate, parseRetrieves,
  retrieveFromDropped, bumpRetrieves, readRetrieves, installPanel,
} from './lib/panel.mjs'
import {
  splitStablePrefix, segmentMessages, compressionCost, templateIndexSet,
} from './lib/prefix.mjs'
import {
  IDLE_DEFAULTS, normalizeIdle, planIdleArchive, planToolBatchArchive, createIdleArchive,
  detectDoneWords, diffTaskDone, parseTaskStatus, turnHasToolCall,
} from './lib/idle.mjs'

let pass = 0
let fail = 0
const tmpDirs = []

/**
 * 老的固定预算模式（recentTurns + maxChars）现在必须显式 mode:'turns' 才生效。
 * 下面这一堆历史用例都按老语义写，所以统一补上 mode。
 */
const planTrim = (messages, options = {}) => planTrimBase(messages, { mode: 'turns', ...options })

function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`) }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}
function tmpWorkspace(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `slim-ctx-${tag}-`))
  tmpDirs.push(dir)
  return dir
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

/** 假 ctx：记录 on 注册的事件、执行 effect、inject 时把服务递过去 */
function makeCtx(services = {}) {
  const handlers = new Map()
  const effects = []
  const sections = []
  if (services.systemPrompt && !services.systemPrompt.section) {
    services.systemPrompt.section = (opts) => { sections.push(opts); return { dispose() {} } }
  }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: (n) => services[n] ?? null,
    on: (ev, fn) => {
      if (!handlers.has(ev)) handlers.set(ev, [])
      handlers.get(ev).push(fn)
    },
    effect: (fn) => {
      const d = fn()
      effects.push(d)
      return () => { if (typeof d === 'function') d() }
    },
    inject: (deps, cb) => {
      const guard = {
        get: (n) => services[n] ?? null,
        effect: (fn) => {
          const d = fn()
          effects.push(d)
          return () => { if (typeof d === 'function') d() }
        },
      }
      try { cb(guard) } catch {}
    },
  }
  return { ctx, handlers, effects, sections, services }
}

async function fire(handlers, type, ...args) {
  const out = []
  for (const fn of handlers.get(type) || []) {
    try {
      out.push(await fn(...args))
    } catch (e) {
      out.push({ error: String(e?.message || e) })
    }
  }
  return out
}

/** 假 surface 会话：按 DSH 语义实现 surface / eventAt / deriveEventMessage / append，供 trim 真跑用。 */
function makeSurfaceSession(messages, id = 'session-surface') {
  const events = []
  const nodes = []
  let seq = 0
  for (const message of messages) {
    events.push({ type: 'message', seq, data: { message } })
    nodes.push(seq)
    seq++
  }
  const bySeq = new Map(events.map(e => [e.seq, e]))
  return {
    id,
    events,
    surface: { get nodes() { return nodes.slice() } },
    eventAt(s) { return bySeq.get(s) },
    deriveEventMessage(ev) { return ev?.data?.message },
    append(type, data, opts) {
      // 照 DSH 的真实校验来：developer/message 的 data.turn 必须是非负安全整数。
      // 2026-11-28 事故：插件 append 时不带 turn，整条会话之后每次发言都被打回，一个字都说不出。
      if (type === 'developer/message' && !(Number.isSafeInteger(data?.turn) && data.turn >= 0)) {
        throw new Error('developer/message turn must be a non-negative safe integer')
      }
      const event = { type, seq: seq++, data }
      events.push(event)
      bySeq.set(event.seq, event)
      if (opts?.surfaceOp?.op === 'replace') {
        const at = nodes.indexOf(opts.surfaceOp.startSeq)
        const drop = nodes.filter(s => s >= opts.surfaceOp.startSeq && s <= opts.surfaceOp.endSeq)
        nodes.splice(at, drop.length, event.seq)
      } else {
        nodes.push(event.seq)
      }
      return event
    },
  }
}

/** 造一段「每轮一次大工具输出」的对话（默认 24 轮 × 4 万字，约 100 万字） */
function bigConversation(turns = 24, toolChars = 40000) {
  const out = [sys(), injected()]
  for (let i = 1; i <= turns; i++) {
    out.push(user(i), toolCallAssistant(i), toolResult(i, `输出${i}:` + '工'.repeat(toolChars)), assistant(i, `第 ${i} 轮结论`))
  }
  out.push(user(turns + 1))
  return out
}

const sys = (id = 's0') => ({ id, role: 'system', source: { kind: 'system-prompt', sessionId: 's1' }, content: [{ type: 'text', text: 'SYSTEM PROMPT' }] })
const injected = (id = 'inj1') => ({ id, role: 'user', source: { kind: 'injected', plugin: 'dsh-speak' }, content: [{ type: 'text', text: '【注入】根页/规矩' }] })
const user = (i, text) => ({ id: `u${i}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: text ?? `用户第 ${i} 轮问题` }] })
const assistant = (i, text) => ({ id: `a${i}`, role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: text ?? `回答 ${i}` }] })
const toolCallAssistant = i => ({ id: `at${i}`, role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'tool-call', id: `call_${i}`, name: 'read', arguments: '{}' }] })
const toolResult = (i, text) => ({ id: `tr${i}`, role: 'tool', toolCallId: `call_${i}`, source: { kind: 'tool', toolName: 'read' }, content: [{ type: 'text', text: text ?? `工具结果 ${i}` }] })

// ================================================================ 1. 裁剪
console.log('=== 1. 裁剪 · 归类 ===')
eq('system', classify(sys()), 'system')
eq('注入块', classify(injected()), 'injected')
eq('真 user', classify(user(1)), 'user')
eq('assistant', classify(assistant(1)), 'assistant')
eq('带工具调用的 assistant', classify(toolCallAssistant(1)), 'assistant-tool')
eq('工具结果', classify(toolResult(1)), 'tool')

console.log('\n=== 2. 裁剪 · 默认 8 轮 / 工具对 / maxChars / toolDigest ===')
eq('DEFAULTS.recentTurns', DEFAULTS.recentTurns, 8)
const tenTurns = [sys(), injected()]
for (let i = 1; i <= 10; i++) tenTurns.push(user(i), assistant(i))
const p8 = planTrim(tenTurns)
eq('第 1 轮被裁', p8.keep[2], false)
eq('第 3 轮保留（最后 8 轮从第 3 轮起）', p8.keep[6], true)
eq('最后一轮保留', p8.keep[21], true)
eq('system 保留', p8.keep[0], true)

const withTool = [sys(), user(1), assistant(1), user(2), toolCallAssistant(9), toolResult(9), user(3), assistant(3)]
const p3 = planTrim(withTool, { recentTurns: 1 })
eq('工具调用保留', p3.keep[4], true)
eq('工具结果保留', p3.keep[5], true)
eq('工具对 != 被裁区间', p3.runs.some(r => r.start <= 4 && r.end >= 5), false)

const twelve2 = [sys(), user(1), assistant(1), user(2), assistant(2), user(3), assistant(3), user(4), assistant(4), user(5), assistant(5), user(6)]
const p4 = planTrim(twelve2, { maxMessages: 10, recentTurns: 4 })
eq('maxMessages · 保留 system', p4.keep[0], true)
eq('maxMessages · 保留的对话条数', twelve2.filter((m, i) => p4.keep[i] && m.role !== 'system').length, 10)
eq('maxMessages · 砍掉条数', p4.droppedCount, 1)

const longText = '长'.repeat(3000)
const bigTurns = [sys()]
for (let i = 1; i <= 12; i++) bigTurns.push(user(i, `${i}: ${longText}`), assistant(i, longText))
const p6 = planTrim(bigTurns, { recentTurns: 8, maxChars: 20000 })
// 新契约：最近 8 轮是硬保底，字数上限只能砍更老的轮，砍不动就认（不许为了字数把 8 轮砍没）
const bigUserIdx = []
for (let i = 0; i < bigTurns.length; i++) if (classify(bigTurns[i]) === 'user') bigUserIdx.push(i)
let p6FloorKept = 0
for (let i = bigUserIdx[bigUserIdx.length - 8]; i < bigTurns.length; i++) if (p6.keep[i]) p6FloorKept++
eq('maxChars · 最近 8 轮一条不丢', p6FloorKept, bigTurns.length - bigUserIdx[bigUserIdx.length - 8])
eq('maxChars · 比 8 轮更老的轮被砍掉', p6.keep[1], false)
eq('maxChars · 当前轮保留', p6.keep[23], true)
const p6b = planTrim(bigTurns, { recentTurns: 8, maxChars: 1e9 })
eq('maxChars · 预算够时历史一条不砍', p6b.droppedCount, 0)

console.log('\n=== 3. 裁剪 · 索引占位 / 工具摘要 ===')
const mixed = [user(1, '你好呀先看下这个插件的消息是怎么发的'), assistant(1, '收到我这边先查一下源码'), user(2, '那就动手吧'), assistant(2, '好'), toolResult(3, '工具原始输出很长很长'.repeat(3))]
const note = buildPlaceholder(mixed, 'C:\\Users\\Administrator\\.dsh\\slim-context\\dropped-20261128.jsonl')
check('占位 · 写了几条', note.includes('已裁 5 条'))
check('占位 · 分了用户', note.includes('用户 2'))
check('占位 · 分了助手', note.includes('助手 2'))
check('占位 · 分了工具', note.includes('工具 1'))
check('占位 · 不写日期文件名（确定性）', note.includes('dropped-*.jsonl') && !note.includes('20261128'))
const snippets = [...note.matchAll(/[「]([^」]*)[」]/g)].map(m => m[1])
check('占位 · 摘要片段都 ≤ 20 字（含省略号）', snippets.every(s => s.length <= 21), JSON.stringify(snippets))

const twoTools = [sys(), user(1), toolCallAssistant(1), toolResult(1, '第一行内容'.repeat(40)), user(2), toolCallAssistant(2), toolResult(2, '第二次工具输出'), user(3), assistant(3)]
const p7 = planTrim(twoTools, { recentTurns: 1 })
const dropped7 = []
for (const run of p7.runs) for (let i = run.start; i <= run.end; i++) dropped7.push(twoTools[i])
const digest = buildToolDigest(dropped7)
eq('toolDigest · 只给被裁的工具输出出摘要', digest.length, 1)
check('toolDigest · 带工具名', digest[0].startsWith('read →'))
check('toolDigest · 带前 80 字', digest[0].includes('第一行内容'))
check('toolDigest · 带总字数', /共 \d+ 字/.test(digest[0]))
check('toolDigest · 提示原文在归档', digest[0].includes('原文在归档'))
eq('toolDigest · 最近那对工具没被裁', p7.keep[5] && p7.keep[6], true)

console.log('\n=== 4. 裁剪 · 逐条开关 / 归档 / 占位不二次裁 ===')
const offTurns = planTrim(tenTurns, { keepRecentTurns: false, maxChars: 0 })
eq('关掉 keepRecentTurns 后只剩 system+注入+当前轮', offTurns.droppedCount, tenTurns.length - 4)
const offSystem = planTrim(tenTurns, { keepSystem: false })
eq('关掉 keepSystem 后 system 也会被裁', offSystem.keep[0], false)
const offTool = planTrim(withTool, { recentTurns: 1, keepLastTool: false })
eq('关掉 keepLastTool 后工具对跟着被裁', offTool.keep[4], false)

const tmpArch = tmpWorkspace('archive')
const p9 = planTrim(tenTurns, { recentTurns: 2 })
const dropped = []
for (const run of p9.runs) for (let i = run.start; i <= run.end; i++) dropped.push({ seq: i, reason: p9.reasons[i] || 'trimmed', message: tenTurns[i] })
const res = appendDropped({ dir: tmpArch, sessionId: 'session-test-1', entries: dropped })
eq('归档 · 条数', res.count, dropped.length)
const lines9 = fs.readFileSync(res.file, 'utf8').trim().split('\n')
eq('归档 · 文件行数', lines9.length, dropped.length)
const first9 = JSON.parse(lines9[0])
eq('归档 · 有会话 id', first9.sessionId, 'session-test-1')
eq('归档 · 原内容没被改', first9.message.content[0].text, tenTurns[2].content[0].text)
check('归档 · 文件名按天', /dropped-\d{8}\.jsonl$/.test(res.file))

const placeholderMsg = { id: 'ph1', role: 'developer', source: { kind: 'slim-context' }, content: [{ type: 'text', text: '已裁 4 条：用户 2 / 助手 2' }] }
const p10 = planTrim([sys(), placeholderMsg, user(1), assistant(1)], { recentTurns: 1, keepSystem: false })
eq('占位保留（不会被二次裁）', p10.keep[1], true)
eq('字数统计不含注入块', planTrim([sys(), user(1, '一二三')], { recentTurns: 5 }).keptChars, messageChars(user(1, '一二三')))

console.log('\n=== 5. 无上限默认 · 平时一刀不裁（2026-11-28 新方向）===')
eq('DEFAULTS.mode', DEFAULTS.mode, 'emergency')
eq('DEFAULTS.maxChars 默认关', DEFAULTS.maxChars, 0)
eq('DEFAULTS.recentTurns 只当 turns 模式的保底', DEFAULTS.pressureStartPct, 70)
eq('DEFAULTS 起裁线 70%', DEFAULTS.pressureStartPct, 70)
eq('DEFAULTS 一次压到 45%', DEFAULTS.pressureTargetPct, 45)

// 真实规模：20 轮，每轮一次 4 万字工具输出（就是这台机器常见的量级）
const BIG_TOOL = '工'.repeat(40000)
function bigSession(turns) {
  const out = [sys(), injected()]
  for (let i = 1; i <= turns; i++) {
    out.push(user(i), toolCallAssistant(i), toolResult(i, BIG_TOOL), assistant(i, `第 ${i} 轮结论`))
  }
  out.push(user(turns + 1))
  return out
}
const big = bigSession(20)
const realUserTurns = big.filter(m => classify(m) === 'user').length
eq('构造 · 21 轮真人对话', realUserTurns, 21)
const unlimited = planTrimBase(big)
eq('默认 · 一条都不裁', unlimited.droppedCount, 0)
eq('默认 · 全留', unlimited.keptCount, big.length)
eq('默认 · 真人轮数一轮不少', unlimited.kinds.filter((k, i) => k === 'user' && unlimited.keep[i]).length, realUserTurns)
check('默认 · 正文字数保持原样（约 80 万字）', unlimited.keptChars > 800000, `实际 ${unlimited.keptChars}`)

console.log('\n=== 5b. 回归闸门 · 老配置也不许把最近 8 轮砍没 ===')
// 这就是 2026-11-28 事故的原始配置：recentTurns=8 + maxChars=20000。
// 修好之后：最近 8 轮整段是硬保底，字数规则只能往前砍更老的轮。
const legacy20000 = planTrimBase(big, { mode: 'turns', recentTurns: 8, maxChars: 20000 })
const userIdxAll = []
for (let i = 0; i < big.length; i++) if (classify(big[i]) === 'user') userIdxAll.push(i)
const floorStart = userIdxAll[userIdxAll.length - 8]
let floorKept = 0
for (let i = floorStart; i < big.length; i++) if (legacy20000.keep[i]) floorKept++
eq('闸门 · 最近 8 轮一条不丢', floorKept, big.length - floorStart)
const keptUserTurns = legacy20000.kinds.filter((k, i) => k === 'user' && legacy20000.keep[i]).length
check('闸门 · 真人对话至少留 8 轮（不是 1 轮）', keptUserTurns >= 8, `实际 ${keptUserTurns}`)
check('闸门 · 字数只砍得动 8 轮以前的轮（硬保底不许让位）', keptUserTurns === 8 && legacy20000.keptChars > 20000,
  `保留轮数 ${keptUserTurns}，字数 ${legacy20000.keptChars}`)

console.log('\n=== 5c. 兜底 · 只在接近窗口上限时压最老的工具输出 ===')
const pr = planToolPrune(big, { digestChars: 200, needChars: 0 })
eq('兜底 · 只挑工具结果', pr.prune.every(i => classify(big[i]) === 'tool'), true)
eq('兜底 · 当前轮那对工具不动', pr.prune.includes(big.length - 2), false)
check('兜底 · 至少压了 10 条', pr.prune.length >= 10, `实际 ${pr.prune.length}`)
check('兜底 · 腾出很多字', pr.savedChars > 700000, `实际 ${pr.savedChars}`)
const allUsersStillKept = big.every((m, i) => classify(m) !== 'user' || !pr.prune.includes(i))
eq('兜底 · 真人对话一条都不在压缩名单里', allUsersStillKept, true)
const one = planToolPrune(big, { digestChars: 200, needChars: 1000 })
eq('兜底 · 只要腾一点就只压一条', one.prune.length, 1)
const small = pruneToolMessage(toolResult(1, '短输出'), 200)
eq('兜底 · 小工具输出不动', small, null)
const prunedOne = pruneToolMessage(toolResult(1, BIG_TOOL), 200)
check('兜底 · 压完留头 + 留尾（2026-12-03 改）', prunedOne.content[0].text.startsWith('工'.repeat(130)) && prunedOne.content[0].text.endsWith('工'.repeat(70)))
check('兜底 · 压完带说明（含原字数）', prunedOne.content[0].text.includes('兜底压缩') && prunedOne.content[0].text.includes('40000'))
check('兜底 · 压完确实变小', prunedOne.charsAfter < prunedOne.charsBefore / 10, `${prunedOne.charsAfter} vs ${prunedOne.charsBefore}`)

// 分类无损压缩（2026-12-03）：回执 / 报错 / 日志 各有专用压法，比一刀切留 200 字压得多
const receiptText = '文件已保存到 D:\\tmp\\a.txt\n完成。\n' + 'x'.repeat(1200)
const rReceipt = pruneToolMessage(toolResult(1, receiptText), 200, { classify: true })
check('分类 · 回执被认出来', rReceipt?.kind === 'receipt', String(rReceipt?.kind))
check('分类 · 回执压掉一半以上', rReceipt && rReceipt.charsAfter < rReceipt.charsBefore * 0.5, `${rReceipt?.charsAfter} vs ${rReceipt?.charsBefore}`)
const errLines = []
for (let i = 0; i < 80; i += 1) errLines.push(i === 55 ? 'Error: ENOENT: no such file' : `普通行 ${i}`)
const rErr = pruneToolMessage(toolResult(2, errLines.join('\n')), 200, { classify: true })
check('分类 · 报错被认出来', rErr?.kind === 'error', String(rErr?.kind))
check('分类 · 报错留住了错误行', rErr?.content[0].text.includes('ENOENT'), '错误行丢了')
check('分类 · 报错压掉六成以上', rErr && rErr.charsAfter < rErr.charsBefore * 0.4, `${rErr?.charsAfter} vs ${rErr?.charsBefore}`)
const logLines = []
for (let i = 0; i < 150; i += 1) logLines.push(`[08:40:${String(i % 60).padStart(2, '0')}] 处理第 ${i} 项`)
const rLog = pruneToolMessage(toolResult(3, logLines.join('\n')), 200, { classify: true })
check('分类 · 日志被认出来', rLog?.kind === 'log', String(rLog?.kind))
check('分类 · 日志留下头尾', rLog?.content[0].text.startsWith('[08:40:00] 处理第 0 项') && rLog?.content[0].text.includes('处理第 149 项'), '头尾没留住')
check('分类 · 日志压掉八成以上', rLog && rLog.charsAfter < rLog.charsBefore * 0.2, `${rLog?.charsAfter} vs ${rLog?.charsBefore}`)
const rOff = pruneToolMessage(toolResult(4, logLines.join('\n')), 200, { classify: false })
check('分类 · 关掉开关就走老路', rOff && rOff.kind === undefined && rOff.content[0].text.startsWith('[08:40:00]'), String(rOff?.kind))


console.log('\n=== 5d. 测量 · tokenMeter / projections / usage / 会话文件 ===')
clearCaches()
const tmpMeter = tmpWorkspace('meter')
const mcfg = resolveConfig({ workspace: tmpMeter, windowTokens: 1048576 })
const mt = createMeter({ get: (n) => (n === 'tokenMeter' ? { contextPressure: () => ({ projectedTokens: 524288, contextWindow: 1048576 }) } : null) }, mcfg)
const m1 = mt.measure({ id: 'fake-session-a' }, undefined)
eq('tokenMeter · 百分比', m1.pct, 50)
eq('tokenMeter · 来源', m1.source, 'tokenMeter.contextPressure')
eq('tokenMeter · 窗口', m1.window, 1048576)

const mt2 = createMeter({ get: (n) => (n === 'sessionProjections' ? { snapshot: () => ({ values: { contextPressure: { projectedTokens: 104858, contextWindow: 1048576 } } }) } : null) }, mcfg)
const m2 = mt2.measure({ id: 'fake-session-b' }, undefined)
eq('projections · 百分比', m2.pct, 10)

const mt3 = createMeter({ get: () => null }, mcfg)
const m3 = mt3.measure({ id: 'fake-session-c' }, 262144)
eq('事件 usage 兜底 · 百分比', m3.pct, 25)
eq('事件 usage 兜底 · 来源', m3.source, 'session/event usage')

const sessionWithUsage = { id: 'fake-session-d', snapshotEvents: () => [{ type: 'assistant/message', data: { usage: { totalTokens: 786432 } } }] }
const m4 = mt3.measure(sessionWithUsage, undefined)
eq('会话事件 usage 兜底 · 百分比', m4.pct, 75)
eq('会话事件 usage 兜底 · 来源', m4.source, 'session.snapshotEvents usage')

const sessionWithWindow = { id: 'fake-session-e', snapshotEvents: () => [{ type: 'request/context', data: { contextWindow: 1000 } }] }
const m5 = mt3.measure(sessionWithWindow, 250)
eq('窗口取 request/context · 百分比', m5.pct, 25)
eq('窗口取 request/context · 窗口', m5.window, 1000)

const m6 = mt3.measure({ id: 'fake-session-f' }, undefined)
eq('没数据 · pct 为 null', m6.pct, null)

const zText = [
  '{"type":"request/context","data":{"contextWindow":1000}}',
  '{"type":"assistant/message","data":{"usage":{"totalTokens":500}}}',
  '',
].join('\n')
const zBuf = zlib.zstdCompressSync(Buffer.from(zText, 'utf8'))
const zTwo = Buffer.concat([zBuf, zlib.zstdCompressSync(Buffer.from('{"type":"assistant/message","data":{"usage":{"totalTokens":600}}}\n', 'utf8'))])
const decoded = decodeZstdFrames(zTwo)
check('zstd · 多帧解码', decoded.includes('totalTokens":500') && decoded.includes('totalTokens":600'))
const zFile = path.join(tmpMeter, 'session.v4.jsonl.zstd')
fs.writeFileSync(zFile, zBuf)
const scanned = scanSessionFile(zFile)
eq('zstd · 扫描 tokens', scanned.tokens, 500)
eq('zstd · 扫描 window', scanned.window, 1000)
eq('zstd · 扫描曲线', scanned.curve, [500])

// ================================================================ 2. 交接
console.log('\n=== 6. 交接 · 只在压缩后写 ===')
eq('交接默认只在压缩后写', HANDOFF_DEFAULTS.handoffOnCompress, true)
check('旧 5% 分档字段已删', !('handoffStartPct' in HANDOFF_DEFAULTS) && !('handoffStepPct' in HANDOFF_DEFAULTS))

const tmpH = tmpWorkspace('handoff')
const hPaths = resolveConfig({ workspace: tmpH })
writeText(hPaths.handoffTasksFile, [
  '# 任务',
  '',
  '## 进行中',
  '',
  '- [2026-11-28] 进行中的活一',
  '',
  '## 待办',
  '',
  '- [2026-11-29] 待办一',
  '',
  '## 做完',
  '',
  '- 做完的不该出现',
].join('\n'))
writeText(hPaths.handoffContinuityFile, '# 接续\n\n## 没完的\n\n- 接续里没完的活\n\n## 刚完成\n\n- 刚做完的事\n')

const h1 = createHandoff({ cfg: hPaths })
const noTrim = h1.write({ sessionId: 'session-h1' })
eq('没压缩就不写', [noTrim.written, noTrim.reason], [false, '没有压缩，不写交接'])
eq('没压缩时交接文件不存在', fs.existsSync(hPaths.handoffFile), false)

const w1 = h1.write({
  sessionId: 'session-h1',
  afterTrim: true,
  prunedCount: 3,
  recentUserTexts: ['先看下插件', '那就按 70 压到 45'],
})
eq('压缩后写一次', [w1.written, w1.ok], [true, true])
const text1 = readText(hPaths.handoffFile)
check('交接 · 标题', text1.includes('# 会话交接（压缩后自动写）'))
check('交接 · 会话 id', text1.includes('session-h1'))
check('交接 · 触发是压缩', text1.includes('兜底压缩 3 条工具输出'))
check('交接 · 有没完的活', text1.includes('## 没完的活') && text1.includes('进行中的活一'))
check('交接 · 有下一步', text1.includes('## 下一步') && text1.includes('接着做'))
check('交接 · 有最近干到哪', text1.includes('## 最近干到哪') && text1.includes('先看下插件'))
check('交接 · 不带上下文百分比', !/\d+(\.\d+)?%/.test(text1))
check('交接 · 不带旧档位', !text1.includes('档位'))
check('交接 · 不写换会话', !/换(新)?会话/.test(text1))
check('交接 · 一个文件只有一条标题', text1.split('# 会话交接').length - 1 === 1)
const w2 = h1.write({ sessionId: 'session-h1', afterTrim: true, prunedCount: 2, recentUserTexts: ['第二轮'] })
eq('再压一次再写一次', w2.written, true)
const hLogLines = readText(hPaths.handoffLogFile).trim().split('\n').filter(Boolean)
eq('交接日志 · 两次压缩两条', hLogLines.length, 2)
const w3 = h1.write({ sessionId: 'session-h1', prunedCount: 1 })
eq('没压缩的调用不写第二遍', w3.written, false)
const tmpFiles = fs.readdirSync(path.dirname(hPaths.handoffFile)).filter(n => n.endsWith('.tmp'))
eq('原子写 · 没留下 tmp 文件', tmpFiles.length, 0)

console.log('\n=== 7. 交接 · 内容兜底 ===')
const hText2 = buildHandoffText({ sessionId: 's0', tasksText: '', continuityText: '', recentUserTexts: [] })
check('交接 · 全空也有兜底', hText2.includes('没有挂着的活') && hText2.includes('这个会话还没有可摘的对话'))
check('交接 · 全空也不写百分比', !/%/.test(hText2))
const hText3 = buildHandoffText({
  sessionId: 's1',
  tasksText: '## 进行中\n\n（暂无）\n\n## 待办\n\n- 待办里只有这件\n',
  continuityText: '',
  recentUserTexts: [],
})
check('交接 · 没有进行中就从待办挑', hText3.includes('从待办里挑一件开始') && hText3.includes('待办里只有这件'))

// ================================================================ 3. 首轮注入
console.log('\n=== 8. 首轮注入 · 任务.md / 接续.md ===')
const tmpB = tmpWorkspace('boot')
const bcfg = resolveConfig({ workspace: tmpB })
writeText(bcfg.bootTasksFile, [
  '# 任务',
  '',
  '## 进行中',
  '',
  '- [2026-11-28] 进行中的活一',
  '- [2026-11-28] 进行中的活二',
  '',
  '## 待办',
  '',
  '- [2026-11-29] 待办一',
  '- [2026-11-29] 待办二',
  '- [2026-11-29] 待办三',
  '- [2026-11-29] 待办四',
  '',
  '## 做完',
  '',
  '- 做完的不该出现',
].join('\n'))
writeText(bcfg.bootContinuityFile, '# 接续\n\n## 没完的\n\n- 最近对话兜底\n')
const brief = buildBrief({ tasksFile: bcfg.bootTasksFile, continuityFile: bcfg.bootContinuityFile, maxLines: 6, lineChars: 90 })
const briefBullets = brief.split('\n').filter(l => l.startsWith('- 〔'))
eq('首轮 · 最多 6 行', briefBullets.length, 6)
check('首轮 · 有进行中', brief.includes('〔进行中〕') && brief.includes('进行中的活一'))
check('首轮 · 有待办', brief.includes('〔待办〕') && brief.includes('待办一'))
check('首轮 · 不包含做完的', !brief.includes('做完的不该出现'))
check('首轮 · 标题', brief.includes('## 新会话 · 手头没完的活'))
check('首轮 · 每行 ≤ 90 字 + 省略号', briefBullets.every(l => l.length <= 6 + 90 + 1))
check('首轮 · 任务非空时也带最近对话接续', brief.includes('〔最近对话〕最近对话兜底'))

writeText(bcfg.bootTasksFile, '# 任务\n\n## 进行中\n\n（暂无）\n')
const brief2 = buildBrief({ tasksFile: bcfg.bootTasksFile, continuityFile: bcfg.bootContinuityFile, maxLines: 6 })
check('首轮 · 任务空时用接续兜底', brief2.includes('〔最近对话〕最近对话兜底'))
writeText(bcfg.bootContinuityFile, '')
const brief3 = buildBrief({ tasksFile: bcfg.bootTasksFile, continuityFile: bcfg.bootContinuityFile, maxLines: 6 })
check('首轮 · 都空时写「没有挂着的活」', brief3.includes('现在没有挂着的活'))

const bootCtx = makeCtx({ systemPrompt: {} })
const bootMod = installBoot(bootCtx.ctx, { ...bcfg, bootRepeatWindowMs: 0 })
eq('首轮 · 注册一个 section', bootCtx.sections.length, 1)
const textA = bootCtx.sections[0].text({ agent: { session: { id: 'boot-s1' } } })
check('首轮 · 第一次有内容', typeof textA === 'string' && textA.includes('没有挂着的活'))
const textA2 = bootCtx.sections[0].text({ agent: { session: { id: 'boot-s1' } } })
eq('首轮 · 同一会话第二次不再注入', textA2, '')
const textB = bootCtx.sections[0].text({ agent: { session: { id: 'boot-s2' } } })
check('首轮 · 新会话还能注入', textB.includes('没有挂着的活'))
eq('首轮 · 没会话 id 不注入', bootCtx.sections[0].text({ agent: { session: {} } }), '')

const tmpB2 = tmpWorkspace('boot-seen')
writeText(path.join(tmpB2, 'state', 'boot-brief-seen.json'), JSON.stringify({ seen: { 'boot-old': Date.now() - 8 * 24 * 3600 * 1000 } }))
const bootCtx2 = makeCtx({ systemPrompt: {} })
installBoot(bootCtx2.ctx, resolveConfig({ workspace: tmpB2, bootRepeatWindowMs: 0 }))
const textOld = bootCtx2.sections[0].text({ agent: { session: { id: 'boot-old' } } })
check('首轮 · 7 天前的 seen 过期后重新注入', textOld.includes('没有挂着的活'))

// ================================================================ 4. 告警
console.log('\n=== 9. 告警 · 轮次与阈值 ===')
eq('告警默认不推送', ALARM_DEFAULTS.alarmPush, false)
eq('告警默认开关是关的', resolveConfig({ workspace: tmpWorkspace('alarm-default') }).enableAlarm, false)
const acfg = resolveConfig({ workspace: tmpWorkspace('alarm-pure'), alarmAbsolutePct: 72 })
eq('回落 16 点算一轮压缩', stepRound({ round: 0, peak: 60 }, 44, acfg).round, 1)
eq('回落 16 点 compressed', stepRound({ round: 0, peak: 60 }, 44, acfg).compressed, true)
eq('回落 10 点不算', stepRound({ round: 0, peak: 60 }, 50, acfg).round, 0)
eq('涨到更高 · peak 跟着涨', stepRound({ round: 0, peak: 60 }, 66, acfg).peak, 66)
eq('第 0 轮阈值 70', thresholdForRound(0, acfg), { threshold: 70, kind: 'penult' })
eq('第 1 轮阈值 60', thresholdForRound(1, acfg), { threshold: 60, kind: 'last' })
eq('第 2 轮还是 60', thresholdForRound(2, acfg), { threshold: 60, kind: 'last' })
eq('绝对线优先（73%）', decide(0, 73, acfg).kind, 'absolute')
eq('69% 第 0 轮不报', decide(0, 69, acfg), null)
eq('71% 第 0 轮报倒数第二轮', [decide(0, 71, acfg).kind, decide(0, 71, acfg).threshold], ['penult', 70])
eq('60.2% 第 1 轮报最后一轮', [decide(1, 60.2, acfg).kind, decide(1, 60.2, acfg).threshold], ['last', 60])
eq('去重键 · 轮次', alertKey(1, 60), '1:60')
eq('去重键 · 绝对线', alertKey(0, 72, 'absolute'), 'abs:72')
check('文案 · 绝对线只报占用不催换会话', composeAlert({ round: 0, pct: 73, threshold: 72, kind: 'absolute' }).includes('还能撑')
  && !composeAlert({ round: 0, pct: 73, threshold: 72, kind: 'absolute' }).includes('换会话'))
check('文案 · 最后一轮也不催换会话', !composeAlert({ round: 1, pct: 61, threshold: 60, kind: 'last' }).includes('换会话'))

console.log('\n=== 10. 告警 · 引擎 / 去重 / 历史 ===')
const tmpA = tmpWorkspace('alarm-engine')
const acfg2 = resolveConfig({ workspace: tmpA, alarmPush: false, alarmAbsolutePct: 72 })
const pushed = []
const alarm1 = createAlarm({
  cfg: acfg2,
  meter: { history: () => ({ pcts: [] }) },
  push: async (args) => { pushed.push(args); return { ok: true, channel: 'test' } },
})
const a1 = await alarm1.sample('session-a1', { pct: 73, tokens: 760000, window: 1048576, source: 'test' })
eq('73% 绝对线告警', [a1.alerted, a1.kind, a1.threshold], [true, 'absolute', 72])
const a2 = await alarm1.sample('session-a1', { pct: 73, tokens: 760000, window: 1048576, source: 'test' })
eq('同一档第二次不重复告警', [a2.alerted, a2.skipped], [false, '绝对线提醒过了'])
eq('推送关了就不推', pushed.length, 0)
check('告警 · 状态文件落了', fs.existsSync(acfg2.alarmStateFile))
const histFiles = fs.readdirSync(acfg2.alarmHistoryDir)
check('告警 · 历史写了一条', histFiles.length === 1 && readText(path.join(acfg2.alarmHistoryDir, histFiles[0])).includes('上下文告警'))
const st10 = readState(acfg2.alarmStateFile)
check('告警 · 状态里记了会话', Boolean(st10.sessions['session-a1']))
check('告警 · 状态里记了 alerts', st10.alerts.length >= 1)

console.log('\n=== 11. 告警 · 推送与轮次 ===')
const tmpA2 = tmpWorkspace('alarm-push')
const acfg3 = resolveConfig({ workspace: tmpA2, alarmAbsolutePct: 0, alarmPushSession: 'session-target', alarmPush: true })
const pushed2 = []
const alarm2 = createAlarm({
  cfg: acfg3,
  meter: { history: () => ({ pcts: [] }) },
  push: async (args) => { pushed2.push(args); return { ok: true, channel: 'test' } },
})
const r1 = await alarm2.sample('session-b1', { pct: 61, tokens: 640000, window: 1048576 })
eq('61% 第 0 轮不报', r1.alerted, false)
const r2 = await alarm2.sample('session-b1', { pct: 30, tokens: 310000, window: 1048576 })
eq('回落到 30% 记第 1 轮', [r2.round, r2.compressed], [1, true])
const r3 = await alarm2.sample('session-b1', { pct: 65, tokens: 680000, window: 1048576 })
eq('第 1 轮到 65% 报最后一轮', [r3.alerted, r3.kind, r3.threshold], [true, 'last', 60])
eq('推送 · 一次', pushed2.length, 1)
eq('推送 · 投到 pushSession', pushed2[0].sessionId, 'session-target')
check('推送 · 文案带百分比', pushed2[0].text.includes('65%'))
const r4 = await alarm2.sample('session-b1', { pct: 66, tokens: 690000, window: 1048576 })
eq('同轮同档不重复推', pushed2.length, 1)

const tmpA3 = tmpWorkspace('alarm-seed')
const acfg4 = resolveConfig({ workspace: tmpA3, alarmAbsolutePct: 0 })
const alarm3 = createAlarm({
  cfg: acfg4,
  meter: { history: () => ({ pcts: [80, 40] }) },
  push: async () => ({ ok: true, channel: 'test' }),
})
const r5 = await alarm3.sample('session-c1', { pct: 61, tokens: 640000, window: 1048576 })
eq('按会话文件补量后到第 1 轮', r5.round, 1)
eq('补量后 61% 报最后一轮', r5.kind, 'last')

const inboxFile = writeInbox(acfg4.inboxDir, '测试告警', 'session-x')
check('收件箱兜底 · 写了文件', Boolean(inboxFile) && fs.existsSync(inboxFile))
eq('收件箱兜底 · source', JSON.parse(readText(inboxFile)).source, 'slim-context')

// ================================================================ 5. 装配
console.log('\n=== 12. 装配 · 四块一起跑（告警默认关） ===')
const tmpAsm = tmpWorkspace('asm')
let asmPct = 70
const asmCtx = makeCtx({
  tokenMeter: { contextPressure: () => ({ projectedTokens: Math.round(1048576 * asmPct / 100), contextWindow: 1048576 }) },
  systemPrompt: {},
})
writeText(path.join(tmpAsm, '任务.md'), '# 任务\n\n## 进行中\n\n- 装配测试的活\n\n## 待办\n\n- 装配待办\n')
writeText(path.join(tmpAsm, 'shared', '接续.md'), '# 接续\n\n## 没完的\n\n- 装配测试的接续\n')
const asm = apply(asmCtx.ctx, {
  workspace: tmpAsm,
  alarmPush: false,
  alarmTick: false,
  alarmBootScan: false,
  archiveDir: path.join(tmpAsm, 'archive'),
})
eq('装配 · 默认挂十一项（六块模块 + 记忆页守卫生 + 安全写入口 + 会话面板 + 老会话归档 + 溢出抢救，告警关；入口压缩暂摘）', Object.keys(asm.modules).sort(), ['appender', 'boot', 'foldRounds', 'handoff', 'idle', 'memGuard', 'meter', 'overflow', 'panel', 'sessionPrune', 'trim'])
eq('装配 · 默认不挂告警', Boolean(asm.modules.alarm), false)

const asmSession = makeSurfaceSession(bigConversation(24, 40000), 'session-asm-1')
const asmTrim1 = asm.modules.trim.trim({ session: asmSession }, 1)
check('装配 · 70% 触发压缩', asmTrim1.trimmed === true, JSON.stringify(asmTrim1))
check('装配 · 一次压到 ≤45%（估算）', asmTrim1.estimatedAfterPct <= 45.5, `实际 ${asmTrim1.estimatedAfterPct}`)
const asmHandoff = readText(path.join(tmpAsm, 'shared', '交接.md'))
check('装配 · 压缩后写了交接', asmHandoff.includes('# 会话交接（压缩后自动写）'))
check('装配 · 交接带装配测试的活', asmHandoff.includes('装配测试的活'))
check('装配 · 交接不写百分比', !/\d+(\.\d+)?%/.test(asmHandoff))
eq('装配 · 告警状态文件不存在', fs.existsSync(path.join(tmpAsm, 'state', 'ctx-alert.json')), false)
eq('装配 · 没写告警历史', fs.existsSync(path.join(tmpAsm, 'shared', '历史')), false)

asmPct = 19
const asmTrim2 = asm.modules.trim.trim({ session: asmSession }, 2)
eq('装配 · 压完 19% 后续轮次不再触发', asmTrim2.trimmed, false)
asmPct = 70
const asmTrim3 = asm.modules.trim.trim({ session: asmSession }, 3)
check('装配 · 涨回 70% 才再触发', asmTrim3.trimmed === true, JSON.stringify(asmTrim3))
const asmHandoff2 = readText(path.join(tmpAsm, 'shared', '交接.md'))
eq('装配 · 第二次压缩再写一次（文件仍只有一条标题）', asmHandoff2.split('# 会话交接').length - 1, 1)
check('装配 · 第二次交接还是压缩触发', asmHandoff2.includes('兜底压缩'))

console.log('\n=== 13. 装配 · 每个模块单独 false 关掉 ===')
const tmpNoH = tmpWorkspace('no-handoff')
const ctxNoH = makeCtx({ tokenMeter: { contextPressure: () => ({ projectedTokens: 786432, contextWindow: 1048576 }) } })
const appNoH = apply(ctxNoH.ctx, {
  workspace: tmpNoH, enableHandoff: false, enableBoot: false,
  alarmPush: false, alarmTick: false, alarmBootScan: false,
  archiveDir: path.join(tmpNoH, 'archive'),
})
eq('关交接 · modules 里没有 handoff', Boolean(appNoH.modules.handoff), false)
const noHSession = makeSurfaceSession(bigConversation(24, 40000), 'session-no-h')
const noHTrim = appNoH.modules.trim.trim({ session: noHSession }, 1)
check('关交接 · 裁剪照常', noHTrim.trimmed === true)
eq('关交接 · 交接文件没写', fs.existsSync(path.join(tmpNoH, 'shared', '交接.md')), false)

const tmpNoT = tmpWorkspace('no-trim')
const ctxNoT = makeCtx({ tokenMeter: { contextPressure: () => ({ projectedTokens: 786432, contextWindow: 1048576 }) } })
const appNoT = apply(ctxNoT.ctx, { workspace: tmpNoT, enableTrim: false, enableBoot: false })
check('关裁剪 · 交接模块还在', Boolean(appNoT.modules.handoff), true)
eq('关裁剪 · 没有 trim 模块', Boolean(appNoT.modules.trim), false)
eq('关裁剪 · 交接文件没写（只在压缩后写）', fs.existsSync(path.join(tmpNoT, 'shared', '交接.md')), false)

const tmpNoM = tmpWorkspace('no-meter')
const ctxNoM = makeCtx({ tokenMeter: { contextPressure: () => ({ projectedTokens: 786432, contextWindow: 1048576 }) } })
const appNoM = apply(ctxNoM.ctx, {
  workspace: tmpNoM, enableMeter: false, enableBoot: false,
  alarmPush: false, alarmTick: false, alarmBootScan: false,
  archiveDir: path.join(tmpNoM, 'archive'),
})
eq('关测量 · modules 里没有 meter', Boolean(appNoM.modules.meter), false)
const noMSession = makeSurfaceSession(bigConversation(24, 40000), 'session-no-m')
const noMTrim = appNoM.modules.trim.trim({ session: noMSession }, 1)
eq('关测量 · 裁剪不动', noMTrim.trimmed, false)
eq('关测量 · 交接不写', fs.existsSync(path.join(tmpNoM, 'shared', '交接.md')), false)

const tmpAlarmOn = tmpWorkspace('alarm-on')
const appAlarmOn = apply(makeCtx({}).ctx, {
  workspace: tmpAlarmOn, enableAlarm: true, alarmTick: false, alarmBootScan: false,
})
eq('显式开告警 · 默认也只写日志不推送', appAlarmOn.modules.alarm.cfg.alarmPush, false)

const tmpNoB = tmpWorkspace('no-boot')
const ctxNoB = makeCtx({ systemPrompt: {} })
const appNoB = apply(ctxNoB.ctx, { workspace: tmpNoB, enableTrim: false, enableBoot: false, enableMeter: false, enableHandoff: false, enableAlarm: false })
eq('关首轮 · modules 里没有 boot', Boolean(appNoB.modules.boot), false)
eq('关首轮 · 没注册 systemPrompt section', ctxNoB.sections.length, 0)

const appOff = apply(makeCtx({}).ctx, { workspace: tmpWorkspace('off'), enabled: false })
eq('总开关 false · 模块为空', appOff.modules, {})
eq('总开关 false · enabled 为空', appOff.enabled, [])

console.log('\n=== 14. 装配 · 裁剪模块挂得上（agent/pre-step） ===')
const tmpTrim = tmpWorkspace('trim-install')
const ctxTrim = makeCtx({})
const trimMod = installTrim(ctxTrim.ctx, resolveConfig({ workspace: tmpTrim, archiveDir: path.join(tmpTrim, 'archive') }))
check('裁剪 · 注册了 agent/pre-step', ctxTrim.handlers.has('agent/pre-step'))
const preStepHandlers = ctxTrim.handlers.get('agent/pre-step')
eq('裁剪 · 一个 pre-step 监听', preStepHandlers.length, 1)
let nextCalled = false
await preStepHandlers[0]({ step: 1, agent: null }, () => { nextCalled = true })
check('裁剪 · 空 agent 也放行 next()', nextCalled)
check('裁剪 · 统计有 trims 字段', typeof trimMod.stats.trims === 'number')

// ================================================================ 15. 闲置 / 事件归档
console.log('\n=== 15. 闲置 / 事件归档 · 规划与落盘 ===')

/** 消息列表体检：不成孤儿、不空、tool-call 有结果 */
function validateSurface(msgs) {
  const problems = []
  const pending = new Set()
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i] || {}
    const content = Array.isArray(m.content) ? m.content : []
    const hasText = content.some(b => b && typeof b.text === 'string' && b.text.trim() !== '')
    const hasCall = content.some(b => b && (b.type === 'tool-call' || b.type === 'tool_call'))
    if (!hasText && !hasCall) problems.push(`第 ${i} 条是空消息（${m.role || '?'}）`)
    if (m.role === 'tool') {
      const id = String(m.toolCallId || '')
      if (!pending.has(id)) problems.push(`第 ${i} 条 tool 结果是孤儿（没有对应 tool-call）`)
      pending.delete(id)
    } else if (m.role === 'assistant') {
      for (const b of content) {
        if (b && (b.type === 'tool-call' || b.type === 'tool_call') && b.id) pending.add(String(b.id))
      }
      if (!hasCall) pending.clear()
    } else if (pending.size) {
      problems.push(`第 ${i} 条 ${m.role} 插在 tool-call 和结果之间`)
      pending.clear()
    }
  }
  if (pending.size) problems.push('有 tool-call 没有结果')
  return problems
}
const fakeMeter = (pct) => ({
  measure: () => ({ pct, tokens: Math.round(1048576 * pct / 100), window: 1048576, source: 'selftest' }),
})
function surfaceMessagesOf(session) {
  return session.surface.nodes.map(seq => session.eventAt(seq).data.message)
}
function placeholderCount(session) {
  return session.events.filter(ev => ev.type === 'developer/message'
    && ev.data?.message?.source?.kind === 'slim-context').length
}

eq('闲置归档默认开', IDLE_DEFAULTS.enableIdleArchive, true)
eq('闲置门槛默认 20 分钟', IDLE_DEFAULTS.idleArchiveMinutes, 20)
eq('保留轮数默认 2', IDLE_DEFAULTS.idleKeepTurns, 2)
eq('闲置 0 = 关（不改成别的数）', normalizeIdle({ idleArchiveMinutes: 0 }).idleArchiveMinutes, 0)
eq('normalizeIdle 兜底默认值', [normalizeIdle({}).idleArchiveMinutes, normalizeIdle({}).idleKeepTurns], [20, 2])

const idleMsgs = bigConversation(6, 2000).map(m => ({ ...m }))
const idlePlan = planIdleArchive(idleMsgs, { idleKeepTurns: 2 })
eq('规划 · 只留最近 2 轮，丢掉前 5 轮', [idlePlan.droppedCount, idlePlan.keepTurns], [20, 2])
eq('规划 · 被丢的是前 5 轮连续一段', [idlePlan.runs.length, idlePlan.runs[0]?.start, idlePlan.runs[0]?.end], [1, 2, 21])
const keptIdle = idleMsgs.filter((_, i) => !idlePlan.candidate.includes(i))
check('规划 · system 一定留', keptIdle.some(m => m.role === 'system'))
check('规划 · 注入块一定留', idlePlan.candidate.every(i => classify(idleMsgs[i]) !== 'injected'))
check('规划 · 当前轮 user 一定留', !idlePlan.candidate.includes(idleMsgs.length - 1))
const lastKinds = idleMsgs.map(classify)
const lastCallIdx = lastKinds.lastIndexOf('assistant-tool')
const lastToolIdxs = []
for (let i = lastCallIdx + 1; i < lastKinds.length && lastKinds[i] === 'tool'; i++) lastToolIdxs.push(i)
check('规划 · 最近工具对一定留', !idlePlan.candidate.includes(lastCallIdx)
  && lastToolIdxs.every(i => !idlePlan.candidate.includes(i)), '最近工具对被砍了')
eq('规划 · 归档后消息体检（无孤儿/无空）', validateSurface(keptIdle), [])

const idlePlan3 = planIdleArchive(idleMsgs, { idleKeepTurns: 3 })
eq('规划 · 保留 3 轮时少丢一轮', idlePlan3.droppedCount, 16)
eq('规划 · 没有 user 就不动', planIdleArchive([sys(), injected()], {}).runs.length, 0)

const taskActive = '# 任务\n\n## 进行中\n\n- [2026-11-28] 把闲置归档写完\n- 顺手补测试\n\n## 已完成\n'
const taskDone = '# 任务\n\n## 进行中\n\n- 顺手补测试\n\n## 已完成\n\n- [2026-11-28] 把闲置归档写完\n'
const taskOther = '# 任务\n\n## 进行中\n\n- [2026-11-28] 把闲置归档写完\n- 顺手补测试\n- 新加一件\n\n## 已完成\n'
eq('任务.md · 从进行中变已完成能认出来', diffTaskDone(taskActive, taskDone).doneLines, ['把闲置归档写完'])
eq('任务.md · 普通加条目不算办完', diffTaskDone(taskActive, taskOther).doneLines, [])
eq('任务.md · 解析状态', [parseTaskStatus(taskActive).get('把闲置归档写完'), parseTaskStatus(taskDone).get('把闲置归档写完')], ['active', 'done'])
eq('结束语 · 好了，就这样', detectDoneWords('好了，就这样'), '好了')
eq('结束语 · 搞定了', detectDoneWords('搞定了'), '搞定了')
eq('结束语 · 问句不算', detectDoneWords('搞定了吗'), null)
eq('结束语 · 好了没不算', detectDoneWords('好了没'), null)
eq('结束语 · 普通闲聊不算', detectDoneWords('接着看下一个文件'), null)
eq('本轮有工具调用', turnHasToolCall([sys(), user(1), toolCallAssistant(1), toolResult(1)]), true)
eq('本轮没工具调用', turnHasToolCall([sys(), user(1, '在吗'), assistant(1, '在')]), false)

const tmpIdle = tmpWorkspace('idle')
writeText(path.join(tmpIdle, '任务.md'), taskActive)
writeText(path.join(tmpIdle, 'shared', '接续.md'), '# 接续\n\n## 没完的\n\n- 闲置归档还没测\n')
const idleCfg = resolveConfig({ workspace: tmpIdle, archiveDir: path.join(tmpIdle, 'archive') })
const idleCtx = makeCtx({})
// 生产装配一定给 appender：trim/idle 都不许再裸写 session.append（那会写出 step 缝里的坏日志）
const idleAppender = installSafeAppend(idleCtx.ctx, { tag: 'selftest-idle' })
const idleHandoff = installHandoff(idleCtx.ctx, idleCfg)
const idleMod = createIdleArchive(idleCtx.ctx, idleCfg, { handoff: idleHandoff, appender: idleAppender })
const idleMeter = { measure: () => fakeMeter(20).measure() }
installTrim(idleCtx.ctx, idleCfg, { meter: idleMeter, handoff: idleHandoff, idle: idleMod, appender: idleAppender })
// 假 ctx 不会自己发 step/start：手动补一次，让排队占位在「发布边界外」补写落盘
async function fireStepStart(session, turn, step) {
  await fire(idleCtx.handlers, 'session/event', session, { type: 'step/start', data: { turn, step } })
  await new Promise((resolve) => setImmediate(resolve))
}
const idleSession = makeSurfaceSession(bigConversation(6, 2000), 'session-idle-int')
const beforeInjected = surfaceMessagesOf(idleSession).filter(m => classify(m) === 'injected').length
const beforeCount = surfaceMessagesOf(idleSession).length

idleSession.lastActivityAt = Date.now() - 19 * 60 * 1000
await fire(idleCtx.handlers, 'agent/pre-step', { step: 1, agent: { session: idleSession } }, async () => 'next')
eq('闲置 19 分钟 · 一条不裁', [idleMod.stats.archives, placeholderCount(idleSession)], [0, 0])
eq('闲置 19 分钟 · 不写交接', fs.existsSync(idleCfg.handoffFile), false)

idleSession.lastActivityAt = Date.now() - 20 * 60 * 1000
await fire(idleCtx.handlers, 'agent/pre-step', { step: 1, agent: { session: idleSession } }, async () => 'next')
// 闲置归档在 pre-step 里只排队；等 step/start 发布结束，在发布边界外补写
await fireStepStart(idleSession, 1, 1)
eq('闲置 20 分钟 · 归档一次', idleMod.stats.archives, 1)
check('闲置 20 分钟 · 消息变少', surfaceMessagesOf(idleSession).length < beforeCount,
  `${beforeCount} → ${surfaceMessagesOf(idleSession).length}`)
eq('归档后 · 注入块一条不少', surfaceMessagesOf(idleSession).filter(m => classify(m) === 'injected').length, beforeInjected)
eq('归档后 · system 还在', surfaceMessagesOf(idleSession).filter(m => classify(m) === 'system').length, 1)
eq('归档后 · 消息体检（无孤儿/无空）', validateSurface(surfaceMessagesOf(idleSession)), [])
const idleLast = surfaceMessagesOf(idleSession).at(-1)
eq('归档后 · 最后一条是当前轮 user', [classify(idleLast), idleLast.content[0].text], ['user', '用户第 7 轮问题'])
check('归档后 · 最近工具对还在', surfaceMessagesOf(idleSession).some(m => m.role === 'tool' && m.id === 'tr6'))
const placeText = surfaceMessagesOf(idleSession).find(m => m.source?.kind === 'slim-context')
check('归档后 · 原位有索引占位', Boolean(placeText) && placeText.content[0].text.includes('已裁'))
check('归档后 · 占位里带工具摘要', placeText.content[0].text.includes('原文在归档'))
const idleHandoffText = readText(idleCfg.handoffFile)
check('归档后 · 写了交接（触发写明是闲置）', idleHandoffText.includes('闲置 20 分钟归档'), idleHandoffText.slice(0, 200))
check('归档后 · 交接是接续式', idleHandoffText.includes('## 没完的活') && idleHandoffText.includes('## 下一步'))

// 第一次归档可能按段折出多个占位（每段一个，中间的保留内容不动），
// 所以这里不断言「恰好 1 个」，而是断言「再跑两次不再新增」——这才是去重该保证的。
const afterFirstArchive = placeholderCount(idleSession)
await fire(idleCtx.handlers, 'agent/pre-step', { step: 1, agent: { session: idleSession } }, async () => 'next')
await fire(idleCtx.handlers, 'agent/pre-step', { step: 1, agent: { session: idleSession } }, async () => 'next')
eq('同一段闲置跑三次 · 只归档一次', idleMod.stats.archives, 1)
eq('同一段闲置跑三次 · 第二次起没再追加节点', placeholderCount(idleSession), afterFirstArchive)

const idleState = JSON.parse(readText(idleCfg.idleStateFile))
check('state 里记了会话 / 水位线 / 已归档', Boolean(idleState.sessions['session-idle-int'])
  && idleState.sessions['session-idle-int'].archived === true
  && idleState.sessions['session-idle-int'].watermarkSeq > 0, JSON.stringify(idleState.sessions))

// 停掉工具之后还能接话：追加下一条 user + assistant，同一套体检
idleSession.append('user/message', { message: user(8, '接着来') })
idleSession.append('assistant/message', { message: assistant(8, '好，接着说') })
eq('停工具后接话 · 消息体检（无孤儿/无空）', validateSurface(surfaceMessagesOf(idleSession)), [])
const afterTalk = surfaceMessagesOf(idleSession)
eq('停工具后接话 · 最后是新的 assistant 回复', [afterTalk.at(-1).role, afterTalk.at(-1).content[0].text], ['assistant', '好，接着说'])
check('停工具后接话 · 新一问一答都在', afterTalk.some(m => m.role === 'user' && m.content[0].text === '接着来'))

const tmpIdleOff = tmpWorkspace('idle-off')
const idleOff = createIdleArchive(makeCtx({}).ctx, resolveConfig({ workspace: tmpIdleOff, idleArchiveMinutes: 0 }))
const offSession = makeSurfaceSession(bigConversation(6, 2000), 'session-idle-off')
offSession.lastActivityAt = Date.now() - 5 * 60 * 60 * 1000
idleOff.check({ session: offSession })
eq('idleArchiveMinutes=0 · 闲置这条关掉', idleOff.stats.archives, 0)

// ================================================================ 16. 工具批次归档
console.log('\n=== 16. 工具批次归档 · 规划 ===')
eq('工具批次默认：开 / 20 次 / 8 万字 / 留 3 对',
  [IDLE_DEFAULTS.enableToolBatchArchive, IDLE_DEFAULTS.toolBatchMinCalls,
    IDLE_DEFAULTS.toolBatchMinChars, IDLE_DEFAULTS.toolBatchKeep],
  [true, 20, 80000, 3])

const tbMsgs = [sys(), injected(), user(1, '长任务')]
for (let i = 1; i <= 12; i++) tbMsgs.push(toolCallAssistant(i), toolResult(i, '工'.repeat(500)))
const tb = planToolBatchArchive(tbMsgs, { toolBatchMinCalls: 8 })
eq('12 次调用 → 到门槛', [tb.completedCalls, tb.qualified], [12, true])
eq('保留最近 3 对', tb.keepPairs, 3)
eq('归档 9 对 / 18 条', [tb.droppedPairs, tb.droppedCount], [9, 18])
eq('归档后消息体检（无孤儿/无空）', validateSurface(tbMsgs.filter((_, i) => !tb.candidate.includes(i))), [])
eq('当前轮 user 不在候选里', tb.candidate.includes(2), false)
eq('7 次调用不到门槛', (() => {
  const p = planToolBatchArchive(tbMsgs.slice(0, 3 + 14), { toolBatchMinCalls: 8 })
  return [p.qualified, p.runs.length, p.droppedPairs]
})(), [false, 0, 0])
eq('保留 1 对时归档 11 对', planToolBatchArchive(tbMsgs, { toolBatchKeep: 1, toolBatchMinCalls: 8 }).droppedPairs, 11)

const tbCharMsgs = [sys(), injected(), user(1, '长任务')]
for (let i = 1; i <= 4; i++) tbCharMsgs.push(toolCallAssistant(i), toolResult(i, '工'.repeat(20000)))
const tbChars = planToolBatchArchive(tbCharMsgs, { toolBatchMinChars: 30000 })
eq('4 次调用但工具输出 ≥3 万字 → 合格', [tbChars.completedCalls, tbChars.qualified, tbChars.droppedPairs], [4, true, 1])

const tbPendingMsgs = [...tbMsgs, toolCallAssistant(13)]
const tbPending = planToolBatchArchive(tbPendingMsgs, { toolBatchMinCalls: 8 })
eq('未完成的最后一对：不计数、不归档', [tbPending.pendingCalls, tbPending.candidate.includes(tbPendingMsgs.length - 1)], [1, false])

// ================================================================ 17. 稳定前缀模板
console.log('\n=== 17. 稳定前缀模板 · 切段 / 确定性占位 / 压缩代价 ===')
eq('模板默认开 / 12000 字', [DEFAULTS.stablePrefixTemplate, DEFAULTS.prefixTemplateMaxChars], [true, 12000])
const prefixMsgs = [sys(), injected('inj1'), injected('inj2'), user(1, '开始')]
eq('切出模板段 = 开头连续 system/注入块', splitStablePrefix(prefixMsgs, {}).templateEnd, 3)
eq('真 user 之后不算模板', splitStablePrefix(prefixMsgs, {}).rest.length, 1)
const bigSys = { id: 'big', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'S'.repeat(13000) }] }
const trunc = splitStablePrefix([bigSys, injected('inj1')], { prefixTemplateMaxChars: 12000 })
eq('超字数只取前段（整条切）', [trunc.template.length, trunc.truncated], [1, true])
eq('模板索引 = 开头一段', templateIndexSet([sys(), injected('inj1'), user(1, 'x')], {}).end, 2)

const phA = makePlaceholderMessage(buildPlaceholder([user(1, '同一段')], 'dropped-x.jsonl'))
const phB = makePlaceholderMessage(buildPlaceholder([user(1, '同一段')], 'dropped-x.jsonl'))
eq('同一段内容压两次：占位 JSON 完全一致', JSON.stringify(phA), JSON.stringify(phB))
check('占位 id 是内容 hash（不是随机号）', /^slim-[0-9a-f]{16}$/.test(phA.id))
check('占位文案不带日期文件名', !phA.content[0].text.includes('dropped-2026'))

const segA = segmentMessages([sys(), injected('inj1'), phA, user(2, '接着'), assistant(2, '好')])
eq('分段：模板 / 占位 / 对话', [segA.template.length, segA.placeholders.length, segA.dialogue.length], [2, 1, 2])
const costA = compressionCost(
  [sys(), injected('inj1'), user(1, 'a'), assistant(1, 'b')],
  [sys(), injected('inj1'), phA, user(1, 'a'), assistant(1, 'b')],
)
eq('压缩代价 · 模板段判为稳定', costA.templateStable, true)
check('压缩代价 · 模板之后要重算的字符 > 0', costA.recalcChars > 0, `实际 ${costA.recalcChars}`)
check('压缩代价 · 模板占比 > 0', costA.templateShare > 0)

// ================================================================
for (const dir of tmpDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}

// ================================================================ 18. 正文百分比（pctBody，不含固定注入模板）
try {
  const { bodyFromTemplateShare, measure, normalizeMeter } = await import('./lib/meter.mjs')
  const bodyResults = []
  const bcheck = (name, ok, detail) => bodyResults.push({ name, ok, detail })

  // ① 默认开时 pctBody < pct：模板占 40% 时总 50% -> 正文 37.5%
  {
    const total = { pct: 50 }
    const r = bodyFromTemplateShare(100000, 200000, 0.4)
    bcheck('pctBody < pct（模板 40%、总 50%）', r.pctBody < total.pct, `pctBody=${r.pctBody} pct=${total.pct}`)
    bcheck('pctBody 数值符合折算（37.5）', Math.abs(r.pctBody - 37.5) < 1e-9, `pctBody=${r.pctBody}`)
    bcheck('tokensBody/windowBody 同步扣模板', r.tokensBody === 60000 && r.windowBody === 160000, `${r.tokensBody}/${r.windowBody}`)
  }

  // ② 模板占比越大，差越多
  {
    const small = bodyFromTemplateShare(100000, 200000, 0.2).pctBody
    const big = bodyFromTemplateShare(100000, 200000, 0.6).pctBody
    const gapSmall = 50 - small
    const gapBig = 50 - big
    bcheck('模板占比越大差越多', gapBig > gapSmall && gapSmall > 0, `gap(20%)=${gapSmall.toFixed(2)} gap(60%)=${gapBig.toFixed(2)}`)
  }

  // ③ 拿不到 surface / ratio 无效时回退等于 pct
  {
    const noSession = measure({})
    bcheck('无 surface 时 measure 回退 pctBody=pct', noSession.pctBody === noSession.pct, `pctBody=${noSession.pctBody} pct=${noSession.pct}`)
    const r0 = bodyFromTemplateShare(1000, 2000, 0)
    bcheck('ratio 无效时 body 等于总占比', r0.pctBody === 50, `pctBody=${r0.pctBody}`)
  }

  // ④ 配置 pctExcludeTemplate=false 时两者相等（归一化后关闭）
  {
    const on = normalizeMeter({})
    const off = normalizeMeter({ pctExcludeTemplate: false })
    bcheck('默认 pctExcludeTemplate=true', on.pctExcludeTemplate === true, `value=${on.pctExcludeTemplate}`)
    bcheck('可配置 pctExcludeTemplate=false', off.pctExcludeTemplate === false, `value=${off.pctExcludeTemplate}`)
    const offMeasure = measure({ cfg: { pctExcludeTemplate: false } })
    bcheck('配置 false 时 pctBody === pct', offMeasure.pctBody === offMeasure.pct, `pctBody=${offMeasure.pctBody} pct=${offMeasure.pct}`)
  }

  const bad = bodyResults.filter((x) => !x.ok)
  for (const r of bodyResults) check(`[正文百分比] ${r.name}`, r.ok, r.detail)
  console.log(`正文百分比用例：${bodyResults.length - bad.length}/${bodyResults.length} 通过`)
  if (bad.length) process.exitCode = 1
} catch (e) {
  console.log('正文百分比用例异常：', e && e.message)
  process.exitCode = 1
}

// ================================================================ 19. 会话面板（已省 token / 命中率 / 恢复次数）
try {
  const panelResults = []
  const pcheck = (name, ok, detail) => panelResults.push({ name, ok, detail })

  // ① 日志字数累加与折算
  {
    const log = [
      '2026-12-02T01:00:00.000Z [slim-context] 工具批次 → 归档 0 条（腾出约 120 字，保留最近 2 轮）',
      '2026-12-02T01:05:00.000Z [slim-context] 闲置 40 分钟 → 归档 1 条（腾出 30 字）',
      '2026-12-02T01:06:00.000Z [slim-context] step/start 补写成功 2 条',
    ].join('\n')
    pcheck('日志累加「腾出约 N 字」', parseSavedChars(log) === 150, `得到 ${parseSavedChars(log)}，期望 150`)
    pcheck('0 字不误加', parseSavedChars('腾出约 0 字 腾出约 0 字') === 0, `得到 ${parseSavedChars('腾出约 0 字 腾出约 0 字')}`)
    pcheck('字数折 token（160 字 ÷ 1.6 = 100）', savedTokensFromChars(160) === 100, `得到 ${savedTokensFromChars(160)}`)
  }

  // ② 命中率只取最后 5 条（分母 = inputTokens + cacheReadTokens，不能用 totalTokens）
  {
    const usages = [
      { cacheReadTokens: 99999, inputTokens: 1, totalTokens: 100000 },
      { cacheReadTokens: 10, inputTokens: 90, totalTokens: 100 },
      { cacheReadTokens: 20, inputTokens: 80, totalTokens: 100 },
      { cacheReadTokens: 30, inputTokens: 70, totalTokens: 100 },
      { cacheReadTokens: 40, inputTokens: 60, totalTokens: 100 },
      { cacheReadTokens: 50, inputTokens: 50, totalTokens: 500 },
    ]
    // 后 5 条：cache 10+20+30+40+50 = 150，分母 (90+10)+(80+20)+(70+30)+(60+40)+(50+50) = 500 → 30%
    pcheck('命中率取最后 5 条', parseHitRate(usages) === 30, `得到 ${parseHitRate(usages)}，期望 30`)
    pcheck('无 usage 返回 null', parseHitRate([]) === null, `得到 ${parseHitRate([])}`)
    pcheck('分母为 0 的样本跳过', parseHitRate([{ cacheReadTokens: 0, inputTokens: 0, totalTokens: 0 }]) === null, 'n/a')
  }

  // ③ panel-counts 读写
  {
    pcheck('坏 JSON 算 0', parseRetrieves('{oops') === 0, `得到 ${parseRetrieves('{oops')}`)
    pcheck('负数算 0', parseRetrieves('{"retrieves":-3}') === 0, `得到 ${parseRetrieves('{"retrieves":-3}')}`)
    pcheck('正常值原样读', parseRetrieves('{"retrieves":7}') === 7, `得到 ${parseRetrieves('{"retrieves":7}')}`)
  }

  // ④ 归档原文找回 + 计数 + API/工具注册（临时目录，不碰真数据）
  {
    const dir = tmpWorkspace('panel')
    const countsFile = path.join(dir, 'panel-counts.json')
    writeText(path.join(dir, 'dropped-20261202.jsonl'), [
      JSON.stringify({ ts: 'x', sessionId: 'session-abc-123', seq: 41, reason: 'tool-batch', message: { role: 'tool', content: [{ type: 'text', text: '不要这条' }] } }),
      JSON.stringify({ ts: 'y', sessionId: 'session-abc-123', seq: 42, reason: 'emergency-prune', message: { role: 'tool', content: [{ type: 'text', text: '这是被裁掉的原文' }] } }),
    ].join('\n') + '\n')
    const got = retrieveFromDropped(dir, 'abc-123', 42)
    pcheck('按 seq + 短 sessionId 找回原文', got && got.text === '这是被裁掉的原文', JSON.stringify(got && (got.text || got.error)))
    pcheck('找不存在的 seq 返回 error', !!retrieveFromDropped(dir, 'abc-123', 999).error, 'n/a')

    pcheck('初始 retrieves=0', readRetrieves(countsFile) === 0, `得到 ${readRetrieves(countsFile)}`)
    pcheck('bump 后 =1', bumpRetrieves(countsFile) === 1 && readRetrieves(countsFile) === 1, `得到 ${readRetrieves(countsFile)}`)

    const routes = {}
    const tools = {}
    const fakeCtx = {
      inject(services, cb) {
        const name = services[0]
        const c = {
          webServer: { register: (r) => { routes[r.path] = r; return () => {} } },
          get(k) {
            if (k === 'tools') return { register: (def) => { tools[def && def.name] = def; return () => {} } }
            if (k === 'webServer') return c.webServer
            return undefined
          },
          effect(fn) { fn(); return () => {} },
        }
        cb(c)
      },
    }
    installPanel(fakeCtx, { archiveDir: dir })
    pcheck('API 路由 /api/slim-panel/stats 已注册', !!routes['/api/slim-panel/stats'], Object.keys(routes).join(','))
    pcheck('工具 slim_retrieve 已注册', !!tools.slim_retrieve, Object.keys(tools).join(','))

    if (routes['/api/slim-panel/stats']) {
      let body = ''
      const res = { writeHead() {}, end(s) { body = s } }
      await routes['/api/slim-panel/stats'].handler({ method: 'GET' }, res)
      let parsed = null
      try { parsed = JSON.parse(body) } catch {}
      pcheck('stats 返回三个字段', !!parsed && ['savedTokens', 'hitRate', 'retrieves'].every((k) => k in parsed), body.slice(0, 160))
      pcheck('stats 里 retrieves 读的是真实计数', !!parsed && parsed.retrieves === 1, `得到 ${parsed && parsed.retrieves}`)
    }

    if (tools.slim_retrieve) {
      const before = readRetrieves(countsFile)
      const out = await tools.slim_retrieve.execute({ sessionId: 'abc-123', seq: 42 })
      pcheck('slim_retrieve 返回原文', out && out.text === '这是被裁掉的原文', JSON.stringify(out && (out.text || out.error)))
      pcheck('每调用一次 retrieves +1', readRetrieves(countsFile) === before + 1, `前 ${before}，后 ${readRetrieves(countsFile)}`)
    }
  }

  for (const r of panelResults) check(`[会话面板] ${r.name}`, r.ok, r.detail)

  // 2026-12-05 新增：jit 审计红线 + 归档全文检索 + 归档脱敏
  try {
    const { extractRequirements, auditDraft } = await import('./lib/jit.mjs')
    const reqs = extractRequirements([{ role: 'user', content: [{ type: 'text', text: '体检放半夜，别在白天跑。最少压 1.5 个百分点。' }] }])
    check('[jit] 抽要求', reqs.length === 2, JSON.stringify(reqs))
    check('[jit] 漏要求能查出来', auditDraft('只写目标。', reqs).length === 2, '')
    check('[jit] 覆盖了就不报', auditDraft('体检放半夜，别在白天跑；最少压 1.5 个百分点。', reqs).length === 0, '')
    check('[jit] 抄原话不算覆盖', auditDraft('## 2 约束\n- 有子代理时才跑\n## 4 近期原话\n- 子代理看护没子代理时不要跑', ['子代理看护没子代理时不要跑']).length === 1, '')
    const { searchDropped } = await import('./lib/archive-search.mjs')
    const tmpSearch = tmpWorkspace('archive-search')
    fs.writeFileSync(path.join(tmpSearch, 'dropped-20261205.jsonl'), JSON.stringify({ ts: 't', seq: 7, message: { role: 'tool', content: [{ type: 'text', text: '限速到 17:57' }] } }) + '\n', 'utf8')
    const rs = searchDropped({ dir: tmpSearch, query: '限速' })
    check('[archive] 全文检索命中', rs.hits.length === 1 && rs.hits[0].seq === 7, JSON.stringify(rs.hits))
    // BM25 排序：词频高的排前，整句命中的额外加权
    const tmpBm = tmpWorkspace('archive-bm25')
    const mk = (seq, text) => JSON.stringify({ ts: 't', seq, message: { role: 'tool', content: [{ type: 'text', text }] } }) + '\n'
    fs.writeFileSync(path.join(tmpBm, 'dropped-20261205.jsonl'),
      mk(1, '限速一次就完事了，别的没有')
      + mk(2, '限速 限速 限速 限速 限速 限速 限速 限速 限速，反复限速')
      + mk(3, '这段完全不提那个词'), 'utf8')
    const rb = searchDropped({ dir: tmpBm, query: '限速' })
    check('[archive] BM25 词频高的排前', rb.hits.length === 2 && rb.hits[0].seq === 2, JSON.stringify(rb.hits.map((h) => [h.seq, h.score])))
    const { redactSecrets } = await import('./lib/archive.mjs')
    check('[archive] 密钥脱敏', redactSecrets('key sk-abcdefghijklmnop1234 token=abc123456').includes('[已脱敏]'), '')
  } catch (e) {
    check('[jit/archive] 新用例', false, String(e && e.message))
  }

  const badPanel = panelResults.filter((x) => !x.ok)
  console.log(`会话面板用例：${panelResults.length - badPanel.length}/${panelResults.length} 通过`)
  if (badPanel.length) process.exitCode = 1
} catch (e) {
  console.log('会话面板用例异常：', e && e.message)
  process.exitCode = 1
}

// ---------- DSPC 粗粒度：TF-IDF 中段选行（2026-12-10） ----------
try {
  const lines = []
  for (let i = 0; i < 60; i++) lines.push(`[${i}] INFO 处理第 ${i} 条普通记录，状态正常`)
  lines[20] = '[20] ERROR 连接 Redis 超时 ECONNREFUSED 127.0.0.1:6379 重试 3 次仍失败'
  lines[35] = '[35] WARN 缓存命中率跌到 12%，怀疑 prefix 被 invalidate'
  const out = pruneByKind(lines.join('\n'), 'log', 200)
  check('[dspc] 日志压缩后更短', out && out.length < lines.join('\n').length * 0.5, out && out.length)
  check('[dspc] 错误行保住', out && out.includes('ECONNREFUSED'), '')
  check('[dspc] 警告行保住', out && out.includes('prefix 被 invalidate'), '')
  check('[dspc] 普通 INFO 行没被当中段重点留下', out && (out.match(/按重要性留/g) || []).length === 0 || !/按重要性留 \d+ 行\]…\n\[\d+\] INFO/.test(out), '')

  // 全普通日志：中段全砍，不留垃圾
  const plain = []
  for (let i = 0; i < 60; i++) plain.push(`[${i}] INFO 处理第 ${i} 条普通记录，状态正常`)
  const out2 = pruneByKind(plain.join('\n'), 'log', 200)
  check('[dspc] 全普通日志不留中段', out2 && !out2.includes('按重要性留'), '')

  // tfidfTopLines 本身：ERROR 行必须进结果
  const picked = tfidfTopLines(['普通行 A', '普通行 B', 'ERROR 数据库连接失败 timeout', '普通行 C', '普通行 D'], 2, 200)
  check('[dspc] tfidfTopLines 挑中错误行', picked.some((l) => l.includes('ERROR')), JSON.stringify(picked))
} catch (e) {
  check('[dspc] 新用例', false, String(e && e.message))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败（压缩 ${DEFAULTS.pressureStartPct}%→${DEFAULTS.pressureTargetPct}%，maxChars=${DEFAULTS.maxChars}，交接=压缩后写，告警默认关）`)
process.exit(fail === 0 ? 0 : 1)
