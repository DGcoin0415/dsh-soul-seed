/**
 * 反复读 / 光读不写保护（read-guard）
 *
 * 要治的情况：子代理靠猜，同一个文件反复 read / grep 三四遍，或者连续五六步
 * 只有读、一个文件没写，钱就这么烧掉了（2026-11-30 master 定）。
 *
 * 判定（每个子代理会话一条状态）：
 *   - 同一文件路径的 read / grep 超过 repeatReadLimit 次（默认 3，即第 4 次）
 *     → 提醒一次，同一文件只提醒一次；
 *   - 连续 repeatReadOnlySteps 步（默认 5）只有读（read/grep/glob…），中间没有
 *     写/改（pwsh/write/edit…算动作）→ 提醒一次，同一子代理只提醒一次；
 *   - 只提醒，不自动停；杀还是交给 ¥2 熔断和零产出 20 分钟。
 *
 * 纯逻辑，时钟和 IO 由调用方给，自测不用真等。
 */

export const READGUARD_DEFAULTS = Object.freeze({
  enabled: true,
  /** 同一文件被 read/grep 超过几次提醒（默认 3，即第 4 次） */
  repeatReadLimit: 3,
  /** 连续几步只有读就提醒（默认 5） */
  repeatReadOnlySteps: 5,
})

/** 只读工具：只查不改。和 nooutput 那套保持同一口径，多算几个读图/读会话的。 */
const READ_TOOLS = new Set([
  'read', 'read_image', 'grep', 'glob', 'session_search', 'session_event_search',
  'session_event_read', 'session_event_trace', 'session_trace', 'list_agents',
  'web_search', 'web_fetch', 'canvas_state', 'view_canvas', 'job_list', 'job_output',
  'list_available_models', 'check_acceleration',
])

/** 有动作的工具：出现即打断「连续只读」，也说明它在干活。 */
const ACTION_TOOLS = new Set([
  'write', 'edit', 'write_file', 'edit_file', 'multi_edit', 'notebook_edit',
  'apply_patch', 'bash', 'pwsh', 'shell', 'terminal_send', 'present',
  'send_message', 'notify',
])

/** 只有这几个工具的参数里能稳定拿到「文件路径」，用来数同一文件读了几次。 */
const FILE_READ_TOOLS = new Set(['read', 'grep'])

const PATH_KEYS = ['file_path', 'filePath', 'path', 'file', 'filename', 'target']

function toolKind(name) {
  if (typeof name !== 'string' || name === '') return 'other'
  const key = name.toLowerCase()
  if (READ_TOOLS.has(key)) return 'read'
  if (ACTION_TOOLS.has(key)) return 'action'
  return 'other'
}

/** 路径只做比较用的归一：去引号、反斜杠转正斜杠、转小写（Windows 不区分大小写）。 */
function normalizePath(text) {
  return String(text).trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\/g, '/').toLowerCase()
}

/** 从工具参数里取文件路径；取不到返回空串（比如 glob 只给了 pattern）。 */
function pathOf(args) {
  let obj = args
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args)
    } catch {
      return ''
    }
  }
  if (obj === null || typeof obj !== 'object') return ''
  for (const key of PATH_KEYS) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

function readNumber(value, fallback, min = 0) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < min) return fallback
  return n
}

export function normalizeReadGuardConfig(raw = {}) {
  const cfg = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    enabled: cfg.readGuard !== false && cfg.readGuardEnabled !== false,
    repeatReadLimit: Math.floor(readNumber(cfg.repeatReadLimit, READGUARD_DEFAULTS.repeatReadLimit, 1)),
    repeatReadOnlySteps: Math.floor(readNumber(cfg.repeatReadOnlySteps, READGUARD_DEFAULTS.repeatReadOnlySteps, 2)),
  }
}

export function createReadGuardTracker(options = {}) {
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const logger = options.logger
  const cfg = normalizeReadGuardConfig(config)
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

  function safe(fn, fallback) {
    try {
      return fn()
    } catch (error) {
      log('warn', '[readguard] 检测出错（已忽略）', error)
      return fallback
    }
  }

  function stateOf(id) {
    let st = states.get(id)
    if (st === undefined) {
      st = {
        id,
        name: undefined,
        readStreak: 0,
        streakWarned: false,
        /** key = 归一后的路径；value = 读过几次 */
        files: new Map(),
        /** 已经提醒过的路径（同一文件只提醒一次） */
        warnedFiles: new Set(),
      }
      states.set(id, st)
    }
    return st
  }

  /**
   * 记一次工具调用。
   * @param {string} sessionId 子代理会话 id
   * @param {{name?: string, tool?: string, args?: unknown, agentName?: string}} call
   * @returns {{warnings: Array<object>, kind: string, streak: number}}
   */
  function note(sessionId, call = {}) {
    return safe(() => {
      if (!cfg.enabled) return { warnings: [], kind: 'disabled', streak: 0 }
      const id = String(sessionId ?? '(none)')
      const st = stateOf(id)
      const name = typeof call.name === 'string' && call.name !== '' ? call.name : call.tool
      const tool = typeof name === 'string' ? name.toLowerCase() : ''
      if (st.name === undefined && typeof call.agentName === 'string' && call.agentName !== '') {
        st.name = call.agentName
      }
      const kind = toolKind(tool)
      const warnings = []
      if (kind === 'read') {
        st.readStreak += 1
        if (st.readStreak >= cfg.repeatReadOnlySteps && !st.streakWarned) {
          st.streakWarned = true
          warnings.push({
            kind: 'read-streak',
            steps: st.readStreak,
            limit: cfg.repeatReadOnlySteps,
            lastTool: tool,
          })
        }
        if (FILE_READ_TOOLS.has(tool)) {
          const display = pathOf(call.args)
          const key = normalizePath(display)
          if (key !== '') {
            const count = (st.files.get(key) ?? 0) + 1
            st.files.set(key, count)
            if (count > cfg.repeatReadLimit && !st.warnedFiles.has(key)) {
              st.warnedFiles.add(key)
              warnings.push({
                kind: 'file-repeat',
                path: display.replace(/\\/g, '/'),
                count,
                limit: cfg.repeatReadLimit,
                tool,
              })
            }
          }
        }
      } else {
        // 写/改或别的动作：连续只读归零；提醒过的记录不重置（同一子代理只提醒一次）。
        st.readStreak = 0
      }
      return { warnings, kind, streak: st.readStreak }
    }, { warnings: [], kind: 'error', streak: 0 })
  }

  function clear(sessionId) {
    return safe(() => {
      states.delete(String(sessionId ?? '(none)'))
      return true
    }, false)
  }

  function clearAll() {
    return safe(() => {
      states.clear()
      return true
    }, false)
  }

  function snapshot() {
    return safe(() => {
      const rows = []
      for (const [id, st] of states) {
        rows.push({
          id,
          name: st.name,
          readStreak: st.readStreak,
          streakWarned: st.streakWarned,
          warnedFiles: st.warnedFiles.size,
          filesRead: st.files.size,
        })
      }
      return { config: cfg, count: rows.length, rows }
    }, { config: cfg, count: 0, rows: [] })
  }

  return { config: cfg, note, clear, clearAll, snapshot }
}

export const _internals = { toolKind, pathOf, normalizePath, READ_TOOLS, ACTION_TOOLS, FILE_READ_TOOLS }
