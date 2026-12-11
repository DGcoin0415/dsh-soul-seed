// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · idle —— 「事办完了 / 闲置久了」就归档老对话
 *
 * 2026-11-28 master 定（20:54 + 20:55）：
 *   触发三条，命中任意一条就动手，不等别的：
 *     1. 事件结束 · 任务.md 状态变化 —— 某条从「进行中/待办」变成「已完成」；
 *        靠文件 mtime + 内容 diff 判断，不调模型。
 *     2. 事件结束 · 主人明说办完 —— 当前轮 user 里有「好了 / 搞定了 / 办完了 /
 *        完事了 / 结束了 / 就这么定了」，且这一轮已经有过工具调用；
 *     3. 闲置兜底 —— 会话最后一次活动距今 ≥ idleArchiveMinutes（默认 20 分钟）。
 *   归档谁：最近 idleKeepTurns（默认 2）轮真人对话以外的更老整段——
 *   老工具输出换一行摘要、老整轮写进 dropped-*.jsonl 并在原位插索引占位
 *   （复用 trim 那套 archive/placeholder，不写第二套）。
 *   永不触碰：当前轮、最近一组工具调用+结果、system、每轮注入块。
 *   同一段内容只归档一次：state 里记水位线 watermarkSeq，只往前推不回头。
 *   归档失败就跳过这一轮，不影响正常对话；归档成功按「接续」写法写一次交接。
 *
 * 挂载：跟着 trim 那一个 `agent/pre-step` 走（不重复注册）；trim 关掉时自己挂一个。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  classify,
  buildPlaceholder,
  buildToolDigest,
  messageChars,
  dropFileName,
} from './plan.mjs'
import { appendDropped } from './archive.mjs'
import { splitStablePrefix } from './prefix.mjs'
import {
  readSurface,
  firstText,
  collectRecentUserTexts,
  makePlaceholderMessage,
  currentTurnStep,
} from './surface.mjs'
import { findSessionFile } from './meter.mjs'
import { atomicWrite } from './handoff.mjs'
import { isExplicitPath, resolveWorkspace, sessionCwd, workspacePaths } from './workspace.mjs'

/**
 * 找 causal-client.mjs（联想插件的边库客户端）。跟 fold-rounds.mjs 里那份同源：
 * 源码副本与运行副本层数不同，按候选路径依次找，找不到返回 null（调用处记日志，别静默吞）。
 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/idle.mjs", e) }
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/idle.mjs", e) }
  }
  return null
}

export const IDLE_DEFAULTS = {
  enableIdleArchive: true,      // 闲置/事件归档总开关
  idleArchiveMinutes: 20,       // 闲置这条的分钟数；0 = 闲置这条关（事件两条照旧）
  idleKeepTurns: 2,             // 保留最近几轮真人对话（当前轮永远保留）
  idleOnTaskDone: true,         // 触发 1：任务.md 某条办完
  idleOnDoneWords: true,        // 触发 2：主人明说办完
  idleDoneWords: ['好了', '搞定了', '办完了', '完事了', '结束了', '就这么定了'],
  idleTasksFile: '',            // 空 = <workspace>/任务.md
  idleStateFile: '',            // 空 = <workspace>/state/idle-archive.json
  idleTaskSnapshotMaxChars: 20000, // 任务.md 只记这么多字，防源头疯长
  idleMaxSessions: 80,          // state 里最多记多少个会话
  // —— 工具批次归档（2026-11-28 21:10 master 定）：一个真人轮里工具链太长时，归档较老的那段 ——
  enableToolBatchArchive: true, // 工具批次归档总开关
  toolBatchMinCalls: 20,        // 当前真轮里跑完的工具调用 ≥ 这么多次才动手（2026-12-05：8→20，原 8 次一天触发上千次）
  toolBatchMinChars: 80000,     // 或者工具输出累计 ≥ 这么多字才动手；0 = 只按次数（2026-12-05：3万→8万）
  toolBatchKeep: 3,             // 最近几对「tool-call + 结果」完整保留
}

export function normalizeIdle(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const cfg = { ...IDLE_DEFAULTS }
  for (const key of Object.keys(IDLE_DEFAULTS)) {
    if (src[key] !== undefined) cfg[key] = src[key]
  }
  cfg.enableIdleArchive = cfg.enableIdleArchive !== false
  cfg.idleArchiveMinutes = Math.max(0, Number(cfg.idleArchiveMinutes) || 0)
  if (src.idleArchiveMinutes === undefined) cfg.idleArchiveMinutes = IDLE_DEFAULTS.idleArchiveMinutes
  cfg.idleKeepTurns = Math.max(1, Math.round(Number(cfg.idleKeepTurns) || IDLE_DEFAULTS.idleKeepTurns))
  cfg.idleOnTaskDone = cfg.idleOnTaskDone !== false
  cfg.idleOnDoneWords = cfg.idleOnDoneWords !== false
  cfg.idleTaskSnapshotMaxChars = Math.max(1000, Number(cfg.idleTaskSnapshotMaxChars) || 20000)
  cfg.idleMaxSessions = Math.max(1, Number(cfg.idleMaxSessions) || 80)
  cfg.enableToolBatchArchive = cfg.enableToolBatchArchive !== false
  cfg.toolBatchMinCalls = Math.max(1, Math.round(Number(cfg.toolBatchMinCalls) || IDLE_DEFAULTS.toolBatchMinCalls))
  cfg.toolBatchMinChars = Math.max(0, Number(cfg.toolBatchMinChars) || 0)
  cfg.toolBatchKeep = Math.max(1, Math.round(Number(cfg.toolBatchKeep) || IDLE_DEFAULTS.toolBatchKeep))
  const workspace = path.resolve(String(src.workspace || '').trim() || path.join(os.homedir(), '.dsh', 'im'))
  cfg.idleTasksFile = cfg.idleTasksFile || path.join(workspace, '任务.md')
  cfg.idleStateFile = cfg.idleStateFile || path.join(workspace, 'state', 'idle-archive.json')
  const words = Array.isArray(cfg.idleDoneWords) ? cfg.idleDoneWords.filter(Boolean) : IDLE_DEFAULTS.idleDoneWords
  cfg.idleDoneWords = words.length ? words.map(w => String(w)) : [...IDLE_DEFAULTS.idleDoneWords]
  return cfg
}

/* ==========================================================================
 * 纯规划：只算「哪些老消息可以整段归档」，不碰会话、不写文件
 * ======================================================================== */

function hasToolCall(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return content.some(block => block && (block.type === 'tool-call' || block.type === 'tool_call'))
}

function toolCallIds(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const out = []
  for (const block of content) {
    if (block && (block.type === 'tool-call' || block.type === 'tool_call') && block.id) out.push(String(block.id))
  }
  return out
}

/**
 * 配对闸：折叠区间里每个 tool/result 必须有同 callId 的 assistant tool-call 在区间内；
 * 区间内的 assistant tool-call 也必须在本区间内拿得到全部结果。
 * 迟到的重复结果、被水位线切开的半对，一律剔出折叠区间、原位留着，绝不单独折结果。
 * @returns {{runs:Array<{start:number,end:number,count:number}>, skipped:number}}
 */
export function pairedRunSegments(runs, entries) {
  const out = []
  let skipped = 0
  for (const run of Array.isArray(runs) ? runs : []) {
    const callIdx = new Map()
    const resultIdx = new Map()
    for (let i = run.start; i <= run.end; i++) {
      const m = entries[i]?.message
      if (m?.role === 'assistant') {
        const ids = toolCallIds(m)
        if (ids.length) callIdx.set(i, ids)
      } else if (m?.role === 'tool') {
        const id = String(m.toolCallId || '')
        if (id) resultIdx.set(i, id)
      }
    }
    const resultIds = new Set(resultIdx.values())
    const complete = new Set()
    for (const [i, ids] of callIdx) if (ids.every(id => resultIds.has(id))) complete.add(i)
    const keep = new Set(complete)
    for (const [i, id] of resultIdx) {
      for (const [ci, ids] of callIdx) {
        if (complete.has(ci) && ids.includes(id)) { keep.add(i); break }
      }
    }
    let start = -1
    for (let i = run.start; i <= run.end + 1; i++) {
      const ok = i <= run.end && keep.has(i)
      if (ok && start < 0) start = i
      if (!ok && start >= 0) {
        out.push({ start, end: i - 1, count: i - start })
        start = -1
      }
    }
    skipped += (run.end - run.start + 1) - keep.size
  }
  return { runs: out, skipped }
}

/**
 * 算一遍闲置归档方案。
 *
 * 规则：
 *   - system / 注入块 / 上次插的占位：一律不动；
 *   - 最近 idleKeepTurns 轮真人对话（从倒数第 K 条真 user 起）整段保留，当前轮一定在里头；
 *   - 最近一组工具调用 + 结果成对保留（哪怕它在保留轮之外）；
 *   - 更老的整轮按轮切，被切到的区间连成 runs；tool 结果和它的 assistant tool-call 同生共死，
 *     绝不留下孤儿 tool 结果或者缺结果的 tool-call。
 *
 * @param {Array<object>} messages 派生消息
 * @param {object} [options]
 * @returns {{total:number, runs:Array<{start:number,end:number,count:number}>, droppedCount:number,
 *            keptCount:number, floor:number, lastUser:number, keepTurns:number,
 *            droppedTurns:number, candidate:number[]}}
 */
export function planIdleArchive(messages, options = {}) {
  const cfg = { ...IDLE_DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const n = list.length
  const kinds = list.map(classify)
  const K = Math.max(1, Math.round(Number(cfg.idleKeepTurns) || IDLE_DEFAULTS.idleKeepTurns))

  const userIdx = []
  for (let i = 0; i < n; i++) if (kinds[i] === 'user') userIdx.push(i)
  const floor = userIdx.length > K ? userIdx[userIdx.length - K] : (userIdx.length ? userIdx[0] : n)
  const lastUser = userIdx.length ? userIdx[userIdx.length - 1] : -1

  const protectedSet = new Set()
  for (let i = 0; i < n; i++) {
    if (kinds[i] === 'system' || kinds[i] === 'injected' || kinds[i] === 'placeholder') protectedSet.add(i)
  }
  // 保留最近 K 轮（floor 起到末尾）；当前轮就在这里头
  for (let i = floor; i < n; i++) protectedSet.add(i)

  // 最近一组工具调用 + 结果，成对钉住（可能在保留轮之外）
  const lastToolPair = []
  if (cfg.keepLastTool !== false) {
    let callIdx = -1
    for (let i = n - 1; i >= 0; i--) if (kinds[i] === 'assistant-tool') { callIdx = i; break }
    if (callIdx >= 0) {
      lastToolPair.push(callIdx)
      protectedSet.add(callIdx)
      for (let j = callIdx + 1; j < n; j++) {
        if (kinds[j] !== 'tool') break
        lastToolPair.push(j)
        protectedSet.add(j)
      }
    }
  }

  // 老轮次（整轮）作为候选区
  const turns = []
  for (let u = 0; u < userIdx.length; u++) {
    const start = userIdx[u]
    if (start >= floor) break
    const end = Math.min(u + 1 < userIdx.length ? userIdx[u + 1] - 1 : n - 1, floor - 1)
    if (end >= start) turns.push({ start, end })
  }
  const candidate = new Set()
  for (const turn of turns) {
    for (let i = turn.start; i <= turn.end; i++) if (!protectedSet.has(i)) candidate.add(i)
  }

  // 工具调用 / 结果配对：同组只留一起留、只走一起走
  const callIdToAssistant = new Map()
  for (let i = 0; i < n; i++) {
    if (!hasToolCall(list[i])) continue
    for (const id of toolCallIds(list[i])) callIdToAssistant.set(id, i)
  }
  const resultsOf = new Map() // assistant 下标 -> 结果下标[]
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== 'tool') continue
    const id = String(list[i]?.toolCallId || '')
    const callIdx = callIdToAssistant.get(id)
    if (callIdx === undefined) continue
    if (!resultsOf.has(callIdx)) resultsOf.set(callIdx, [])
    resultsOf.get(callIdx).push(i)
  }
  for (let round = 0; round < 3; round++) {
    let changed = false
    for (const [callIdx, results] of resultsOf) {
      if (!candidate.has(callIdx)) {
        // 调用留着，结果也必须留着（否则孤儿 tool 结果）
        for (const j of results) if (candidate.delete(j)) changed = true
        continue
      }
      // 调用要归档，结果必须跟着走；只要有一个结果被钉住，整组都留
      if (results.some(j => protectedSet.has(j))) {
        if (candidate.delete(callIdx)) changed = true
        for (const j of results) if (candidate.delete(j)) changed = true
        continue
      }
      for (const j of results) if (!candidate.has(j)) { candidate.add(j); changed = true }
    }
    if (!changed) break
  }
  // 兜底：孤儿 tool 结果不归档
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== 'tool' || !candidate.has(i)) continue
    const callIdx = callIdToAssistant.get(String(list[i]?.toolCallId || ''))
    if (callIdx === undefined || !candidate.has(callIdx)) candidate.delete(i)
  }

  const runs = []
  let start = -1
  for (let i = 0; i <= n; i++) {
    const dropped = i < n && candidate.has(i)
    if (dropped && start < 0) start = i
    if (!dropped && start >= 0) {
      runs.push({ start, end: i - 1, count: i - start })
      start = -1
    }
  }

  return {
    total: n,
    runs,
    droppedCount: candidate.size,
    keptCount: n - candidate.size,
    floor,
    lastUser,
    keepTurns: K,
    droppedTurns: turns.length,
    candidate: [...candidate].sort((a, b) => a - b),
    lastToolPair,
  }
}

/* ==========================================================================
 * 工具批次归档（2026-11-28 21:10 master 定）
 *
 * 一个真人轮里几十次工具调用时，按「真人轮」归档永远归不到（当前轮都不能动）。
 * 这里只动**当前真人轮内部**：整轮不能归档时，把工具链里较老的那段连同
 * assistant tool-call + tool 结果成对归档，保留最近 toolBatchKeep 对。
 * 门槛：跑完的工具调用 ≥ toolBatchMinCalls，或工具输出累计 ≥ toolBatchMinChars。
 * ======================================================================== */

/**
 * 算一遍工具批次归档方案（纯函数）。
 * @returns {{total:number, turnStart:number, calls:number, completedCalls:number,
 *            pendingCalls:number, toolChars:number, qualified:boolean, keepPairs:number,
 *            keepPairIdxs:number[], candidate:number[], runs:Array<{start:number,end:number,count:number}>,
 *            droppedCount:number, droppedPairs:number, savedChars:number}}
 */
export function planToolBatchArchive(messages, options = {}) {
  const cfg = { ...IDLE_DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const n = list.length
  const kinds = list.map(classify)
  const keepPairs = Math.max(1, Math.round(Number(cfg.toolBatchKeep) || IDLE_DEFAULTS.toolBatchKeep))
  const empty = {
    total: n, turnStart: -1, calls: 0, completedCalls: 0, pendingCalls: 0, toolChars: 0,
    qualified: false, keepPairs, keepPairIdxs: [], candidate: [], runs: [],
    droppedCount: 0, droppedPairs: 0, savedChars: 0,
  }

  // 当前真人轮 = 最后一条真 user 之后（注入块不算）
  let turnStart = -1
  for (let i = n - 1; i >= 0; i--) if (kinds[i] === 'user') { turnStart = i; break }
  if (turnStart < 0) return empty

  // 当前轮里的工具对：assistant tool-call + 它下面的 tool 结果
  const pairs = []
  for (let i = turnStart + 1; i < n; i++) {
    if (kinds[i] === 'assistant-tool') {
      pairs.push({ callIdx: i, ids: toolCallIds(list[i]), resultIds: new Set(), resultIdxs: [], chars: 0, complete: false })
      continue
    }
    if (kinds[i] !== 'tool') continue
    if (pairs.length === 0) continue // 轮首出现裸工具结果：配对不上就整条留着
    const id = String(list[i]?.toolCallId || '')
    let target = null
    for (let p = pairs.length - 1; p >= 0; p--) {
      if (id && pairs[p].ids.includes(id)) { target = pairs[p]; break }
    }
    if (!target) target = pairs[pairs.length - 1]
    target.resultIdxs.push(i)
    if (id) target.resultIds.add(id)
    target.chars += messageChars(list[i])
  }
  for (const pair of pairs) {
    pair.complete = pair.ids.length > 0 && pair.ids.every(id => pair.resultIds.has(id)) && pair.resultIdxs.length > 0
  }

  const completed = pairs.filter(pair => pair.complete)
  const pending = pairs.filter(pair => !pair.complete)
  const calls = completed.length
  const toolChars = completed.reduce((sum, pair) => sum + pair.chars, 0)
  const minCalls = Math.max(1, Math.round(Number(cfg.toolBatchMinCalls) || IDLE_DEFAULTS.toolBatchMinCalls))
  const minChars = Math.max(0, Number(cfg.toolBatchMinChars) || 0)
  const qualified = calls >= minCalls || (minChars > 0 && toolChars >= minChars)

  const keepList = completed.slice(-keepPairs)
  // 不到门槛就一条都不选（候选空，调用方不会动手）
  const older = qualified ? completed.slice(0, Math.max(0, completed.length - keepPairs)) : []

  const protectedSet = new Set()
  for (let i = 0; i < n; i++) {
    if (kinds[i] === 'system' || kinds[i] === 'injected' || kinds[i] === 'placeholder') protectedSet.add(i)
  }
  protectedSet.add(turnStart) // 当前轮 user 永远留着
  for (const pair of keepList) {
    protectedSet.add(pair.callIdx)
    for (const j of pair.resultIdxs) protectedSet.add(j)
  }
  for (const pair of pending) {
    protectedSet.add(pair.callIdx)
    for (const j of pair.resultIdxs) protectedSet.add(j)
  }

  const candidate = new Set()
  const droppedPairsList = []
  for (const pair of older) {
    const lastResult = pair.resultIdxs[pair.resultIdxs.length - 1]
    let blocked = false
    for (let i = pair.callIdx; i <= lastResult; i++) {
      if (protectedSet.has(i)) { blocked = true; break }
    }
    if (blocked) continue // 这一段里有钉住的节点：整对留着，别拆
    droppedPairsList.push(pair)
    for (let i = pair.callIdx; i <= lastResult; i++) candidate.add(i)
  }

  const runs = []
  let start = -1
  for (let i = 0; i <= n; i++) {
    const dropped = i < n && candidate.has(i)
    if (dropped && start < 0) start = i
    if (!dropped && start >= 0) {
      runs.push({ start, end: i - 1, count: i - start })
      start = -1
    }
  }

  let savedChars = 0
  for (const i of candidate) savedChars += messageChars(list[i])
  const keepPairIdxs = []
  for (const pair of keepList) {
    keepPairIdxs.push(pair.callIdx)
    for (const j of pair.resultIdxs) keepPairIdxs.push(j)
  }

  return {
    total: n,
    turnStart,
    calls,
    completedCalls: calls,
    pendingCalls: pending.length,
    toolChars,
    qualified,
    keepPairs,
    keepPairIdxs,
    candidate: [...candidate].sort((a, b) => a - b),
    runs,
    droppedCount: candidate.size,
    droppedPairs: droppedPairsList.length,
    savedChars,
  }
}

/** 只留没归档过的（seq > 水位线）；被水位线切开的区间重新连段 */
export function freshRuns(planRuns, entries, watermarkSeq) {
  const out = []
  for (const run of Array.isArray(planRuns) ? planRuns : []) {
    let start = -1
    for (let i = run.start; i <= run.end; i++) {
      const fresh = Number(entries[i]?.seq) > Number(watermarkSeq)
      if (fresh && start < 0) start = i
      if (!fresh && start >= 0) { out.push({ start, end: i - 1, count: i - start }); start = -1 }
    }
    if (start >= 0) out.push({ start, end: run.end, count: run.end - start + 1 })
  }
  return out
}

/* ==========================================================================
 * 事件结束判定（纯函数，selftest 可直接跑）
 * ======================================================================== */

const ACTIVE_SECTION = /(进行中|待办|在办|doing|todo)/i
const DONE_SECTION = /(已完成|完成|办完|收尾|归档|结束|done)/i
const ACTIVE_MARK = /^\s*[-*]\s*\[(\s|~|进行中|doing)\]/i
const DONE_MARK = /^\s*[-*]\s*\[(x|X|✓|√|已完成|done)\]/i

function normalizeTaskLine(line) {
  return String(line || '')
    .replace(/^\s*[-*]\s*/, '')
    .replace(/^\s*\[[^\]]*\]\s*/, '')
    .replace(/^\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 解析任务.md：每条 bullet 归到 active / done。
 * 状态来源：行首 `[x]` / `[ ]` 标记优先；没有标记就看所在 `## 小节`。
 * @returns {Map<string, 'active'|'done'>}
 */
export function parseTaskStatus(text) {
  const out = new Map()
  let section = ''
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd()
    const heading = line.match(/^#{1,6}\s+(.+)$/)
    if (heading) { section = heading[1].trim(); continue }
    if (!/^\s*[-*]\s+/.test(line)) continue
    const key = normalizeTaskLine(line)
    if (!key) continue
    let status = ''
    if (DONE_MARK.test(line)) status = 'done'
    else if (ACTIVE_MARK.test(line)) status = 'active'
    else if (DONE_SECTION.test(section)) status = 'done'
    else if (ACTIVE_SECTION.test(section)) status = 'active'
    if (status) out.set(key, status)
  }
  return out
}

/**
 * 任务.md 前后 diff：找「原来在 进行中/待办，现在在 已完成」的条目。
 * @returns {{doneLines:string[], addedDone:string[]}}
 */
export function diffTaskDone(prevText, nextText) {
  const prev = parseTaskStatus(prevText)
  const next = parseTaskStatus(nextText)
  const doneLines = []
  const addedDone = []
  for (const [key, status] of next) {
    if (status !== 'done') continue
    if (prev.get(key) === 'active') doneLines.push(key)
    else if (!prev.has(key)) addedDone.push(key)
  }
  return { doneLines, addedDone }
}

/** 当前轮 user 里有没有「办完了」这类结束语（问句不算：好了没 / 搞定了吗） */
export function detectDoneWords(text, words = IDLE_DEFAULTS.idleDoneWords) {
  const s = String(text || '')
  const list = (Array.isArray(words) && words.length ? words : IDLE_DEFAULTS.idleDoneWords)
    .map(word => String(word || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  if (!s || list.length === 0) return null
  const re = new RegExp(`(${list.map(escapeRe).join('|')})(?!\\s*[吗没么?？])`)
  const m = s.match(re)
  return m ? m[1] : null
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 当前轮：最后一条真 user 之后有没有工具调用 */
export function turnHasToolCall(messages) {
  const list = Array.isArray(messages) ? messages : []
  let lastUser = -1
  for (let i = list.length - 1; i >= 0; i--) if (classify(list[i]) === 'user') { lastUser = i; break }
  if (lastUser < 0) return false
  for (let i = lastUser + 1; i < list.length; i++) if (classify(list[i]) === 'assistant-tool') return true
  return false
}

/* ==========================================================================
 * 时间：会话最后一次活动是什么时候
 * ======================================================================== */

function toMs(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    // 秒级时间戳（10 位）自动升成毫秒
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d{9,14}$/.test(trimmed)) return toMs(Number(trimmed))
    const ms = Date.parse(trimmed)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

function eventTime(event) {
  return toMs(event?.time ?? event?.ts ?? event?.timestamp ?? event?.createdAt
    ?? event?.data?.time ?? event?.data?.timestamp ?? event?.data?.ts)
}

/**
 * 会话最后一次活动：优先显式时间戳 → 当前轮之前的最后一条事件 → 上次 pre-step 的时间
 * → 会话文件 mtime（DSH 每写一条事件都会更新它）。
 * @returns {{ms:number|null, source:string}}
 */
export function resolveLastActivity(session, entries, prevSeenMs, cfg = {}) {
  const direct = toMs(session?.lastActivityAt ?? session?.updatedAt ?? session?.lastActivity)
  if (direct) return { ms: direct, source: 'session' }

  // 跳过末尾当前轮的新 user 消息，取上一条带时间戳的事件
  const list = Array.isArray(entries) ? entries : []
  let i = list.length - 1
  while (i >= 0 && classify(list[i].message) === 'user') i--
  for (; i >= 0; i--) {
    const ts = eventTime(list[i].event)
    if (ts) return { ms: ts, source: 'event' }
  }

  if (Number.isFinite(prevSeenMs) && prevSeenMs > 0) return { ms: prevSeenMs, source: 'pre-step' }

  const sid = String(session?.id || '')
  if (sid) {
    try {
      const file = findSessionFile(cfg.sessionsRoot || path.join(os.homedir(), '.dsh', 'sessions'), sid)
      if (file) {
        const stat = fs.statSync(file)
        const ms = stat.mtimeMs
        if (Number.isFinite(ms) && ms > 0) return { ms, source: 'session-file' }
      }
    } catch { /* 读不到就当下一次再说 */ }
  }
  return { ms: null, source: 'unknown' }
}

/* ==========================================================================
 * 真跑：状态 / 触发 / 归档 / 交接
 * ======================================================================== */

function emptyState() {
  return { version: 1, updatedAt: 0, tasks: {}, sessions: {} }
}

function loadState(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return emptyState()
    return {
      version: 1,
      updatedAt: Number(raw.updatedAt) || 0,
      tasks: raw.tasks && typeof raw.tasks === 'object' ? raw.tasks : {},
      sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    }
  } catch {
    return emptyState()
  }
}

/**
 * 装上闲置/事件归档。
 * @param {object} ctx DSH 插件上下文（测试可传假的）
 * @param {object} config 已解析配置
 * @param {{handoff?:object}} [deps]
 */
export function createIdleArchive(ctx = {}, config = {}, deps = {}) {
  // 闲置自己的键归一化；archiveDir / dryRun / 会话根目录这些用整份配置里的（跟 trim 同一套）
  const cfg = {
    ...(config && typeof config === 'object' ? config : {}),
    ...normalizeIdle(config),
  }
  const handoff = deps.handoff || null
  // 写占位的闸门：只在 step 打开时落盘，免得 log 里出现「不在 step 里」的 developer/message
  const appender = deps.appender || null
  // 2026-11-28 改：state / 任务账不再固定读 im 那份，按会话自己的工作区拆开；
  // 配置里显式写了 idleStateFile / idleTasksFile 就还是以配置为准。
  const stateOverride = isExplicitPath(config, 'idleStateFile') ? (config.idleStateFile || '') : ''
  const tasksOverride = isExplicitPath(config, 'idleTasksFile') ? (config.idleTasksFile || '') : ''
  const workspaceCache = new Map() // state 文件 -> { state, file, tasksFile, workspace }

  function workspaceStateFor(session) {
    const workspace = resolveWorkspace(config, session)
    const base = workspacePaths(workspace)
    const file = stateOverride || base.idleStateFile
    let rec = workspaceCache.get(file)
    if (!rec) {
      rec = { state: loadState(file), file, tasksFile: tasksOverride || base.tasksFile, workspace }
      workspaceCache.set(file, rec)
    }
    return rec
  }

  const defaultRecord = workspaceStateFor(null)
  const state = defaultRecord.state
  const stats = {
    checks: 0, archives: 0, archived: 0, queued: 0, savedChars: 0, skipped: 0, errors: 0,
    handoffs: 0, lastIdleMs: null, triggers: { idle: 0, 'task-done': 0, 'user-done': 0 },
  }

  function sessionState(stateObj, sid) {
    let rec = stateObj.sessions[sid]
    if (!rec || typeof rec !== 'object') {
      rec = { lastActivityMs: 0, archived: false, archivedAt: 0, watermarkSeq: -1, doneUserSeq: -1, lastSeenMs: 0, archives: 0 }
      stateObj.sessions[sid] = rec
    }
    for (const key of ['lastActivityMs', 'archivedAt', 'watermarkSeq', 'doneUserSeq', 'lastSeenMs', 'archives']) {
      if (!Number.isFinite(Number(rec[key]))) rec[key] = key === 'watermarkSeq' || key === 'doneUserSeq' ? -1 : 0
    }
    rec.archived = rec.archived === true
    return rec
  }

  function persist(rec) {
    if (!rec) return
    try {
      const sids = Object.keys(rec.state.sessions)
      if (sids.length > cfg.idleMaxSessions) {
        sids.sort((a, b) => Number(rec.state.sessions[b]?.archivedAt || 0) - Number(rec.state.sessions[a]?.archivedAt || 0))
        for (const sid of sids.slice(cfg.idleMaxSessions)) delete rec.state.sessions[sid]
      }
      const text = JSON.stringify({ ...rec.state, updatedAt: Date.now() }, null, 2)
      atomicWrite(rec.file, text + '\n')
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 闲置归档状态写不了：${error?.message ?? error}`)
    }
  }

  /** 任务.md 有没有「某条办完」；第一次见到只记快照，不触发 */
  function checkTaskDone(rec, now) {
    const file = rec.tasksFile
    let text = ''
    let mtimeMs = 0
    try {
      const stat = fs.statSync(file)
      mtimeMs = stat.mtimeMs
      text = fs.readFileSync(file, 'utf8')
    } catch {
      return null
    }
    const clipped = text.length > cfg.idleTaskSnapshotMaxChars ? text.slice(0, cfg.idleTaskSnapshotMaxChars) : text
    const prev = rec.state.tasks[file]
    const hash = `${text.length}:${mtimeMs}`
    if (!prev) {
      rec.state.tasks[file] = { at: now, mtimeMs, hash, text: clipped }
      return null
    }
    if (prev.hash === hash) return null
    const diff = diffTaskDone(prev.text || '', clipped)
    rec.state.tasks[file] = { at: now, mtimeMs, hash, text: clipped }
    if (diff.doneLines.length === 0) return null
    return { file, doneLines: diff.doneLines, addedDone: diff.addedDone }
  }

  function applyRuns(session, entries, runs, reason) {
    // 硬闸门：稳定前缀模板（开头连续 system/注入块）一条都不许进归档区间
    const templateEnd = splitStablePrefix(entries.map(e => e.message), cfg).templateEnd
    const safeRuns = (Array.isArray(runs) ? runs : []).filter(run => run.start >= templateEnd)
    if (safeRuns.length === 0) {
      return { applied: 0, archived: 0, savedChars: 0, maxSeq: -1, blockedByTemplate: true }
    }
    runs = safeRuns
    // 写回前再验一次配对：freshRuns 按水位线切过一刀，可能把调用和结果切成两半。
    // 凑不成对的条目原位留着，只折配好的段；宁可少腾一点，也不写出「有调用没结果」的折叠。
    const paired = pairedRunSegments(runs, entries)
    runs = paired.runs
    if (paired.skipped > 0) {
      ctx.logger?.info?.(`[slim-context] 闲置归档配对闸：${paired.skipped} 条调用/结果凑不成对，原位保留不折`)
    }
    if (runs.length === 0) {
      return { applied: 0, archived: 0, savedChars: 0, maxSeq: -1, blockedByPairing: true }
    }
    // 相邻/近邻的段并成一段：一次归档只留一个占位节点（2026-12-01 修）
    const merged = []
    for (const run of runs) {
      const last = merged[merged.length - 1]
      if (last && run.start <= last.end + 2) last.end = Math.max(last.end, run.end)
      else merged.push({ ...run })
    }
    runs = merged
    const fileName = dropFileName(cfg.archiveDir)
    const droppedEntries = []
    for (const run of runs) {
      for (let i = run.start; i <= run.end; i++) {
        droppedEntries.push({ seq: entries[i].seq, reason, message: entries[i].message })
      }
    }
    if (droppedEntries.length === 0) return { applied: 0, archived: 0, savedChars: 0, maxSeq: -1 }
    if (cfg.archive !== false) {
      try {
        appendDropped({ dir: cfg.archiveDir, sessionId: session.id, entries: droppedEntries })
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 闲置归档写 jsonl 失败，这一轮跳过：${error?.message ?? error}`)
        return { applied: 0, archived: 0, savedChars: 0, maxSeq: -1, failed: true }
      }
    }
    // 归档成功后两件事一起做（2026-12-02 master 定，跟折叠那条路径对齐）：
    //   ① 登记「哪段被折了、原文在哪个 jsonl」——之后能顺着索引捞原文；
    //   ② 把被折内容的「因→果」抽成因果边——之后能顺着因果链查当初为什么这么定。
    void (async () => {
      const seqs = droppedEntries.map((d) => Number(d.seq)).filter((n) => Number.isFinite(n))
      const range = seqs.length ? `${Math.min(...seqs)}..${Math.max(...seqs)}` : ''
      let recordEvent = null
      let recordEdge = null
      try {
        const clientUrl = causalClientUrl()
        if (clientUrl) {
          const client = await import(clientUrl)
          recordEvent = client.recordEvent || null
          recordEdge = client.recordEdge || null
        }
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 因果边库没接上（不影响归档）：${error?.message || error}`)
      }
      if (recordEvent) {
        try {
          await recordEvent({
            kind: 'slim.archive',
            title: `闲置归档 ${droppedEntries.length} 条${range ? `（seq ${range}）` : ''}`,
            source: `slim-context:${session.id || ''}`,
          })
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/idle.mjs", e) }
      }
      if (recordEdge && cfg.causalTags !== false) {
        try {
          const { extractCausalPairs } = await import('./causal-tags.mjs')
          const picked = droppedEntries.map((d) => {
            const msg = d.message ?? d.msg ?? d
            return {
              seq: Number(d.seq),
              text: typeof msg === 'string' ? msg : '',
              content: msg && typeof msg === 'object' ? msg.content : undefined,
            }
          })
          const pairs = extractCausalPairs(picked, { maxPairs: 8 })
          for (const p of pairs) {
            await recordEdge({
              cause: p.cause,
              effect: p.effect,
              tags: [...p.tags, 'slim.archive'],
              source: `slim-context:${session.id || ''}#${fileName || ''}#seq${p.seq}`,
            })
          }
          if (pairs.length > 0) {
            ctx.logger?.info?.(`[slim-context] 闲置归档因果标签：抽出 ${pairs.length} 条边（seq ${range}）`)
          }
        } catch (error) {
          ctx.logger?.warn?.(`[slim-context] 因果标签抽取失败（不影响归档）：${error?.message || error}`)
        }
      }
    })()
    if (cfg.dryRun) return { applied: 0, archived: droppedEntries.length, savedChars: 0, maxSeq: -1, dryRun: true }

    // 装配错误就当场抛：生产装配必须传 appender；裸 session.append 会把 developer/message
    // 落在上一步 step/end 和下一步 step/start 之间的缝里，回放直接判 corrupt。
    if (!appender || typeof appender.append !== 'function') {
      throw new Error('[slim-context] 装配错误：闲置归档没有 safe-append 写入口（appender），拒绝直接 session.append —— 那会写出 turn/step 不匹配的坏日志')
    }

    let applied = 0 // 占位真的写进日志、覆盖了多少条原消息
    let queued = 0  // 占位已排队、等 step/start 补写，覆盖多少条原消息（还没落盘）
    let savedChars = 0
    let maxSeq = -1
    for (const entry of droppedEntries) if (Number(entry.seq) > maxSeq) maxSeq = Number(entry.seq)
    for (const run of runs) {
      const droppedMessages = []
      const startSeq = Number(entries[run.start].seq)
      const endSeq = Number(entries[run.end].seq)
      // sourceEventSeqs 必须覆盖被影子掉的全部 surface 节点：不能只用 entries 里看得见的那些，
      // 有些节点（比如之前折叠留下的）还在 surface 里但 deriveEventMessage 跳过了，漏一个就整条写不进。
      const nodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : []
      const i0 = nodes.indexOf(startSeq)
      const i1 = nodes.indexOf(endSeq)
      let seqs
      if (i0 >= 0 && i1 >= i0) {
        seqs = nodes.slice(i0, i1 + 1)
      } else {
        seqs = []
        for (let i = run.start; i <= run.end; i++) seqs.push(Number(entries[i].seq))
      }
      for (let i = run.start; i <= run.end; i++) droppedMessages.push(entries[i].message)
      const parts = []
      if (cfg.placeholder !== false) parts.push(buildPlaceholder(droppedMessages, fileName))
      if (cfg.toolDigest !== false) parts.push(...buildToolDigest(droppedMessages))
      if (parts.length === 0) parts.push(buildPlaceholder(droppedMessages, fileName))
      const replacement = makePlaceholderMessage(parts.join('\n'))
      // 同一段内容的占位节点只写一次：会话里已经有同样一段文字就跳过（2026-12-01 修老毛病）
      const marker = parts.join('\n').slice(0, 60)
      let dup = false
      if (marker) {
        for (const e of entries) {
          try {
            if (e?.message && JSON.stringify(e.message).includes(marker)) { dup = true; break }
          } catch { /* 忽略 */ }
        }
      }
      if (dup) continue
      try {
        // 必须带 turn/step（同 trim：缺了会让整条会话每次发言都被 DSH 打回），
        // 而且只能在 step 开着的时候写；不在 step 里就排队，等下一步开头再落盘。
        // 返回值 false = 只排了队、还没落盘，不能算 applied。
        const at = currentTurnStep(entries)
        const op = { op: 'replace', startSeq, endSeq }
        const written = appender.append(session, 'developer/message', { turn: at.turn, step: at.step, message: replacement }, {
          surfaceOp: op,
          sourceEventSeqs: seqs,
        })
        if (written) {
          applied += run.count
          for (const msg of droppedMessages) savedChars += messageChars(msg)
        } else {
          queued += run.count
        }
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 闲置归档 surface 替换失败：${error?.message ?? error}`)
        break
      }
    }
    return { applied, queued, archived: droppedEntries.length, savedChars, maxSeq }
  }

  function writeHandoff(trigger, session, prunedCount, savedChars, entries, now) {
    if (!handoff || typeof handoff.write !== 'function') return null
    try {
      const r = handoff.write({
        afterTrim: true,
        trigger,
        idleMinutes: cfg.idleArchiveMinutes,
        sessionId: String(session?.id || ''),
        sessionCwd: sessionCwd(session),
        prunedCount,
        savedChars,
        recentUserTexts: collectRecentUserTexts(entries, 5),
        at: now,
      })
      if (r?.written) stats.handoffs += 1
      return r
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 写交接失败：${error?.message ?? error}`)
      return null
    }
  }

  /**
   * 每次 `agent/pre-step` 调一次。返回结果只给测试/日志看，不抛错。
   */
  function check(agent) {
    const out = { archived: false, trigger: null, reason: '', applied: 0, savedChars: 0, batches: 0, pairs: 0 }
    if (!cfg.enableIdleArchive) { out.reason = 'enableIdleArchive=false'; return out }
    const session = agent && agent.session
    if (!session || typeof session.append !== 'function' || typeof session.deriveEventMessage !== 'function') {
      out.reason = '没有可用会话'
      return out
    }
    stats.checks += 1
    const now = Date.now()
    const sid = String(session.id || '')
    // 这个会话自己的工作区（state / 任务账按 cwd 拆开，互不串）
    const wsRec = workspaceStateFor(session)
    const st = sessionState(wsRec.state, sid)
    const prevSeenMs = st.lastSeenMs
    let entries
    try {
      entries = readSurface(session)
    } catch (error) {
      stats.errors += 1
      out.reason = `读 surface 失败：${error?.message ?? error}`
      return out
    }
    if (entries.length === 0) { st.lastSeenMs = now; out.reason = '空会话'; return out }

    let trigger = null

    // 1) 事件结束 · 任务.md 某条办完
    if (cfg.idleOnTaskDone) {
      try {
        const hit = checkTaskDone(wsRec, now)
        if (hit) trigger = { kind: 'task-done', detail: hit }
      } catch (error) {
        stats.errors += 1
      }
    }

    // 2) 事件结束 · 主人明说办完 + 本轮动过工具
    if (!trigger && cfg.idleOnDoneWords) {
      let lastUser = -1
      for (let i = entries.length - 1; i >= 0; i--) {
        if (classify(entries[i].message) === 'user') { lastUser = i; break }
      }
      if (lastUser >= 0 && st.doneUserSeq !== entries[lastUser].seq) {
        const text = firstText(entries[lastUser].message)
        const word = detectDoneWords(text, cfg.idleDoneWords)
        if (word && turnHasToolCall(entries.map(e => e.message))) {
          trigger = { kind: 'user-done', detail: { seq: entries[lastUser].seq, text, word } }
        }
      }
    }

    // 3) 兜底 · 闲置够久
    if (!trigger && cfg.idleArchiveMinutes > 0) {
      const activity = resolveLastActivity(session, entries, prevSeenMs, cfg)
      if (activity.ms) {
        const idleMs = Math.max(0, now - activity.ms)
        stats.lastIdleMs = idleMs
        if (idleMs >= cfg.idleArchiveMinutes * 60000) {
          if (!(st.archived && st.lastActivityMs === activity.ms)) {
            trigger = { kind: 'idle', detail: { activityMs: activity.ms, idleMs, source: activity.source } }
          }
        }
      }
    }

    st.lastSeenMs = now

    // 任务/结束语这两条是「只认一次」：先记下，重复触发不再动手
    if (trigger && trigger.kind === 'user-done') st.doneUserSeq = trigger.detail.seq

    let appliedTotal = 0
    let queuedTotal = 0
    let savedTotal = 0
    const triggersSeen = []
    let batchInfo = null

    // A. 整轮归档（任务办完 / 主人说办完 / 闲置够久）
    if (trigger) {
      const plan = planIdleArchive(entries.map(e => e.message), cfg)
      const runs = freshRuns(plan.runs, entries, st.watermarkSeq)
      if (runs.length > 0) {
        const result = applyRuns(session, entries, runs, trigger.kind === 'idle' ? 'idle-archive' : trigger.kind)
        if (result.failed) {
          stats.errors += 1
          persist(wsRec)
          out.reason = '归档失败，跳过这一轮'
          return out
        }
        if (result.applied > 0 || result.queued > 0) {
          st.watermarkSeq = Math.max(Number(st.watermarkSeq) || -1, result.maxSeq)
          appliedTotal += result.applied
          queuedTotal += result.queued
          savedTotal += result.savedChars
          triggersSeen.push(trigger.kind)
        }
      }
    }

    // B. 工具批次归档：一个真人轮里工具链太长时，收走较老的那段。
    //    整轮归档够不到的地方（比如只有一个真人轮的长任务）由它补上；整轮归档后重读 surface。
    //    同一次 check 里 A 已经折过就不再叠一层，否则一次检查会插两个占位节点（2026-12-01 修）。
    if (cfg.enableToolBatchArchive && appliedTotal === 0) {
      const after = appliedTotal > 0 ? readSurface(session) : entries
      const batch = planToolBatchArchive(after.map(e => e.message), cfg)
      batchInfo = {
        calls: batch.calls, toolChars: batch.toolChars, keptPairs: batch.keepPairs,
        droppedPairs: batch.droppedPairs, qualified: batch.qualified,
      }
      if (batch.qualified) {
        const runs = freshRuns(batch.runs, after, st.watermarkSeq)
        if (runs.length > 0) {
          const result = applyRuns(session, after, runs, 'tool-batch')
          if (result.applied > 0 || result.queued > 0) {
            // 水位线按「这批实际覆盖到的最大 seq」推，别用 result.maxSeq：
            // 某些路径它会是 -1，水位不前进 → 下一轮又把同一批当新的，占位节点越加越多（2026-12-01 修）。
            let maxSeq = Number(st.watermarkSeq) || -1
            for (const run of runs) {
              for (let i = run.start; i <= run.end; i++) {
                const s = Number(after[i]?.seq)
                if (Number.isFinite(s) && s > maxSeq) maxSeq = s
              }
            }
            if (Number.isFinite(Number(result.maxSeq)) && Number(result.maxSeq) > maxSeq) maxSeq = Number(result.maxSeq)
            st.watermarkSeq = maxSeq
            appliedTotal += result.applied
            queuedTotal += result.queued
            savedTotal += result.savedChars
            triggersSeen.push('tool-batch')
            stats.lastToolBatch = { ...batchInfo, runs: runs.length, applied: result.applied, queued: result.queued }
            out.batches = 1
            out.pairs = batch.droppedPairs
          } else if (result.failed) {
            stats.errors += 1
          }
        }
      }
    }

    // C. 这一段闲置一律记成处理过：不管整轮还是工具批次有没有真的动手
    if (trigger && trigger.kind === 'idle') {
      st.lastActivityMs = trigger.detail.activityMs
      st.archived = true
    }

    if (appliedTotal === 0 && queuedTotal === 0) {
      stats.skipped += 1
      persist(wsRec)
      out.reason = trigger ? '没有可归档的旧内容' : '没有触发（没办完、没闲置够，工具批次也没到门槛）'
      return out
    }

    st.archivedAt = now
    st.archives = (Number(st.archives) || 0) + 1
    stats.archives += 1
    stats.archived += appliedTotal
    stats.queued += queuedTotal
    stats.savedChars += savedTotal
    for (const kind of triggersSeen) stats.triggers[kind] = (stats.triggers[kind] || 0) + 1

    const kindText = triggersSeen.map((kind) => {
      if (kind === 'idle') return `闲置 ${Math.round((trigger?.detail?.idleMs || 0) / 60000)} 分钟`
      if (kind === 'task-done') return '任务.md 有活办完'
      if (kind === 'user-done') return '主人说办完'
      return '工具批次'
    }).join(' + ')
    const line = `[slim-context] ${kindText} → 当场归档 ${appliedTotal} 条`
      + (queuedTotal > 0 ? `、排队 ${queuedTotal} 条等 step/start 补写` : '')
      + `（腾出约 ${savedTotal} 字`
      + (triggersSeen.includes('tool-batch')
        ? `，工具批次丢 ${batchInfo?.droppedPairs ?? 0} 对、保留最近 ${cfg.toolBatchKeep} 对`
        : `，保留最近 ${cfg.idleKeepTurns} 轮`)
      + '）'
    if (cfg.notify) {
      ctx.logger?.info?.(line)
      try {
        fs.mkdirSync(cfg.archiveDir, { recursive: true })
        fs.appendFileSync(path.join(cfg.archiveDir, 'slim-context.log'), `${new Date().toISOString()} ${line} · 会话 ${sid.slice(-8)}\n`, 'utf8')
      } catch { /* 日志写不了不影响 */ }
    }

    const handoffTrigger = triggersSeen.length > 1 ? 'combined' : triggersSeen[0]
    writeHandoff(handoffTrigger, session, appliedTotal + queuedTotal, savedTotal, entries, now)
    persist(wsRec)
    return { ...out, archived: true, trigger: triggersSeen.join('+'), applied: appliedTotal, queued: queuedTotal, savedChars: savedTotal }
  }

  return {
    cfg, stats, check, state,
    _sessionState: (sid, session) => sessionState(workspaceStateFor(session).state, sid),
    // 自测用：看这个会话解析到哪个工作区的 state / 任务账
    _workspaceStateFor: (session) => workspaceStateFor(session),
  }
}

/**
 * 单独挂闲置归档（只有在 enableTrim=false 时才用；trim 开着时走 trim 那个 pre-step，不重复注册）。
 */
export function installIdleArchive(ctx = {}, config = {}, deps = {}) {
  const idle = deps.idle || createIdleArchive(ctx, config, deps)
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      idle.check(payload?.agent)
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] ${error?.message ?? error}`)
    }
    return next()
  })
  return idle
}

export const _internals = { toMs, eventTime }
