// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · alarm —— 真实上下文占用告警（从 dsh-ctx-alert 搬来）
 *
 * 为什么有它：以前「上下文快满了」是模型自己按根页规矩喊的，喊的数跟界面右下角对不上
 * （界面 35%、模型说 74%）。这里统一用真实 token 占用（meter 模块），再数压缩轮次、按轮次+阈值只提醒一次。
 *
 * 规则（master 2026-11-27 定；2026-11-28 起告警停用）：
 *   - 一次占用回落 ≥ alarmDropPoints（默认 15 点）算压缩一轮；
 *   - 绝对线：占用 ≥ alarmAbsolutePct 就记一条；
 *   - 最后一轮（round >= alarmMaxRounds）到 alarmLastPct、倒数第二轮到 alarmPenultPct 各记一条；
 *   - 同一轮同一阈值只记一次；
 *   - 2026-11-28 master 定：告警模块默认 enableAlarm=false；
 *     就算显式打开，也默认只写日志、**不走 dsh-notify 推送**（alarmPush 默认 false）；
 *     文案只报真实占用和余量，不再出现「停手 / 换会话」这类话。
 *
 * 状态：<workspace>/state/ctx-alert.json（沿用旧文件名，重启不重复提醒）
 * 日志：<workspace>/state/ctx-alert.log
 * 历史：<workspace>/shared/历史/<当月>.md
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const ALARM_DEFAULTS = {
  alarmMaxRounds: 1,        // 压缩轮上限（只用于选文案档位，不再等于「该换会话」）
  alarmDropPoints: 15,      // 占用一次回落多少点算压缩一轮
  alarmLastPct: 60,         // 最后一档告警阈值
  alarmPenultPct: 70,       // 倒数第二档告警阈值
  alarmAbsolutePct: 90,     // 绝对线（0 = 关）——只有真接近窗口上限才报，日常不打扰
  alarmCheckEveryMin: 1,    // 每分钟兜底检查
  alarmActiveHours: 2,      // 只看最近多少小时内动过的会话
  alarmWriteHistory: true,  // 告警附带写一条到 shared/历史/<当月>.md
  alarmKeepSamples: 30,     // 每个会话留多少条占用记录
  alarmKeepSessions: 40,    // 状态文件里最多留几个会话
  alarmPushSession: '',     // 空 = 投回发起会话
  alarmPush: false,         // 默认不推送（2026-11-28 master 定：告警停掉，只留日志）
  alarmTick: true,          // 每分钟兜底
  alarmBootScan: true,      // 开机先量一遍老会话
  alarmQuietMin: 0,         // 保留字段（去重由 alerts 保证）
  alarmStateFile: '',
  alarmLogFile: '',
  alarmHistoryDir: '',
  inboxDir: '',
}

export function normalizeAlarm(config = {}) {
  const cfg = { ...ALARM_DEFAULTS }
  for (const key of Object.keys(ALARM_DEFAULTS)) {
    if (config[key] !== undefined) cfg[key] = config[key]
  }
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
  cfg.alarmMaxRounds = Math.max(1, Math.round(num(cfg.alarmMaxRounds, 1)))
  cfg.alarmDropPoints = Math.max(1, num(cfg.alarmDropPoints, 15))
  cfg.alarmLastPct = Math.min(100, Math.max(1, num(cfg.alarmLastPct, 60)))
  cfg.alarmPenultPct = Math.min(100, Math.max(1, num(cfg.alarmPenultPct, 70)))
  cfg.alarmAbsolutePct = num(cfg.alarmAbsolutePct, 72)
  cfg.alarmAbsolutePct = cfg.alarmAbsolutePct > 0 ? Math.min(100, Math.max(1, cfg.alarmAbsolutePct)) : 0
  cfg.alarmCheckEveryMin = Math.max(1, num(cfg.alarmCheckEveryMin, 1))
  cfg.alarmActiveHours = Math.max(1, num(cfg.alarmActiveHours, 2))
  cfg.alarmKeepSamples = Math.max(5, Math.round(num(cfg.alarmKeepSamples, 30)))
  cfg.alarmKeepSessions = Math.max(5, Math.round(num(cfg.alarmKeepSessions, 40)))
  cfg.alarmQuietMin = Math.max(0, num(cfg.alarmQuietMin, 0))
  cfg.alarmWriteHistory = cfg.alarmWriteHistory !== false
  // 只有显式写 true 才允许推送；默认/没写/false 都只写日志
  cfg.alarmPush = cfg.alarmPush === true
  cfg.alarmTick = cfg.alarmTick !== false
  cfg.alarmBootScan = cfg.alarmBootScan !== false
  return cfg
}

/** 默认路径（workspace 下的状态/日志/历史/收件箱）。 */
export function alarmPaths(workspace) {
  const ws = workspace || path.join(os.homedir(), '.dsh', 'im')
  return {
    workspace: ws,
    state: path.join(ws, 'state', 'ctx-alert.json'),
    log: path.join(ws, 'state', 'ctx-alert.log'),
    history: path.join(ws, 'shared', '历史'),
    inbox: path.join(ws, '.notify-outbox'),
  }
}

// ---------------------------------------------------------------- 轮次与阈值

/** 当前轮次对应的告警阈值；不该告警的轮次返回 null。 */
export function thresholdForRound(round, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const r = Number(round) || 0
  if (r >= c.alarmMaxRounds) return { threshold: c.alarmLastPct, kind: 'last' }
  if (r === c.alarmMaxRounds - 1) return { threshold: c.alarmPenultPct, kind: 'penult' }
  return null
}

/** 去重键：同一轮同一阈值只提醒一次；绝对线单独一个键。 */
export function alertKey(round, threshold, kind = '') {
  if (kind === 'absolute') return `abs:${Math.round(Number(threshold) || 0)}`
  return `${Math.round(Number(round) || 0)}:${Math.round(Number(threshold) || 0)}`
}

/** 这一条样本要不要告警：先看绝对线，再看轮次线。 */
export function decide(round, pct, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const p = Number(pct)
  if (!Number.isFinite(p)) return null
  if (c.alarmAbsolutePct > 0 && p >= c.alarmAbsolutePct) {
    return { kind: 'absolute', threshold: c.alarmAbsolutePct, key: alertKey(0, c.alarmAbsolutePct, 'absolute') }
  }
  const th = thresholdForRound(round, c)
  if (!th) return null
  if (p < th.threshold) return null
  return { kind: th.kind, threshold: th.threshold, key: alertKey(round, th.threshold) }
}

/** 推进一个会话的占用曲线。 */
export function stepRound(prev, pct, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const p = Number(pct)
  if (!Number.isFinite(p)) {
    return { round: Number(prev?.round) || 0, peak: Number(prev?.peak) || 0, compressed: false }
  }
  const prevPeak = prev?.peak == null ? null : Number(prev.peak)
  const prevRound = Math.max(0, Math.round(Number(prev?.round) || 0))
  if (prevPeak == null || !Number.isFinite(prevPeak)) {
    return { round: prevRound, peak: p, compressed: false }
  }
  if (p <= prevPeak - c.alarmDropPoints) {
    return { round: prevRound + 1, peak: p, compressed: true }
  }
  return { round: prevRound, peak: Math.max(prevPeak, p), compressed: false }
}

/**
 * 告警文案：只报「真实占用多少、还能撑多少」，不催人换会话（2026-11-28 master 定）。
 * 上下文没有固定上限，模型的窗口才是上限；插件只兜底，不拿告警逼人开新会话。
 */
export function composeAlert({ round, pct, threshold, kind, cfg, tokens, window } = {}) {
  const p = Math.round((Number(pct) || 0) * 10) / 10
  const r = Math.max(0, Math.round(Number(round) || 0))
  const left = Math.round((100 - p) * 10) / 10
  const usage = Number(tokens) > 0 && Number(window) > 0
    ? `（${Math.round(Number(tokens) / 1000)}k / ${Math.round(Number(window) / 1000)}k token）`
    : ''
  if (kind === 'absolute') {
    return `上下文真实占用 ${p}%${usage}：还能撑 ${left}%，到 ${Math.round(threshold)}% 起插件只压缩最老的工具输出，真人对话不丢。`
  }
  if (kind === 'last') {
    return `上下文真实占用 ${p}%${usage}：还能撑 ${left}%，接着干就行，压过 ${r} 次工具输出。`
  }
  return `上下文真实占用 ${p}%${usage}：还能撑 ${left}%，不用停手。`
}

// ---------------------------------------------------------------- 状态与落账

export function beijingStamp(ms = Date.now()) {
  const d = new Date(ms + 8 * 3600_000)
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
    month: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}`,
    full: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
  }
}

export function emptyState() {
  return { version: 1, updatedAt: 0, sessions: {}, alerts: [] }
}

export function readState(stateFile) {
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  } catch {
    raw = {}
  }
  const s = { ...emptyState(), ...(raw && typeof raw === 'object' ? raw : {}) }
  if (!s.sessions || typeof s.sessions !== 'object') s.sessions = {}
  if (!Array.isArray(s.alerts)) s.alerts = []
  return s
}

export function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
      fs.renameSync(tmp, file)
      return true
    } catch (e) {
      lastError = e
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
    }
  }
  // 最后兜底：直接写，别让状态停在旧值
  try {
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

export function appendLog(logFile, line) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `${beijingStamp().full} ${line}\n`, 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
}

/** 追加一条到 shared/历史/<当月>.md（只追加，不改别的）。 */
export function appendHistory(historyDir, line, ms = Date.now()) {
  try {
    fs.mkdirSync(historyDir, { recursive: true })
    const file = path.join(historyDir, `${beijingStamp(ms).month}.md`)
    fs.appendFileSync(file, `- ${line}\n`, 'utf8')
    return file
  } catch {
    return ''
  }
}

export function sessionState(state, sid, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const key = String(sid || 'unknown')
  const cur = state.sessions[key]
  if (!cur || typeof cur !== 'object') {
    state.sessions[key] = {
      round: 0,
      peak: null,
      lastPct: null,
      samples: 0,
      seeded: false,
      firstSeenAt: Date.now(),
      updatedAt: Date.now(),
      alerts: {},
      recent: [],
    }
  }
  const rec = state.sessions[key]
  if (!rec.alerts || typeof rec.alerts !== 'object') rec.alerts = {}
  if (!Array.isArray(rec.recent)) rec.recent = []
  return rec
}

export function pushSample(rec, pct, round, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const at = Date.now()
  rec.recent = [...rec.recent, { at, pct, round }].slice(-c.alarmKeepSamples)
  rec.samples = (Number(rec.samples) || 0) + 1
  rec.lastPct = pct
  rec.round = round
  rec.updatedAt = at
}

/** 只留最近几个会话，别让状态文件越长越大。 */
export function pruneSessions(state, cfg = {}) {
  const c = normalizeAlarm(cfg)
  const rows = Object.entries(state.sessions)
  if (rows.length <= c.alarmKeepSessions) return
  rows.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
  for (const [id] of rows.slice(c.alarmKeepSessions)) delete state.sessions[id]
}

export function recordAlert(state, entry, cfg = {}) {
  state.alerts = [...state.alerts, entry].slice(-100)
  state.updatedAt = Date.now()
  pruneSessions(state, cfg)
}

/** 会话 id 太长，落账只用前 8 位。 */
export function shortId(sid) {
  const s = String(sid || '')
  return s.replace(/^session-/, '').slice(0, 8) || '(未知)'
}

// ---------------------------------------------------------------- 推送通道

let moduleCache = { tried: false, mod: null, file: '' }
let notifyCache = { key: '', instance: null }

function candidateFiles() {
  const home = os.homedir()
  const profile = String(process.env.DSH_PROFILE || '').trim()
  const out = []
  if (profile) {
    out.push(path.join(home, '.dsh', 'profiles', profile, 'node_modules', 'dsh-notify', 'lib', 'core.mjs'))
  }
  out.push(path.join(home, '.dsh', 'plugins', 'dsh-notify', 'lib', 'core.mjs'))
  return out
}

export async function loadNotify() {
  if (moduleCache.tried) return moduleCache.mod
  moduleCache.tried = true
  for (const file of candidateFiles()) {
    try {
      if (!fs.existsSync(file)) continue
      const mod = await import(pathToFileURL(file).href)
      if (typeof mod.createNotify === 'function') {
        moduleCache.mod = mod
        moduleCache.file = file
        return mod
      }
    } catch {
      // 换下一个候选
    }
  }
  return null
}

function notifyInstance(workspace, agents) {
  const mod = moduleCache.mod
  if (!mod) return null
  const key = `${workspace}|${agents ? 'agents' : 'noagents'}`
  if (notifyCache.instance && notifyCache.key === key) return notifyCache.instance
  try {
    const instance = mod.createNotify({ workspace, agents: agents || null })
    notifyCache = { key, instance }
    return instance
  } catch {
    return null
  }
}

/** 收件箱兜底：notify 插件每轮会扫这里。 */
export function writeInbox(inboxDir, text, sessionId) {
  try {
    fs.mkdirSync(inboxDir, { recursive: true })
    const name = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.json`
    const file = path.join(inboxDir, name)
    fs.writeFileSync(file, JSON.stringify({ text, source: 'slim-context', session: String(sessionId || '') }, null, 2), 'utf8')
    return file
  } catch {
    return ''
  }
}

/**
 * 推一条。
 * @returns {Promise<{ok:boolean, channel:string, reason:string}>}
 */
export async function pushAlert({ workspace, inboxDir, agents, text, sessionId }) {
  if (!text) return { ok: false, channel: '', reason: '空内容' }
  const mod = await loadNotify()
  if (mod) {
    const instance = notifyInstance(workspace, agents)
    if (instance) {
      try {
        const r = await instance.push({ source: 'slim-context', text, sessionId: String(sessionId || '') })
        if (r?.ok) return { ok: true, channel: String(r.channel || 'notify'), reason: '' }
        // 会话投不进去（会话退了 / 换了新的）也走收件箱兜底，别把消息丢了（2026-11-27 master 定）
        const fb = writeInbox(inboxDir, text, '')
        if (fb) return { ok: true, channel: '收件箱（原会话不在）', reason: '' }
        return { ok: false, channel: '', reason: String(r?.reason || 'notify 未推出去') }
      } catch (e) {
        const fb = writeInbox(inboxDir, text, '')
        if (fb) return { ok: true, channel: '收件箱（notify 异常）', reason: '' }
        return { ok: false, channel: '', reason: String(e?.message || e) }
      }
    }
  }
  const file = writeInbox(inboxDir, text, sessionId)
  if (file) return { ok: true, channel: '收件箱（等 notify 轮询）', reason: '' }
  return { ok: false, channel: '', reason: 'notify 不可用，收件箱也写不进去' }
}

// ---------------------------------------------------------------- 引擎

/**
 * 告警引擎：一次 sample = 算轮次 → 更新曲线 → 看要不要告警 → 落状态/历史/日志 → 推送。
 * 串行执行，避免两个会话同时读写同一个状态文件互相覆盖。
 * @param {object} opts
 * @param {object} opts.cfg 已解析配置（alarm* 与文件路径）
 * @param {object} opts.meter meter 模块（history 用来补量）
 * @param {Function} [opts.getAgents]
 * @param {Function} [opts.push]
 */
export function createAlarm({ cfg: raw, meter, getAgents, push } = {}) {
  const base = normalizeAlarm(raw)
  const stateFile = raw.alarmStateFile
  const logFile = raw.alarmLogFile
  const historyDir = raw.alarmHistoryDir
  const workspace = raw.workspace || path.join(os.homedir(), '.dsh', 'im')
  const inboxDir = raw.inboxDir || path.join(workspace, '.notify-outbox')
  const doPush = push || ((args) => pushAlert({ workspace, inboxDir, agents: typeof getAgents === 'function' ? getAgents() : null, ...args }))
  let chain = Promise.resolve()

  function save(state) {
    state.updatedAt = Date.now()
    return atomicWriteJson(stateFile, state)
  }

  /** 第一次见到某个会话时，按会话文件里的占用曲线把「已经压缩过几轮」补准。 */
  function seedFromHistory(rec, sid) {
    if (rec.seeded) return 0
    rec.seeded = true
    let pcts = []
    try {
      if (meter && typeof meter.history === 'function') pcts = meter.history(sid)?.pcts || []
    } catch {
      pcts = []
    }
    if (pcts.length < 2) return 0
    let st = { round: 0, peak: null }
    for (const p of pcts) st = stepRound(st, p, base)
    rec.round = st.round
    rec.peak = st.peak
    rec.seededFrom = `history:${pcts.length}`
    appendLog(logFile, `会话 ${shortId(sid)} 按会话文件补量：历史 ${pcts.length} 个样本，峰值 ${st.peak}%，第 ${st.round} 轮`)
    return st.round
  }

  async function run(sessionId, measured) {
    const out = { sid: String(sessionId || 'unknown'), round: 0, pct: null, alerted: false, text: '', kind: '', threshold: 0, compressed: false, skipped: '' }
    if (!base.alarmPush) {
      // 推送关了也照常记账，只是不往外发
    }
    const pct = Number(measured?.pct)
    if (!Number.isFinite(pct)) {
      out.skipped = '读不到占用'
      return out
    }

    const state = readState(stateFile)
    const rec = sessionState(state, out.sid, base)
    try {
      seedFromHistory(rec, out.sid)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
    const step = stepRound({ round: rec.round, peak: rec.peak }, pct, base)
    pushSample(rec, pct, step.round, base)
    rec.peak = step.peak

    out.round = step.round
    out.pct = pct
    out.compressed = step.compressed
    out.limit = thresholdForRound(step.round, base)?.threshold ?? null
    out.absolutePct = base.alarmAbsolutePct > 0 ? base.alarmAbsolutePct : null
    if (step.compressed) {
      appendLog(logFile, `会话 ${shortId(out.sid)} 占用回落（${rec.recent.at(-2)?.pct ?? '?'}% → ${pct}%），记第 ${step.round} 轮压缩`)
    }

    const pick = decide(step.round, pct, base)
    if (!pick) {
      save(state)
      return out
    }
    out.threshold = pick.threshold
    out.kind = pick.kind
    const key = pick.key
    if (rec.alerts[key]) {
      save(state)
      out.skipped = pick.kind === 'absolute' ? '绝对线提醒过了' : '这一轮这一档提醒过了'
      return out
    }

    const text = composeAlert({
      round: step.round,
      pct,
      threshold: pick.threshold,
      kind: pick.kind,
      cfg: base,
      tokens: Number(measured?.tokens) || 0,
      window: Number(measured?.window) || 0,
    })
    rec.alerts[key] = Date.now()
    const entry = {
      at: Date.now(),
      sid: out.sid,
      shortSid: shortId(out.sid),
      round: step.round,
      pct,
      threshold: pick.threshold,
      kind: pick.kind,
      source: String(measured?.source || ''),
      tokens: Number(measured?.tokens) || 0,
      window: Number(measured?.window) || 0,
      text,
      pushed: false,
      channel: '',
    }
    recordAlert(state, entry, base)
    save(state) // 先落状态，推送失败也不会重复提醒

    out.alerted = true
    out.text = text

    let r = { ok: false, channel: '', reason: '推送关了' }
    if (base.alarmPush) {
      try {
        r = await doPush({ text, sessionId: String(base.alarmPushSession || '').trim() || out.sid })
      } catch (e) {
        r = { ok: false, channel: '', reason: String(e?.message || e) }
      }
    }

    const state2 = readState(stateFile)
    const row = Array.isArray(state2.alerts) ? state2.alerts.find((a) => a.at === entry.at && a.sid === out.sid) : null
    if (row) {
      row.pushed = !!r.ok
      row.channel = String(r.channel || '')
      row.reason = String(r.reason || '')
    }
    save(state2)

    const stamp = new Date(entry.at)
    const kindLabel = pick.kind === 'absolute' ? '绝对线' : pick.kind === 'last' ? '最后一轮' : '倒数第二轮'
    const historyLine =
      `${beijingStamp(entry.at).full}：上下文告警（${kindLabel}）——会话 ${entry.shortSid}，第 ${step.round} 轮（上限 ${base.alarmMaxRounds}），` +
      `真实占用 ${pct}%，阈值 ${pick.threshold}%；${r.ok ? `已推回原会话（${r.channel}）` : `没推出去：${r.reason}`}。`
    if (base.alarmWriteHistory) appendHistory(historyDir, historyLine, entry.at)
    appendLog(
      logFile,
      `告警（${kindLabel}）：会话 ${entry.shortSid} 第 ${step.round} 轮 ${pct}% ≥ ${pick.threshold}%，${r.ok ? '已推送' : '推送失败：' + r.reason}`,
    )
    return out
  }

  return {
    cfg: base,
    sample(sessionId, measured) {
      const p = chain.then(() => run(sessionId, measured)).catch((e) => ({
        sid: String(sessionId || ''),
        alerted: false,
        skipped: `出错：${e?.message || e}`,
      }))
      chain = p.then(() => undefined)
      return p
    },
  }
}

/**
 * 挂上告警：每轮 assistant/message 后算一次 + 每分钟兜底 + 开机补量。
 * @param {object} ctx
 * @param {object} config 已解析配置
 * @param {{meter:object|null}} deps
 */
export function installAlarm(ctx = {}, config = {}, deps = {}) {
  const cfg = normalizeAlarm(config)
  if (!cfg.alarmStateFile || !cfg.alarmLogFile) {
    return { cfg, sample: async () => ({ skipped: '缺状态路径' }), skipped: '缺状态路径' }
  }
  const meter = deps.meter
  if (!meter) {
    return { cfg, sample: async () => ({ skipped: 'meter 关了' }), skipped: 'meter 关了' }
  }

  let agentsRef = null
  try {
    ctx.inject?.(['agents'], (c) => {
      try {
        agentsRef = c.get('agents') || null
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
    })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }

  const engine = createAlarm({
    cfg: { ...cfg, workspace: config.workspace || path.join(os.homedir(), '.dsh', 'im'), inboxDir: config.inboxDir || '' },
    meter,
    getAgents: () => agentsRef,
  })

  function service(n) {
    try {
      return ctx.get?.(n) || null
    } catch {
      return null
    }
  }

  function warn(msg) {
    try {
      ctx.logger?.warn?.(`[slim-context] alarm: ${msg}`)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
  }

  /** 算一次并交给引擎；返回引擎结果（selftest / 调试可以 await）。 */
  function evaluate(session, eventUsageTokens) {
    const sid = String(session?.id || '')
    if (!sid) return Promise.resolve({ skipped: '没有会话 id' })
    let m
    try {
      m = meter.measure(session, eventUsageTokens)
    } catch (e) {
      warn(`测量失败：${e?.message || e}`)
      return Promise.resolve({ skipped: `测量失败：${e?.message || e}` })
    }
    if (m.pct == null) {
      appendLog(cfg.alarmLogFile, `会话 ${shortId(sid)} 读不到真实占用（source=${m.source || '无'}），本轮跳过`)
      return Promise.resolve({ sid, skipped: '读不到占用' })
    }
    const p = engine.sample(sid, m)
    p.catch((e) => warn(`处理失败：${e?.message || e}`))
    return p
  }

  // ---------------------------------------------------------------- 每轮
  try {
    ctx.on('session/event', (session, event) => {
      try {
        if (!event || event.type !== 'assistant/message') return
        const total = Number(event.data?.usage?.totalTokens || 0)
        return evaluate(session, Number.isFinite(total) && total > 0 ? total : undefined)
      } catch (e) {
        warn(`会话事件出错：${e?.message || e}`)
        return undefined
      }
    })
  } catch (e) {
    warn(`挂不上 session/event：${e?.message || e}`)
  }

  // ------------------------------------------------------------ 每分钟兜底
  if (cfg.alarmTick) {
    try {
      ctx.effect(
        () => {
          let busy = false
          const tick = () => {
            if (busy) return
            const sessions = service('sessions')
            if (!sessions || typeof sessions.get !== 'function') return
            let ids = []
            try {
              const state = readState(cfg.alarmStateFile)
              const now = Date.now()
              ids = Object.entries(state.sessions || {})
                .filter(([, v]) => now - (Number(v?.updatedAt) || 0) < cfg.alarmActiveHours * 3600_000)
                .map(([id]) => id)
            } catch {
              ids = []
            }
            if (!ids.length) return
            busy = true
            try {
              for (const id of ids.slice(0, 8)) {
                let session = null
                try {
                  session = sessions.get(id)
                } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
                if (session) void evaluate(session, undefined)
              }
            } finally {
              busy = false
            }
          }
          const timer = setInterval(tick, Math.max(1, cfg.alarmCheckEveryMin) * 60_000)
          if (timer && typeof timer.unref === 'function') timer.unref()
          return () => clearInterval(timer)
        },
        'dsh-slim-context: minute tick',
      )
    } catch (e) {
      warn(`挂不上定时检查：${e?.message || e}`)
    }
  }

  // ------------------------------------------------------- 开机先量一遍老会话
  if (cfg.alarmBootScan) {
    try {
      ctx.inject?.(['sessions'], (c2) => {
        const sessions = c2.get('sessions')
        if (!sessions || typeof sessions.get !== 'function') return
        const boot = setTimeout(() => {
          try {
            const now = Date.now()
            let ids = []
            try {
              ids = Object.keys(readState(cfg.alarmStateFile).sessions || {})
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
            try {
              if (!ids.length && typeof sessions.list === 'function') {
                const list = sessions.list()
                ids = (Array.isArray(list) ? list : []).map((s) => String(s?.id || '')).filter(Boolean)
              }
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
            for (const id of ids.slice(0, 12)) {
              let session = null
              try {
                session = sessions.get(id)
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
              if (!session) continue
              try {
                if (session?.updatedAt && now - Number(session.updatedAt) > 6 * 3600_000) continue
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/alarm.mjs", e) }
              void evaluate(session, undefined)
            }
          } catch (e) {
            warn(`开机补量失败：${e?.message || e}`)
          }
        }, 10_000)
        if (boot && typeof boot.unref === 'function') boot.unref()
      })
    } catch (e) {
      warn(`挂不上开机补量：${e?.message || e}`)
    }
  }

  appendLog(
    cfg.alarmLogFile,
    `告警模块加载：窗口由 meter 决定，上限 ${cfg.alarmMaxRounds} 轮，` +
      `倒数第二轮 ${cfg.alarmPenultPct}% / 最后一轮 ${cfg.alarmLastPct}% / 绝对线 ${cfg.alarmAbsolutePct}% 起提醒，回落 ${cfg.alarmDropPoints} 点算压缩`,
  )

  return { cfg, evaluate, sample: (sid, measured) => engine.sample(sid, measured), engine }
}

export const _internals = { candidateFiles, moduleCache, notifyCache }
