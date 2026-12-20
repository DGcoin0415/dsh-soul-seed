// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · trim —— 发请求前裁剪会话历史
 *
 * 机制（查到的）：DSH 的 `agent/request` / `llm/stream` 都改不了发出去的 messages；
 * 能改的是会话的 **surface**：像 `dsh-compaction-basic` 那样，
 * `session.append('developer/message', msg, { surfaceOp: { op:'replace', startSeq, endSeq } })`
 * 把一段旧消息从「模型可见历史」里遮掉（原事件仍留在日志里）。
 * 这里在 `agent/pre-step`（waterfall，请求组装之前）算规则、写归档、落 surface 替换。
 *
 * 2026-11-28 21:11 master 定的压缩规则：
 *   真实占用 70% 才动手 → 一次压到 45% 左右 → 低于 45% 后彻底不动 →
 *   等占用再涨回 70% 才压下一次（迟滞，避免每轮都压）。
 *   每次真的压完，交给 handoff 写一次交接。
 *
 * 被压掉的原工具输出：<archiveDir>/dropped-YYYYMMDD.jsonl，一条不丢。
 */
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { charsPerTokenFor, charsPerTokenForTool } from './tokenEstimate.mjs'
import { bump as bumpStats } from './stats-store.mjs'

// 2026-12-05 master 定：精确裁剪也要挪开「被搜到过的」条目（跟 fold-rounds 一个规则）。
// recall-hits 由 memory-index 的 memory_sessions 写，哈希取消息前 80 字，两边算法一致。
let _recallHitCache = { at: 0, set: new Set() }
function loadRecallHits() {
  const now = Date.now()
  if (now - _recallHitCache.at < 60 * 1000) return _recallHitCache.set
  const set = new Set()
  try {
    const file = path.join(os.homedir(), '.dsh', 'memory-index', 'recall-hits.jsonl')
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue
      try {
        const e = JSON.parse(line)
        if (e.hash) set.add(e.hash)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/trim.mjs", e) }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/trim.mjs", e) }
  _recallHitCache = { at: now, set }
  return set
}
function hitHashOfMessage(message) {
  const msg = message
  if (!msg) return ''
  const text =
    typeof msg === 'string'
      ? msg
      : Array.isArray(msg.content)
        ? msg.content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('')
        : String(msg.text || '')
  if (!text) return ''
  return crypto.createHash('sha1').update(text.slice(0, 80)).digest('hex').slice(0, 16)
}

// 2026-12-10 master 定：dsh-tool-cache 说「最近读过、还没变」的文件，工具结果别剪。
// 2026-12-12 master 定：窗口从 15 分钟放到 30 分钟——30 分钟内读过的都别剪。
// 2026-12-13 master 定：读得多的（≥6 次）不吃时间窗，留到会话结束；读得少的还是 30 分钟。
//   文件自己变过的（mtime 对不上）一律不保护——留着的是旧版本，下次读反正要重读。
// 清单由 dsh-tool-cache 写 state/tool-cache-keep.json；这里 30 秒缓一次，读不到就当没有。
const KEEP_TTL_MS = 30 * 60 * 1000
const KEEP_HOT_READS = 6
let _keepCache = { at: 0, paths: [] }
export function loadProtectedPaths() {
  const now = Date.now()
  if (now - _keepCache.at < 30 * 1000) return _keepCache.paths
  let paths = []
  try {
    const file = path.join(os.homedir(), '.dsh', 'im', 'state', 'tool-cache-keep.json')
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    for (const f of (Array.isArray(j?.files) ? j.files : [])) {
      const p = String(f?.path || '')
      if (!p) continue
      const hot = Number(f?.count) >= KEEP_HOT_READS
      if (!hot && now - Number(f?.at || 0) >= KEEP_TTL_MS) continue
      const mt = Number(f?.mtime || 0)
      if (mt > 0) {
        try {
          const st = fs.statSync(p)
          if (!st.isFile() || Math.abs(st.mtimeMs - mt) >= 1) continue
        } catch { continue }
      }
      paths.push(p)
    }
  } catch { /* 文件还没写出来是正常情况，不当错误 */ }
  _keepCache = { at: now, paths }
  return paths
}

// 2026-12-10 master 定：裁剪之前先接因果——因果边点到的内容别裁，别裁到失忆。
// 边库 ~/.dsh/memory-index/causal.jsonl；取最近 300 条，cause/effect/quote 各留 8 字前缀当指纹。
// 判据用「前缀滑窗」而不是整句比对：宁可多保护一条，也别把因果源裁掉。
let _causalCache = { at: 0, prefixes: new Set() }

function normalizeForMatch(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .replace(/[，。；：、！？""''（）()\[\]【】…—\-·,.;:!?'"]/g, '')
}

export function loadCausalGuard() {
  const now = Date.now()
  if (now - _causalCache.at < 60 * 1000) return _causalCache.prefixes
  const prefixes = new Set()
  try {
    const file = path.join(os.homedir(), '.dsh', 'memory-index', 'causal.jsonl')
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const lines = raw.split(/\r?\n/).filter(Boolean).slice(-300)
    for (const line of lines) {
      let e
      try { e = JSON.parse(line) } catch { continue }
      for (const key of ['cause', 'effect', 'quote']) {
        const s = normalizeForMatch(e?.[key])
        if (s.length >= 8) prefixes.add(s.slice(0, 8))
      }
    }
  } catch { /* 边库还没有是正常情况，不当错误 */ }
  _causalCache = { at: now, prefixes }
  return prefixes
}

/** 这条消息是不是因果边点到过的内容（是就别裁）。 */
export function causalProtected(text, prefixes) {
  if (!prefixes || !prefixes.size) return false
  const s = normalizeForMatch(text)
  if (s.length < 8) return false
  for (let i = 0; i + 8 <= s.length; i++) {
    if (prefixes.has(s.slice(i, i + 8))) return true
  }
  return false
}

// 2026-12-11 接线（借 dsh-auto-memory 的信任态）：master 确认过的记忆（trust=verified）不裁。
// 状态文件由 dsh-misa-soul 的 mem-state.mjs 维护，key 形如 "文件路径|文本前80字"。
// 复用 causalProtected 的 8 字滑窗，所以这里也只存 8 字前缀。读不到就当没有，不影响裁剪。
let _verifiedCache = { at: 0, prefixes: new Set() }

export function loadVerifiedGuard() {
  const now = Date.now()
  if (now - _verifiedCache.at < 60 * 1000) return _verifiedCache.prefixes
  const prefixes = new Set()
  try {
    const file = path.join(os.homedir(), '.dsh', 'im', 'state', 'mem-state.json')
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    for (const [k, v] of Object.entries(j?.items || {})) {
      if (v?.trust !== 'verified') continue
      const text = String(k).split('|').slice(1).join('|')
      const s = normalizeForMatch(text)
      if (s.length >= 8) prefixes.add(s.slice(0, 8))
    }
  } catch {
    /* 状态文件还没有是正常情况 */
  }
  _verifiedCache = { at: now, prefixes }
  return prefixes
}

/** 从消息里取纯文本（裁剪判断用）。 */
function messagePlainText(msg) {
  if (!msg) return ''
  if (typeof msg.content === 'string') return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('')
  }
  return String(msg.text || '')
}
import { countTokens } from './tokenizer.mjs'
import { makeJit } from './jit.mjs'
import { audit } from './audit.mjs'
import { recordEstimate, settleEstimate, calibration } from './accuracy.mjs'
import {
  DEFAULTS as PLAN_DEFAULTS,
  planTrim,
  planToolPrune,
  pruneToolMessage,
  buildPlaceholder,
  buildToolDigest,
  dropFileName,
  classify,
  messageChars,
} from './plan.mjs'
import { appendDropped } from './archive.mjs'
import { recordFingerprint } from './fingerprint.mjs'
import { sessionCwd } from './workspace.mjs'
import {
  makePlaceholderMessage,
  readSurface,
  collectRecentUserTexts,
  expandRun,
  currentTurnStep,
} from './surface.mjs'
import { pathToFileURL } from 'node:url'
import { extractCausalPairs } from './causal-tags.mjs'
import { inPlaceIntake } from './intake-inplace.mjs'

export { makePlaceholderMessage }

/**
 * 找 causal-client.mjs（联想插件的边库客户端）。跟 fold-rounds.mjs / idle.mjs 里那份同源：
 * 源码副本与运行副本层数不同，按候选路径依次找，找不到返回 null（调用处记日志，别静默吞）。
 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/trim.mjs", e) }
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/trim.mjs", e) }
  }
  return null
}

export const TRIM_DEFAULTS = {
  ...PLAN_DEFAULTS,
  // 2026-12-05 master 定：轮次边界提交（保缓存）/ 双口径门禁 / jit 预热
  turnBoundaryOnly: false,
  minSavePct: 0,
  enableJit: false,
  jitTriggerPct: 85,
  jitMaxAgeMin: 30,
  jitMaxTokens: 2000,
  jitMaterialChars: 12000,
  jitDraftChars: 4000,
  // 窗口量不到时的兜底（0=关）；profile 配 200000
  windowFallback: 0,
}

/** 裁剪配置归一化（只认自己那几个键，别的键原样保留给主装配用）。 */
export function normalizeTrim(config = {}) {
  const cfg = { ...TRIM_DEFAULTS }
  for (const key of Object.keys(TRIM_DEFAULTS)) {
    if (config[key] !== undefined) cfg[key] = config[key]
  }
  if (!cfg.archiveDir) cfg.archiveDir = path.join(os.homedir(), '.dsh', 'slim-context')
  const mode = String(cfg.mode || 'emergency').toLowerCase()
  cfg.mode = ['off', 'emergency', 'turns'].includes(mode) ? mode : 'emergency'
  cfg.recentTurns = Math.max(1, Number(cfg.recentTurns) || 6)
  cfg.maxMessages = Math.max(0, Number(cfg.maxMessages) || 0)
  cfg.maxChars = Math.max(0, Number(cfg.maxChars) || 0)
  cfg.pressureStartPct = Math.min(100, Math.max(1, Number(cfg.pressureStartPct) || 70))
  // 目标默认 45：一次从 70% 压到 45% 左右；压到 45 以下就停，等涨回 70 再压
  cfg.pressureTargetPct = Math.min(cfg.pressureStartPct, Math.max(1, Number(cfg.pressureTargetPct) || 45))
  cfg.digestChars = Math.max(0, Number(cfg.digestChars) || 200)
  return cfg
}

/**
 * 挂上裁剪：注册 `agent/pre-step`。
 * @param {object} ctx DSH 插件上下文（selftest 可传假的）
 * @param {object} config 已解析的整份配置
 * @returns {{stats:object, trim:Function, cfg:object}}
 */
export function installTrim(ctx = {}, config = {}, deps = {}) {
  const cfg = normalizeTrim(config)
  const meter = deps.meter || null
  const handoff = deps.handoff || null
  // 闲置/事件归档：跟 trim 共用这一个 agent/pre-step，不重复注册
  const idle = deps.idle || null
  // 安全追加：预步骤时把占位条排队，等 step/start 再写（否则日志回放不过，2026-11-28 事故）
  const appender = deps.appender || null
  // jit 预热（2026-12-05 master 定）：占用快到线时先用免费模型把检查点草稿写好，到线直接用
  const jit = makeJit({ dir: cfg.archiveDir, cfg, log: (m) => logLine(`[jit] ${m}`) })
  const stats = {
    trims: 0, dropped: 0, queued: 0, archived: 0, errors: 0, prunes: 0, pruned: 0, skipped: 0, retries: 0,
    handoffs: 0, skippedHysteresis: 0, lastPct: null, lastAfterPct: null,
  }
  // 迟滞状态（按会话，只在本进程内存里）：压过一次后先「卸下扳机」，
  // 等到真实占用落回起裁线以下（也就是看到压缩生效了）再重新武装；
  // 这样压完 19% 不会每轮都压，涨回 70% 才会再压一次。
  const trimStates = new Map()
  function stateFor(sid) {
    const key = String(sid || '')
    let s = trimStates.get(key)
    if (!s) {
      s = { armed: true, trims: 0, lastTrimAt: 0, lastPct: null, lastAfterPct: null }
      trimStates.set(key, s)
    }
    return s
  }

  /** 把当前 surface 摊成「消息 + seq」的读法在 lib/surface.mjs（闲置归档共用同一份） */

  function logLine(text) {
    try {
      fs.mkdirSync(cfg.archiveDir, { recursive: true })
      fs.appendFileSync(path.join(cfg.archiveDir, 'slim-context.log'), `${new Date().toISOString()} ${text}\n`, 'utf8')
    } catch { /* 日志写不了不影响裁剪 */ }
  }

  /** 压完之后写交接：只在这一轮真的落了 surface 替换才调。 */
  function writeHandoff({ session, sessionId, prunedCount, savedChars, entries, at }) {
    if (!handoff || typeof handoff.write !== 'function') return null
    try {
      const r = handoff.write({
        afterTrim: true,
        sessionId: String(sessionId || ''),
        // 会话自己的工作区（DSH 存在 session.header.cwd）：交接写到这个工作区，不写死 im
        sessionCwd: sessionCwd(session),
        prunedCount: Number(prunedCount) || 0,
        savedChars: Number(savedChars) || 0,
        recentUserTexts: collectRecentUserTexts(entries, 5),
        at,
      })
      if (r?.written) stats.handoffs += 1
      else if (r && r.ok === false) logLine(`交接没写成：${r.reason || '原因不明'}`)
      return r
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 写交接失败：${error?.message ?? error}`)
      return null
    }
  }

  /**
   * 兜底路径：只有真实占用 ≥ pressureStartPct（默认 70%）才动手，
   * 一次压到 pressureTargetPct（默认 45%）左右；只压缩最老的工具输出，一条消息都不删。
   *
   * 迟滞（2026-11-28 21:11 master 定）：压过一次后先把扳机卸下，等占用落回起裁线以下再重新武装；
   * 所以压完 45% 以下后续轮次不会再压，涨回 70% 才会压下一次。
   */
  function emergencyTrim(agent, step, entries) {
    // 2026-12-06 诊断入口（master 定）：先记一行「进来了」，再看是不是在 meter 那一步就退了。
    try {
      const nowMs0 = Date.now()
      if (!stats.lastEntryAt || nowMs0 - Number(stats.lastEntryAt) > 60_000) {
        stats.lastEntryAt = nowMs0
        logLine(`入口 ${String(agent?.session?.id ?? '').slice(-8)} meter=${meter ? '有' : '无'} entries=${Array.isArray(entries) ? entries.length : 0}`)
      }
    } catch { /* 诊断失败不影响 */ }
    const out = {
      trimmed: false, pruned: 0, savedChars: 0, pct: null,
      startPct: cfg.pressureStartPct, targetPct: cfg.pressureTargetPct,
      estimatedAfterPct: null, hitTarget: false, reason: '',
    }
    if (!meter) { out.reason = '没有测量器'; return out }
    const session = agent.session
    let m
    try {
      m = meter.measure(session)
    } catch {
      out.reason = '测量失败'
      return out
    }
    const pct = Number(m?.pct)
    const pctBody = Number.isFinite(Number(m?.pctBody)) ? Number(m.pctBody) : pct
    let window = Number(m?.windowBody ?? m?.window) || 0
    // 2026-12-05 master 定：窗口量不到时用 windowFallback 兜底（默认 0=关），别静默不裁
    if (!window && Number(cfg.windowFallback) > 0) window = Number(cfg.windowFallback)
    let tokens = Number(m?.tokensBody ?? m?.tokens) || 0
    if (!tokens && window > 0 && Number.isFinite(pctBody)) tokens = Math.round((window * pctBody) / 100)
    if (!Number.isFinite(pctBody)) {
      stats.skipped += 1
      out.reason = '读不到真实占用'
      return out
    }
    out.pct = pct
    out.pctBody = pctBody
    stats.lastPct = pctBody
    stats.lastTotalPct = Number.isFinite(pct) ? pct : stats.lastTotalPct
    // 2026-12-06 诊断（master 定：先看清为什么没在 70% 压）：每个会话最多每 60 秒记一行
    // 「正文% / 总% / armed / 距上次压缩分钟」。只写日志，不改行为。
    try {
      const nowMs = Date.now()
      if (!stats.lastTickAt || nowMs - Number(stats.lastTickAt) > 60_000) {
        stats.lastTickAt = nowMs
        const stx = stateFor(session.id)
        const mins = stx?.lastTrimAt ? Math.round((nowMs - stx.lastTrimAt) / 60000) : -1
        logLine(`巡检 ${String(session.id ?? '').slice(-8)} 正文 ${pctBody}% / 总 ${pct}% armed=${stx?.armed} 距上次压缩 ${mins} 分`)
      }
    } catch { /* 诊断写不进去不影响 */ }

    // jit 预热（2026-12-05 master 定）：快过线（默认 85%）且还没草稿，就用免费模型先把
    // 四节检查点写好存盘；不阻塞这一轮，失败静默退回规则卡片。
    try {
      jit.maybePrewarm({
        sessionId: session.id,
        pctBody,
        messages: entries.map((e) => e.message),
        // 水位：草稿覆盖到这条 seq；折叠时先核对，草稿没覆盖到被折叠的范围内就不用
        watermark: Number(entries[entries.length - 1]?.seq) || 0,
      })
    } catch { /* 预热失败不影响压缩 */ }

    // 精度账本（2026-12-04 master 定）：先把上一刀的真实值结掉，再拿最近几条算校准倍数。
    // 只认「压缩之后」的真实读数（至少隔 4 秒），免得拿裁前的数当裁后。
    let calib = { factor: 1, samples: 0, meanErr: null, lastErr: null }
    try {
      settleEstimate(cfg.archiveDir, {
        session: session.id,
        actualPct: pctBody,
        actualTokens: tokens,
        source: m.source,
      })
      calib = calibration(cfg.archiveDir, session.id)
    } catch { /* 账本坏了不影响裁剪 */ }
    out.calibFactor = calib.factor
    out.calibSamples = calib.samples
    out.calibLastErr = calib.lastErr

    // 指纹卡（2026-12-03）：把「最近在聊什么、已经答过什么」记下来，
    // 由 systemPrompt 的 slim-fingerprint 段每轮补回最前面；写失败不影响裁剪。
    try {
      const userTexts = collectRecentUserTexts(entries, 5)
      const assistantTexts = []
      for (let i = entries.length - 1; i >= 0 && assistantTexts.length < 3; i -= 1) {
        const msg = entries[i]?.message
        if (classify(msg) !== 'assistant') continue
        const blocks = Array.isArray(msg?.content) ? msg.content : []
        let text = ''
        for (const b of blocks) if (b && typeof b.text === 'string') text += b.text
        text = String(text).replace(/\s+/g, ' ').trim()
        if (text) assistantTexts.push(text)
      }
      if (userTexts.length || assistantTexts.length) {
        recordFingerprint(cfg.workspace, session.id, { userTexts, assistantTexts }, { lineChars: cfg.fingerprintLineChars })
      }
    } catch { /* 指纹卡写不进去不影响裁剪 */ }

    // Fresh（2026-12-02 学 CCI）：最新一条工具结果如果超大，不等起裁线也先压一刀。
    // 只看最新一条工具消息；阈值给大（默认 6 万字符），只处理极端大的结果。
    const freshMax = Number(cfg.freshMaxChars) > 0 ? Number(cfg.freshMaxChars) : 0
    let freshIdx = -1
    if (freshMax > 0) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const msg = entries[i]?.message
        if (classify(msg) !== 'tool') continue
        if (messageChars(msg) > freshMax) freshIdx = i
        break
      }
    }

    const st = stateFor(session.id)
    if (!Number.isFinite(Number(st.retryLeft))) st.retryLeft = Number(cfg.retryLimit) || 3
    if (!st.armed) {
      if (pctBody < cfg.pressureStartPct) {
        st.armed = true
        st.retryLeft = Number(cfg.retryLimit) || 3
        st.retries = 0
        st.gaveUpAt = null
        st.rearmedAt = Date.now()
        logLine(`会话 ${String(session.id ?? '').slice(-8)} 正文 ${pctBody}% / 总 ${pct}% 已落回起裁线 ${cfg.pressureStartPct}% 以下，重新武装`)
      } else if (Number(st.retryLeft) > 0) {
        // 2026-12-04 master 定：压完没落回起裁线，最多再重试 retryLimit 次；
        // 每压一次都要动历史前缀、缓存全废，所以不能每轮都压。
        st.retryLeft = Number(st.retryLeft) - 1
        st.armed = true
        st.retries = (Number(st.retries) || 0) + 1
        stats.retries += 1
        logLine(`会话 ${String(session.id ?? '').slice(-8)} 正文 ${pctBody}% 没落回起裁线 ${cfg.pressureStartPct}%，重试第 ${st.retries} 次（还剩 ${st.retryLeft} 次）`)
      } else {
        const giveUpAt = Number(st.gaveUpAt)
        const resetDelta = Math.max(1, Number(cfg.retryResetDelta) || 10)
        if (Number.isFinite(giveUpAt) && pctBody >= giveUpAt + resetDelta) {
          // 试完了就停手，但别真一路涨到超窗：再涨 resetDelta 个点，重新给一轮机会。
          st.retryLeft = Number(cfg.retryLimit) || 3
          st.gaveUpAt = pctBody
          st.retries = 0
          st.armed = true
          stats.retries += 1
          logLine(`会话 ${String(session.id ?? '').slice(-8)} 正文 ${pctBody}%（比放弃时又涨了 ${Math.round(pctBody - giveUpAt)} 点），再给 ${st.retryLeft} 次`)
        } else {
          const stopReason = `压过且重试 ${cfg.retryLimit} 次仍没落回 ${cfg.pressureStartPct}% 以下，停手（再涨 ${resetDelta} 点才再试）`
          out.reason = stopReason
          if (!Number.isFinite(giveUpAt)) {
            st.gaveUpAt = pctBody
            const giveUpLine = `会话 ${String(session.id ?? '').slice(-8)} 重试 ${cfg.retryLimit} 次还压不动（正文 ${pctBody}%），先停手，等再涨 ${resetDelta} 点再试`
            ctx.logger?.info?.(`[slim-context] ${giveUpLine}`)
            logLine(giveUpLine)
            audit(cfg, { sessionId: session.id, stage: 'trim', action: 'give-up', reason: stopReason, before: pctBody })
          }
          stats.skippedHysteresis += 1
          return out
        }
      }
    }

    if ((pctBody < cfg.pressureStartPct && freshIdx < 0) || !window || !tokens) {
      stats.skipped += 1
      out.reason = pctBody < cfg.pressureStartPct
        ? (freshIdx < 0 ? '还没到起裁线' : '缺窗口或 token 数')
        : '缺窗口或 token 数'
      if (freshIdx >= 0) out.reason = '缺窗口或 token 数'
      return out
    }

    const messages = entries.map(e => e.message)
    // 「多少字 ≈ 一个 token」的估算（2026-12-02 学 CCI）：
    //   1) 有真实 tokens 时，用工具类内容自己的字数/全量 token 推一个比例，最准；
    //   2) 没 tokens 或算不出来，退回按内容构成分档的系数（中文 1.5、英文 4、代码打折）。
    let surfaceChars = 0
    let toolText = ''
    for (const msg of messages) {
      if (classify(msg) !== 'tool') continue
      surfaceChars += messageChars(msg)
    }
    let charsPerToken = 2
    if (surfaceChars > 0 && tokens > 0) {
      charsPerToken = Math.min(6, Math.max(0.5, surfaceChars / tokens))
    } else {
      for (const msg of messages) {
        if (classify(msg) !== 'tool') continue
        const blocks = Array.isArray(msg?.content) ? msg.content : []
        for (const b of blocks) if (b && typeof b.text === 'string') toolText += b.text
      }
      // 拿不到真实 tokens 时：优先用官方 tokenizer 精确算，没词表才退回分档系数（2026-12-02）
      if (toolText) {
        try {
          const exact = countTokens(toolText)
          charsPerToken = exact > 0 ? toolText.length / exact : charsPerTokenForTool(toolText)
        } catch {
          charsPerToken = charsPerTokenForTool(toolText)
        }
      } else {
        charsPerToken = charsPerTokenFor('')
      }
    }

    // 一次压到目标：70% → 45% 要腾出 25 个百分点的 token
    const needTokens = Math.max(0, (pct - cfg.pressureTargetPct) / 100 * window)
    const needChars = Math.round(needTokens * charsPerToken)
    const plan = planToolPrune(messages, { ...cfg, needChars, protectedPaths: loadProtectedPaths() })
    // Fresh：最新那条超大的工具结果，不管阈值选没选中，也一起压掉
    if (freshIdx >= 0 && Array.isArray(plan.prune) && !plan.prune.includes(freshIdx)) {
      plan.prune.push(freshIdx)
    }
    // 2026-12-05：被搜到过的（recall-hits 里有）不裁；fresh 保留（最新工具结果不算历史）
    if (Array.isArray(plan.prune) && plan.prune.length) {
      const hitSet = loadRecallHits()
      if (hitSet.size) {
        plan.prune = plan.prune.filter((i) => {
          if (i === freshIdx) return true
          const h = hitHashOfMessage(entries[i]?.message)
          return !h || !hitSet.has(h)
        })
      }
    }
    // 2026-12-10 master 定：裁剪前先接因果——因果边点到过的内容不裁（fresh 除外）。
    if (Array.isArray(plan.prune) && plan.prune.length) {
      const causalPrefixes = loadCausalGuard()
      if (causalPrefixes.size) {
        const before = plan.prune.length
        plan.prune = plan.prune.filter((i) => {
          if (i === freshIdx) return true
          return !causalProtected(messagePlainText(entries[i]?.message), causalPrefixes)
        })
        const kept = before - plan.prune.length
        if (kept > 0) out.causalProtected = kept
      }
    }
    // 2026-12-11 接线（借 dsh-auto-memory 的信任态）：master 确认过（verified）的记忆不裁。
    // 数据由 misa-soul 的 mem-state.mjs 写，这里只读；读不到就当没有，不影响裁剪。
    if (Array.isArray(plan.prune) && plan.prune.length) {
      const verifiedPrefixes = loadVerifiedGuard()
      if (verifiedPrefixes.size) {
        const before = plan.prune.length
        plan.prune = plan.prune.filter((i) => {
          if (i === freshIdx) return true
          return !causalProtected(messagePlainText(entries[i]?.message), verifiedPrefixes)
        })
        const kept = before - plan.prune.length
        if (kept > 0) out.trustProtected = kept
      }
    }
    if (plan.prune.length === 0) {
      out.reason = '没有可压的老工具输出'
      audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: out.reason, before: Math.round(pct) })
      return out
    }

    // 压前算账（2026-12-04 master 定）：压一刀会把「第一个被压位置」往后的历史前缀作废，
    // 下一次请求那一段要按全价重算。用真实 tokens 按字数占比折算：省下的够不够赔重算的钱，
    // 不够就先不压（否则省 1 个点、赔几十万 token）。占用过了硬顶（默认 85%）就无视成本，照压。
    if (cfg.costGate !== false) {
      const forcePct = Math.max(0, Number(cfg.costGateForcePct) || 85)
      const payback = Math.max(1, Number(cfg.costGatePaybackRounds) || 3)
      // 2026-12-05 master 定：拿 cost-meter 的真实缓存命中率校准——
      // 命中率高（缓存值钱）就多等一轮再压，命中率低（缓存不值钱）就放宽。
      let hitAdj = 1
      let hitRateForLog = null
      try {
        const lg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'storages', 'cost-meter', 'ledger.json'), 'utf8'))
        const d = lg && lg.days ? lg.days[new Date().toISOString().slice(0, 10)] : null
        const denom = (Number(d?.input) || 0) + (Number(d?.cacheRead) || 0)
        if (denom > 0) {
          hitRateForLog = Number(d.cacheRead) / denom
          hitAdj = hitRateForLog >= 0.9 ? 1.2 : hitRateForLog < 0.7 ? 0.8 : 1
        }
      } catch {
        // 读不到账本就按 1 倍
      }
      let totalChars = 0
      for (const e of entries) totalChars += messageChars(e.message)
      const firstIdx = Math.min(...plan.prune)
      let charsAfter = 0
      for (let i = firstIdx; i < entries.length; i += 1) charsAfter += messageChars(entries[i].message)
      let savedCharsPlan = 0
      for (const i of plan.prune) {
        const r = pruneToolMessage(entries[i].message, cfg.digestChars, { classify: cfg.classifyPrune !== false })
        if (r) savedCharsPlan += Math.max(0, r.charsBefore - r.charsAfter)
      }
      const scale = totalChars > 0 ? tokens / totalChars : 0
      const savedTokens = Math.round(savedCharsPlan * scale)
      const recalcTokens = Math.round(charsAfter * scale)
      // 2026-12-05 master 定：撞顶兜底——总占用到硬顶就压，不看省多少。
      // 撞 1M 上限的代价（整段全价重算 + 可能彻底卡死）比缓存损失大得多。
      const hardCeil = Math.max(0, Number(cfg.costGateHardCeilPct) || 90)
      // 2026-12-05 master 定：按钱算——省下的（全价×轮数）要盖过赔掉的（被压段原本命中、现在按全价重算的那部分）
      const cacheRatio = Math.max(0, Math.min(1, Number(cfg.cachePriceRatio ?? 0.25)))
      const loseRatio = 1 - cacheRatio
      if (pctBody < forcePct && Number(pct) < hardCeil && savedCharsPlan * payback < charsAfter * loseRatio) {
        out.reason = `缓存不划算：省 ${savedTokens} tok × ${payback} 轮 < 赔 ${recalcTokens} tok × ${(loseRatio * 100).toFixed(0)}%（硬顶 ${forcePct}%，命中率${hitRateForLog === null ? '未知' : Math.round(hitRateForLog * 100) + '%'}）`
        out.costGate = true
        stats.skipped += 1
        audit(cfg, { sessionId: session.id, stage: 'trim', action: 'cost-gate', reason: out.reason, before: Math.round(pct) })
        return out
      }
      out.costGateSavedTokens = savedTokens
      out.costGateRecalcTokens = recalcTokens
      // 2026-12-06 修：到了硬顶线就别再拿「省得太少」挡——到线了必须动，否则会一直空转、
      // 上下文只涨不压。这条门禁只拦「fresh 大工具在 70% 以下提前压」那种情况。
      if (Number(cfg.minSavePct) > 0 && Number(pctBody) < (Number(cfg.costGateForcePct) || 70)) {
        const savedPct = tokens > 0 ? (savedTokens / tokens) * 100 : 0
        if (savedPct < Number(cfg.minSavePct)) {
          out.reason = `省得太少（${savedPct.toFixed(1)}% < ${cfg.minSavePct}%），先不动`
          stats.skipped += 1
          audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: out.reason, before: Math.round(pct) })
          return out
        }
      }
    }

    // 被迫压（过了硬顶）时：别一刀回到目标，也别从最老的位置压——
    // 前缀缓存是从第一个被压位置往后全作废的，压得越靠后、腾得越少，下一发能命中的越多。
    // 「腾多少」用精度账本校准过：按真省/估省的中位倍数折算，避免估偏了多压。
    const forcePct = Math.max(0, Number(cfg.costGateForcePct) || 85)
    if (pctBody >= forcePct && cfg.forcePreferLatest !== false) {
      try {
        const all = planToolPrune(messages, { ...cfg, needChars: 0, protectedPaths: loadProtectedPaths() })
        const rawCandidates = Array.isArray(all.prune) ? [...all.prune].sort((a, b) => b - a) : []
        // 2026-12-05：被搜到过的（recall-hits 里有）不裁，先跳过去找没被搜过的
        const hitSet = loadRecallHits()
        // 2026-12-10：因果边点到过的也不裁
        const causalPrefixes = loadCausalGuard()
        const candidates = rawCandidates.filter((i) => {
          if (hitSet.size) {
            const h = hitHashOfMessage(entries[i]?.message)
            if (h && hitSet.has(h)) return false
          }
          if (causalPrefixes.size && causalProtected(messagePlainText(entries[i]?.message), causalPrefixes)) return false
          return true
        })
        const rawTarget = Number(cfg.forceTrimTargetPct) || 45
        // 12-05 修：原来 Math.max(pressureStartPct + 1, …) 在 forcePct=70 时会算出 71 > 当前占用，
        // needPct 塌成 0.5——等于只压 1 个点，到线压了还是超窗。以正常目标为下限，且保证比当前低至少 3 个点。
        let target = Math.max(cfg.pressureTargetPct, Math.min(forcePct - 1, rawTarget))
        if (target > pctBody - 3) target = Math.max(cfg.pressureTargetPct, pctBody - 3)
        const needPct = Math.max(3, pctBody - target)
        const factor = Number(calib.factor) > 0 ? Number(calib.factor) : 1
        const needCharsForce = Math.round((needPct / 100 * window / factor) * charsPerToken)
        const picked = []
        let got = 0
        for (const i of candidates) {
          const r = pruneToolMessage(entries[i].message, cfg.digestChars, { classify: cfg.classifyPrune !== false })
          if (!r) continue
          picked.push(i)
          got += Math.max(0, r.charsBefore - r.charsAfter)
          if (needCharsForce > 0 && got >= needCharsForce) break
        }
        if (picked.length > 0) {
          if (freshIdx >= 0 && !picked.includes(freshIdx)) picked.push(freshIdx)
          plan.prune = picked.sort((a, b) => a - b)
          out.forcedLatest = true
        }
      } catch { /* 选不出来就按原来的顺序 */ }
    }

    let archived = 0
    let replaced = 0
    let savedChars = 0
    const originals = []
    for (const idx of plan.prune) {
      const entry = entries[idx]
      const pruned = pruneToolMessage(entry.message, cfg.digestChars, { classify: cfg.classifyPrune !== false })
      if (!pruned) continue
      originals.push({ seq: entry.seq, reason: 'emergency-prune', message: entry.message })
      // 先把原文归档，再落 surface 替换：宁可先存一份，也别让原文丢
      if (cfg.archive) {
        try {
          appendDropped({ dir: cfg.archiveDir, sessionId: session.id, entries: [{ seq: entry.seq, reason: 'emergency-prune', message: entry.message }] })
          archived += 1
        } catch { /* 归档失败不影响压缩 */ }
      }
      if (cfg.dryRun) continue
      try {
        const nextMessage = { ...entry.message, content: pruned.content }
        session.append('tool/result', { ...entry.event.data, message: nextMessage }, {
          surfaceOp: { op: 'replace', startSeq: entry.seq, endSeq: entry.seq },
          sourceEventSeqs: [entry.seq],
        })
        replaced += 1
        savedChars += pruned.charsBefore - pruned.charsAfter
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 兜底压缩失败 [${entry.seq}]：${error?.message ?? error}`)
        break
      }
    }

    if (originals.length === 0) {
      out.reason = '没有可压的老工具输出'
      audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: out.reason, before: Math.round(pct) })
      return out
    }

    // 因果标签：兜底压缩路径也抽（2026-12-03 补——之前只有归档路径抽「因→果」，归档 0 条时就一直没打上）
    if (cfg.causalTags !== false) {
      void (async () => {
        try {
          const clientUrl = causalClientUrl()
          if (!clientUrl) throw new Error('找不到 causal-client.mjs（候选路径都不存在）')
          const { recordEdge } = await import(clientUrl)
          const pairs = extractCausalPairs(originals, { maxPairs: 8 })
          for (const p of pairs) {
            await recordEdge({
              cause: p.cause,
              effect: p.effect,
              tags: [...p.tags, 'slim.trim'],
              source: `slim-context:${session.id || ''}#trim#seq${p.seq}`,
            })
          }
          if (pairs.length > 0) logLine(`因果标签：抽出 ${pairs.length} 条边（兜底压缩 ${originals.length} 条）`)
        } catch (error) {
          logLine(`因果标签抽取失败（不影响压缩）：${error?.message || error}`)
        }
      })()
    }

    audit(cfg, {
      sessionId: session.id,
      stage: 'trim',
      action: 'prune',
      reason: `占用 ${Math.round(pct)}% 到线`,
      before: surfaceChars,
      after: Math.round(surfaceChars - savedChars),
      count: replaced,
    })

    // 估算压完还剩多少（用同一份 surface 的字/token 比例；真实值下一轮由 meter 给）
    // 2026-12-04：估省百分点先按原始比例算一份，再乘上账本校准倍数（拿历史「真省/估省」的中位值）。
    const savedPctRaw = window > 0 && charsPerToken > 0
      ? (savedChars / charsPerToken) / window * 100
      : 0
    const estAfterRaw = Math.max(0, Math.round((pctBody - savedPctRaw) * 10) / 10)
    const factor = Number(calib.factor) > 0 ? Number(calib.factor) : 1
    const afterPct = window > 0 && charsPerToken > 0
      ? Math.max(0, Math.round((pctBody - savedPctRaw * factor) * 10) / 10)
      : pctBody
    out.trimmed = !cfg.dryRun && replaced > 0
    out.pruned = replaced
    out.savedChars = savedChars
    out.savedPctRaw = Math.round(savedPctRaw * 10) / 10
    out.estimatedAfterPct = afterPct
    out.hitTarget = afterPct <= cfg.pressureTargetPct
    stats.lastAfterPct = afterPct

    stats.trims += 1
    stats.prunes += 1
    stats.pruned += replaced
    stats.archived += archived

    if (out.trimmed) {
      // 压过一轮：先卸下扳机，等占用落回起裁线以下再重新武装
      st.armed = false
      st.trims += 1
      st.lastTrimAt = Date.now()
      st.lastPct = pctBody
      st.lastAfterPct = afterPct
    }

    const line = `[slim-context] 兜底压缩 ${replaced} 条工具输出，腾出约 ${savedChars} 字`
      + `（正文 ${pctBody}% → 估算 ${afterPct}%，总 ${pct}%，窗口 ${window}，目标 ${cfg.pressureTargetPct}%）`
      + (out.hitTarget ? '' : '（可压的老工具输出不够，压到没得压为止）')
      + (calib.samples > 0 ? `（校准 ×${factor}，${calib.samples} 样本${calib.lastErr != null ? `，上次差 ${calib.lastErr > 0 ? '+' : ''}${calib.lastErr} 点` : ''}）` : '（还没有真实值样本，先按原始估算）')
      + (cfg.dryRun ? '（dryRun，没真改）' : '')
    // 2026-12-06 master 定（不许重启就清零）：每次压缩都记进落盘账本，按会话分开、也能加总。
    try { bumpStats({ sid: String(session.id || ''), chars: savedChars, dropped: replaced }) } catch { /* 记账失败不影响压缩 */ }
    if (cfg.notify) {
      ctx.logger?.info?.(line)
      logLine(`${line} · 会话 ${String(session.id ?? '').slice(-8)} · 第 ${step} 步 · 模式 兜底${cfg.pressureStartPct}%`)
    }

    // 每次压缩真的落了 surface 替换 → 写一次交接（没压缩绝不写）
    if (out.trimmed) {
      // 精度账本：把这一刀的估算记下，下一步 pre-step 用真实占用结账。
      try {
        recordEstimate(cfg.archiveDir, {
          at: Date.now(),
          session: session.id,
          beforePct: pctBody,
          estAfterPct: afterPct,
          estAfterRaw,
          savedPctRaw,
          savedChars,
          window,
          pruned: replaced,
          factor,
        })
      } catch { /* 账本写不进去不影响裁剪 */ }
      writeHandoff({
        session,
        sessionId: String(session.id ?? ''),
        prunedCount: replaced,
        savedChars,
        entries,
        at: Date.now(),
      })
    }
    return out
  }

  /**
   * 收起旧的系统提示副本（2026-12-04 master 定）。
   * DSH 的 systemPromptUpdate=in-history：系统提示一变就往历史里追加一条 system/message，
   * 一轮一份 ~2.5 万字（≈1.2 万 token），旧的不会自己掉，长会话必爆。
   * 这里每轮只留最新 N 条，其余原位换成一行指针（原文是每轮重新拼出来的，不用归档）。
   */
  function pruneSystemCopies(agent, step, entries, pct) {
    const out = { pruned: 0, queued: 0, savedChars: 0 }
    if (cfg.systemCopyPrune === false) return out
    // 2026-12-05 master 定：快满了才收——占用没到线就别动，让副本先攒着
    const triggerPct = Number(cfg.systemCopyTriggerPct) || 70
    if (!(Number(pct) >= triggerPct)) return out
    const keep = Math.max(1, Number(cfg.systemCopyKeep) || 1)
    const sys = []
    for (const e of entries) {
      if (!e || !e.message || e.message.role !== 'system') continue
      // 已经收起过的指针不再重复收（id 前缀 slim-syscopy-）
      if (typeof e.message.id === 'string' && e.message.id.startsWith('slim-syscopy-')) continue
      sys.push(e)
    }
    if (sys.length <= keep) return out
    const maxPerRun = Math.max(1, Number(cfg.systemCopyPruneMax) || 12)
    const drop = sys.slice(0, sys.length - keep).slice(0, maxPerRun)
    if (drop.length === 0) return out
    // 2026-12-05 master 定：攒批——但快爆了就不攒（占用 ≥ systemCopyUrgentPct 直接收，有多少收多少）
    const minBatch = Math.max(1, Number(cfg.systemCopyMinBatch) || 3)
    const minChars = Math.max(0, Number(cfg.systemCopyMinChars) || 30000)
    const urgentPct = Number(cfg.systemCopyUrgentPct) || 85
    const nearFull = Number(pct) >= urgentPct
    const estChars = drop.reduce((a, e) => a + Math.max(0, messageChars(e.message) - 300), 0)
    if (!nearFull && drop.length < minBatch && estChars < minChars) return out
    const session = agent && agent.session
    if (!session) return out
    // 预步骤里没有打开的步：交给 appender 排队，等 step/start 用真实 turn/step 补写。
    if (!appender || typeof appender.append !== 'function') return out
    const at = currentTurnStep(entries, step)
    const nodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : []
    // 2026-12-04 修：系统提示节点只能被 system/message 覆盖（DSH surface 校验：
    // node 0 holds the system prompt and may be rewritten only by a system/message over exactly that node）。
    // 以前拿 developer/message 去 replace，每轮都排队→补写失败→堵住整个队列，一次都没落盘。
    // 2026-12-04 修（会话加载报 corrupt 的根因）：system/message 的 source.kind 必须是
    // system-prompt，写 slim-context 会让 DSH 读会话时校验失败（seq xxx message must have
    // system-prompt source）。占位仍靠 id 前缀 slim-syscopy- 认。
    const basePointer = {
      ...makePlaceholderMessage('[slim-context] 旧系统提示副本已收起；以最新一条系统提示为准。'),
      role: 'system',
      source: { kind: 'system-prompt' },
    }
    for (const e of drop) {
      const seq = Number(e.seq)
      if (!Number.isFinite(seq)) continue
      // 每条的 id 要唯一：内容相同，但多处替换不能共用同一个 message id（surface 里不许重 id）。
      const pointer = { ...basePointer, id: `slim-syscopy-${seq}` }
      const i0 = nodes.indexOf(seq)
      // 只替换这个系统节点本身（exactly that node），别连带上别的节点。
      const sourceSeqs = i0 >= 0 ? [nodes[i0]] : [seq]
      try {
        const written = appender.append(
          session,
          'system/message',
          { turn: at.turn, step: at.step, message: pointer },
          { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: sourceSeqs },
        )
        if (written) out.pruned += 1
        else out.queued += 1
        out.savedChars += Math.max(0, messageChars(e.message) - messageChars(pointer))
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 收系统提示副本失败 [${seq}]：${error?.message ?? error}`)
        break
      }
    }
    if (out.pruned + out.queued > 0) {
      // 2026-12-04 修：只把真落盘的算「收起」，排队的单列，别再拿排队数当成功报。
      const line = `[slim-context] 收起旧系统提示副本：已落盘 ${out.pruned} 条、排队 ${out.queued} 条（留最新 ${keep} 条，估计省约 ${out.savedChars} 字）`
      if (cfg.notify) {
        ctx.logger?.info?.(line)
        logLine(`${line} · 会话 ${String(session.id ?? '').slice(-8)} · 第 ${step} 步`)
      }
      stats.systemCopiesPruned = (stats.systemCopiesPruned || 0) + out.pruned
      audit(cfg, {
        sessionId: session.id,
        stage: 'trim',
        action: 'system-prune',
        reason: `留最新 ${keep} 条系统提示`,
        count: out.pruned,
        before: out.savedChars,
        after: 0,
        extra: { queued: out.queued },
      })
    }
    return out
  }

  function trim(agent, step) {
    const session = agent && agent.session
    if (!session || typeof session.append !== 'function') return
    if (typeof session.deriveEventMessage !== 'function') return

    const entries = readSurface(session)
    if (entries.length === 0) return

    // 入口压缩（2026-12-04 重做）：不挂事件钩子，每轮开头把「最近的大工具输出」压一次。
    // 压过的段落带取回提示、文本变短，下一轮低于阈值就不再重复压。
    if (cfg.enableIntake !== false) {
      try {
        const intake = inPlaceIntake(session, entries, cfg, ctx)
        if (intake && intake.done > 0) {
          stats.intake = (stats.intake || 0) + intake.done
          stats.intakeChars = (stats.intakeChars || 0) + intake.savedChars
          ctx.logger?.info?.(`[slim-context] 入口压缩 ${intake.done} 条，省约 ${intake.savedChars} 字`)
        }
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 入口压缩没跑成：${error?.message ?? error}`)
      }
    }

    // 系统提示副本（2026-12-05 master 改）：以前跟占用无关、每轮先收一次，前缀每轮断；
    // 现在攒批 + 快满了才收（占用 ≥ systemCopyTriggerPct 才动手）。
    try {
      pruneSystemCopies(agent, step, entries, pct)
    } catch (error) {
      stats.errors += 1
      ctx.logger?.warn?.(`[slim-context] 收系统提示副本出错：${error?.message ?? error}`)
    }

    // 默认「无上限」：mode=off 一刀不裁；mode=emergency 只在接近窗口上限时压缩工具输出。
    if (cfg.mode === 'off') return { trimmed: false, reason: 'mode=off' }
    if (cfg.mode === 'emergency') {
      try {
        return emergencyTrim(agent, step, entries)
      } catch (error) {
        stats.errors += 1
        ctx.logger?.warn?.(`[slim-context] ${error?.message ?? error}`)
        return { trimmed: false, reason: String(error?.message ?? error) }
      }
    }

    // 2026-12-05 master 定（缓存友好）：turnBoundaryOnly 打开时，只在轮次第一步压；
    // 轮内 step>1 不动前缀，缓存整轮稳住——除非已经顶到 90% 硬线，那必须压。
    if (cfg.turnBoundaryOnly === true && Number(step) > 1) {
      let overHard = false
      try {
        const m = meter ? meter.measure(session) : null
        overHard = Number(m?.pctBody ?? 0) >= (Number(cfg.costGateHardCeilPct) || 90)
      } catch { /* 量不到就当没到线 */ }
      if (!overHard) {
        audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: '轮内不动（step>1，保缓存）' })
        return { trimmed: false, reason: '轮内不动（保缓存）' }
      }
    }

    const fileName = dropFileName(cfg.archiveDir)
    const plan = planTrim(entries.map(entry => entry.message), cfg)
    if (plan.droppedCount === 0) return { trimmed: false, reason: '没有可裁的轮次' }

    const runs = plan.runs.map(run => expandRun(entries, run)).filter(run => run.count > 0)
    if (runs.length === 0) return { trimmed: false, reason: '没有可裁的轮次' }

    const droppedEntries = []
    for (const run of runs) {
      for (let i = run.start; i <= run.end; i++) {
        droppedEntries.push({ seq: entries[i].seq, reason: plan.reasons[i] || 'trimmed', message: entries[i].message })
      }
    }

    let archived = 0
    const problems = []
    if (cfg.archive) {
      try {
        const result = appendDropped({ dir: cfg.archiveDir, sessionId: session.id, entries: droppedEntries })
        archived = result.count
      } catch (error) {
        problems.push(`归档失败：${error?.message ?? error}`)
      }
    }

    // 装配错误就当场抛：生产装配必须传 appender；裸 session.append 会把 developer/message
    // 落在上一步 step/end 和下一步 step/start 之间的缝里，回放直接判 corrupt。
    if (!cfg.dryRun && (!appender || typeof appender.append !== 'function')) {
      throw new Error('[slim-context] 装配错误：trim 没有 safe-append 写入口（appender），拒绝直接 session.append —— 那会写出 turn/step 不匹配的坏日志')
    }

    let applied = 0 // 占位真的写进日志、覆盖了多少条原消息
    let queued = 0  // 占位已排队、等 step/start 补写，覆盖多少条原消息（还没落盘）
    if (!cfg.dryRun) {
      for (const run of runs) {
        const startSeq = Number(entries[run.start].seq)
        const endSeq = Number(entries[run.end].seq)
        // sourceEventSeqs 必须覆盖被影子掉的全部 surface 节点（2026-12-02 修，和 idle.mjs 对齐）：
        // 只用 entries 里看得见的 seq 会漏掉「deriveEventMessage 抛错被跳过、但 surface 里还挂着」
        // 或之前折叠留下的节点，DSH 校验当场报 missing <seq>，补写重试 3 次就被当永久错误丢掉，
        // 裁剪永远落不了盘、上下文一路涨到爆。
        const nodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : []
        const i0 = nodes.indexOf(startSeq)
        const i1 = nodes.indexOf(endSeq)
        let sourceSeqs
        if (i0 >= 0 && i1 >= i0) {
          sourceSeqs = nodes.slice(i0, i1 + 1)
        } else {
          sourceSeqs = []
          for (let i = run.start; i <= run.end; i++) sourceSeqs.push(Number(entries[i].seq))
        }
        try {
          const droppedMessages = []
          for (let i = run.start; i <= run.end; i++) droppedMessages.push(entries[i].message)
          // 索引式占位 + （可选）被裁工具输出的一行摘要，合成一条 developer 说明
          const parts = []
          if (cfg.placeholder) parts.push(buildPlaceholder(droppedMessages, fileName))
          if (cfg.toolDigest) parts.push(...buildToolDigest(droppedMessages))
          const replacement = makePlaceholderMessage(parts.join('\n'))
          // 必须带 turn/step：DSH 校验 developer/message 的 data.turn 是非负整数，
          // 不带的话整条会话之后每次发言都报 “turn must be a non-negative safe integer”。
          const at = currentTurnStep(entries, step)
          const payload = { turn: at.turn, step: at.step, message: replacement }
          const writeOpts = { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: sourceSeqs }
          // 预步骤里没有打开的步：交给 appender 排队，等 step/start 用真实的 turn/step 补写。
          // 返回值 false = 只排了队、还没落盘（补写要等在发布边界之外进行），不能算 applied。
          const written = appender.append(session, 'developer/message', payload, writeOpts)
          if (written) applied += run.count
          else queued += run.count
        } catch (error) {
          problems.push(`surface 替换失败 [${startSeq}-${endSeq}]：${error?.message ?? error}`)
          break
        }
      }
    }

    if (applied === 0 && queued === 0 && problems.length > 0) {
      stats.errors += 1
      ctx.logger?.warn?.(`[slim-context] ${problems.join('；')}`)
      return { trimmed: false, reason: problems.join('；') }
    }

    stats.trims += 1
    stats.dropped += applied
    stats.queued += queued
    stats.archived += archived
    const savedChars = droppedEntries.reduce((sum, entry) => sum + messageChars(entry.message), 0)

    // 裁剪后模型看到几条：留下的 + 每段插一条占位（占位关了就是空 developer 节点，不派生消息）
    const afterCount = plan.keptCount + (cfg.placeholder ? runs.length : 0)
    const line = `[slim-context] ${plan.total} → ${afterCount} 条，归档 ${archived} 条`
      + (queued > 0 ? `，${queued} 条排队等 step/start 补写` : '')
      + (cfg.dryRun ? '（dryRun，没真裁）' : '')
    if (cfg.notify) {
      ctx.logger?.info?.(line)
      logLine(`${line} · 会话 ${String(session.id ?? '').slice(-8)} · 第 ${step} 步 · 规则 重${cfg.recentTurns}轮/工具${cfg.keepLastTool ? '留' : '弃'}/占位${cfg.placeholder ? '开' : '关'}`)
    }
    if (problems.length > 0) ctx.logger?.warn?.(`[slim-context] ${problems.join('；')}`)

    // 每次压缩真的落了 surface 替换（含已排队、马上补写）→ 写一次交接（没压缩绝不写）
    if (!cfg.dryRun && (applied > 0 || queued > 0)) {
      writeHandoff({
        session,
        sessionId: String(session.id ?? ''),
        prunedCount: applied + queued,
        savedChars,
        entries,
        at: Date.now(),
      })
    }
    return { trimmed: !cfg.dryRun && (applied > 0 || queued > 0), pruned: applied, queued, savedChars }
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    // 先看「事办完了 / 闲置够久」该不该归档；再按占用做兜底压缩
    if (idle) {
      try {
        idle.check(payload?.agent)
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 闲置归档失败（不影响这一轮）：${error?.message ?? error}`)
      }
    }
    try {
      if (!cfg.onlyOnTurnStart || payload.step === 1) trim(payload.agent, payload.step)
    } catch (error) {
      stats.errors += 1
      ctx.logger?.warn?.(`[slim-context] ${error?.message ?? error}`)
    }
    return next()
  })

  return { cfg, stats, trim }
}
