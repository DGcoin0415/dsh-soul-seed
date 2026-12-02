/**
 * 只研究不产出检测（no-output detector）
 *
 * 要治的情况：子代理跑四五十分钟，一直 read / grep 查东西，
 * 工作区一个文件没改、也没交出结论，看着像在干活其实零产出。
 *
 * 判定（每个子代理一条状态）：
 *   - 从本轮第一个工具调用起算（拿不到本轮 since 就退化成这里第一次看到的时刻）；
 *   - 到点（noOutputMinutes，默认 15；研究型 researchMinutes，默认 25）时，若
 *     ① 这段时间没有任何「产出痕迹」（写文件 / 交结论）
 *     ② 最后一次工具调用还是只读工具（read/grep/glob/…）
 *     ③ 本轮仍在跑
 *     就判「只研究不产出」→ 先提醒一次；
 *   - 提醒后再过 graceMinutes（默认 5）还没改善 → 中断。
 *
 * 拿不到文件 mtime 也不硬依赖：产出痕迹退化成「有没有写工具调用 / 有没有交结论」，
 * 活性退化成「工具调用轨迹有没有在动 / 有没有 tool 结果」。文件系统只当补充信号。
 *
 * 所有对外方法都 try/catch，出错只记日志，绝不影响看护主流程。
 */

export const NOOUTPUT_DEFAULTS = {
  enabled: true,
  /** 起算后多久还没产出就提醒（分钟） */
  noOutputMinutes: 15,
  /** 提醒后给多久改善，过了就中断（分钟） */
  graceMinutes: 5,
  /** 声明是研究型任务的放宽阈值（分钟） */
  researchMinutes: 25,
  /** 至少要有几次工具调用才算「一直在查」，太少不算（防止刚起跑就误判） */
  minToolCalls: 3,
}

/** 只读工具：只查不改。 */
const READONLY_TOOLS = new Set([
  'read', 'read_image', 'grep', 'glob', 'session_search', 'session_event_search',
  'session_event_read', 'session_event_trace', 'session_trace', 'list_agents',
  'web_search', 'web_fetch', 'canvas_state', 'view_canvas', 'job_list', 'job_output',
  'list_available_models', 'check_acceleration', 'tty_engines', 'tts_engines', 'tts_voices',
])

/** 写工具：出现即算产出痕迹。 */
const WRITE_TOOLS = new Set([
  'write', 'edit', 'write_file', 'edit_file', 'multi_edit', 'notebook_edit',
  'apply_patch', 'bash', 'pwsh', 'shell', 'terminal_send', 'present',
])

/** 交结论 / 上报类工具：出现即算「交过结论」。 */
const REPORT_TOOLS = new Set([
  'send_message', 'notify', 'present',
])

function toolKind(name) {
  if (typeof name !== 'string' || name === '') return 'read'
  const key = name.toLowerCase()
  if (REPORT_TOOLS.has(key)) return 'report'
  if (WRITE_TOOLS.has(key)) return 'write'
  if (READONLY_TOOLS.has(key)) return 'read'
  // 不认识的工具默认按「不是纯只读」处理，宁可少判也不误杀。
  return 'other'
}

/** 任务描述里带这些词就算研究型任务，阈值放宽。 */
export function looksLikeResearch(desc) {
  if (typeof desc !== 'string' || desc === '') return false
  const text = desc.toLowerCase()
  return text.includes('research')
    || desc.includes('只查不改')
    || desc.includes('研究型')
    || text.includes('read-only research')
}

function readNumber(value, fallback, min = 0) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < min) return fallback
  return n
}

export function normalizeNoOutputConfig(raw = {}) {
  const cfg = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    enabled: cfg.noOutputDetect !== false,
    noOutputMinutes: readNumber(cfg.noOutputMinutes, NOOUTPUT_DEFAULTS.noOutputMinutes, 0),
    graceMinutes: readNumber(cfg.graceMinutes, NOOUTPUT_DEFAULTS.graceMinutes, 0),
    researchMinutes: readNumber(cfg.researchMinutes, NOOUTPUT_DEFAULTS.researchMinutes, 0),
    minToolCalls: Math.floor(readNumber(cfg.minToolCalls, NOOUTPUT_DEFAULTS.minToolCalls, 0)),
  }
}

export function createNoOutputTracker(options = {}) {
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const logger = options.logger
  const cfg = normalizeNoOutputConfig(config)
  /** key = 子代理会话 id */
  const states = new Map()

  function log(level, message, error) {
    try {
      if (logger === undefined || logger === null) return
      if (typeof logger[level] === 'function') logger[level](message, error)
      else if (typeof logger === 'function') logger(message, error)
    } catch {
      /* 记日志失败也不许冒泡 */
    }
  }

  function stateOf(id) {
    let st = states.get(id)
    if (st === undefined) {
      st = {
        id,
        since: undefined,
        firstSeenAt: undefined,
        lastAt: undefined,
        lastKind: undefined,
        lastTool: undefined,
        toolCalls: 0,
        sawWrite: false,
        lastProduceAt: undefined,
        concluded: false,
        research: false,
        warnedAt: undefined,
        interruptedAt: undefined,
        name: undefined,
      }
      states.set(id, st)
    }
    return st
  }

  function safe(fn, fallback) {
    try {
      return fn()
    } catch (error) {
      log('warn', '[nooutput] 检测出错（已忽略）', error)
      return fallback
    }
  }

  /**
   * 记一次工具调用。
   * @param {string} id 子代理会话 id
   * @param {{name?: string, kind?: string}} call
   * @param {{since?: number, desc?: string, name?: string}} meta
   */
  function noteToolCall(id, call = {}, meta = {}) {
    return safe(() => {
      const st = stateOf(id)
      const at = now()
      if (st.firstSeenAt === undefined) st.firstSeenAt = at
      if (st.since === undefined && Number.isFinite(meta.since)) st.since = meta.since
      if (st.since === undefined) st.since = at
      const kind = typeof call.kind === 'string' ? call.kind : toolKind(call.name)
      const tool = typeof call.name === 'string' ? call.name : undefined
      st.lastAt = at
      st.lastKind = kind
      st.lastTool = tool
      st.toolCalls += 1
      if (st.name === undefined && typeof meta.name === 'string') st.name = meta.name
      if (kind === 'write') {
        st.sawWrite = true
        st.lastProduceAt = at
        st.warnedAt = undefined
      }
      if (kind === 'report') {
        st.concluded = true
        st.lastProduceAt = at
        st.warnedAt = undefined
      }
      if (!st.research) {
        const desc = typeof meta.desc === 'string' ? meta.desc : ''
        if (looksLikeResearch(desc)) st.research = true
      }
      return st
    }, undefined)
  }

  /** 外部补充的「产出」信号（比如文件 mtime 真变了）。 */
  function noteOutput(id) {
    return safe(() => {
      const st = stateOf(id)
      st.sawWrite = true
      st.lastProduceAt = now()
      st.warnedAt = undefined
      return st
    }, undefined)
  }

  /** 子代理交了结论：不再当零产出。 */
  function noteConclusion(id) {
    return safe(() => {
      const st = stateOf(id)
      st.concluded = true
      st.lastProduceAt = now()
      st.warnedAt = undefined
      return st
    }, undefined)
  }

  /**
   * 判一次。
   * @returns {{action: ''|'warn'|'interrupt', stage?: string, minutes?: number, deadlineMinutes?: number, name?: string, research?: boolean, reason?: string}}
   */
  function evaluate(id, meta = {}) {
    return safe(() => {
      if (!cfg.enabled) return { action: '' }
      const st = states.get(id)
      if (st === undefined) return { action: '' }
      if (meta.running === false) {
        states.delete(id)
        return { action: '' }
      }
      // 任务描述后来才拿到（扫描补进来）也认。
      if (!st.research && looksLikeResearch(meta.desc)) st.research = true
      if (st.concluded) return { action: '', reason: 'concluded' }
      if (st.toolCalls < cfg.minToolCalls) return { action: '', reason: 'too-few-calls' }
      // 最后一次不是只读工具 → 它刚做了别的，先不判。
      if (st.lastKind !== 'read') return { action: '', reason: 'last-not-readonly' }
      const since = Number.isFinite(st.since) ? st.since : st.firstSeenAt
      if (!Number.isFinite(since)) return { action: '' }
      const at = now()
      const deadlineMinutes = st.research ? cfg.researchMinutes : cfg.noOutputMinutes
      const elapsedMs = at - since
      // 「这段时间零产出」= 最近一个阈值窗口内没有任何文件/结论产出痕迹。
      if (st.lastProduceAt !== undefined && at - st.lastProduceAt < deadlineMinutes * 60_000) {
        return { action: '', reason: 'produced-recently' }
      }
      const graceMs = cfg.graceMinutes * 60_000
      const base = {
        minutes: Math.max(1, Math.round(elapsedMs / 60_000)),
        deadlineMinutes,
        name: st.name ?? meta.name,
        research: st.research,
        lastTool: st.lastTool,
      }
      if (elapsedMs < deadlineMinutes * 60_000) return { action: '', ...base }
      if (st.interruptedAt !== undefined) return { action: '', ...base }
      if (st.warnedAt === undefined) {
        st.warnedAt = at
        return { action: 'warn', stage: st.research ? 'research-warn' : 'warn', ...base }
      }
      if (at - st.warnedAt >= graceMs) {
        st.interruptedAt = at
        return { action: 'interrupt', stage: 'interrupt', ...base }
      }
      return { action: '', ...base }
    }, { action: '' })
  }

  function clear(id) {
    return safe(() => {
      states.delete(id)
      return true
    }, false)
  }

  function snapshot() {
    const rows = []
    for (const [id, st] of states) {
      rows.push({ id, ...st })
    }
    return { config: cfg, count: rows.length, rows }
  }

  return { config: cfg, noteToolCall, noteOutput, noteConclusion, evaluate, clear, snapshot }
}

export const _internals = { toolKind, READONLY_TOOLS, WRITE_TOOLS, REPORT_TOOLS }
