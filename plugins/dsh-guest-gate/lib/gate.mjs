/**
 * dsh-guest-gate · 判据
 *
 * 清单里的工具不是直接禁用，而是「需要 master 批准」（decision kind = 'ask'）。
 * 清单按工具名精确匹配（不用前缀/模糊匹配，免得误伤）。
 * 故意放行、不进清单的（2026-12-13 master 定）：
 *   - schedule_create / schedule_edit —— 客人号要能设提醒/闹钟
 *   - subagent / subagent_fork      —— 子代理放行
 *   - ask_user_question             —— 反问确认要能用（不然想跟客人确认一句都得申请）
 */

export const DENIED_TOOLS = Object.freeze([
  'write',
  'edit',
  'apply_patch',
  'pwsh',
  'terminal_open',
  'terminal_send',
  'terminal_close',
  'terminal_signal',
  'workflow',
  'ralph',
  'plugin_manager',
])

const DENIED = new Set(DENIED_TOOLS)

export const DENY_REASON = '客人号只能问问题，不能动文件或跑命令'
export const DENY_INFO = Object.freeze({ name: 'guest-gate', code: 'guest-tool-denied' })

/** 申请审批的理由文案（带工具名） */
export function askReason(toolName) {
  const t = String(toolName || '这个工具')
  return `客人号申请使用「${t}」，需要 master 批准后才执行`
}

/** 从 ToolExecution 里取会话 id（exec.agent?.id 是 SessionId） */
export function sessionIdOf(exec) {
  const candidates = [
    exec && exec.agent && exec.agent.id,
    exec && exec.agent && exec.agent.session && exec.agent.session.id,
    exec && exec.session && exec.session.id,
    exec && exec.sessionId,
  ]
  for (const c of candidates) {
    const s = c === null || c === undefined ? '' : String(c).trim()
    if (s) return s
  }
  return ''
}

export function toolNameOf(exec) {
  const n = exec && (exec.name || (exec.tool && exec.tool.name))
  return n === null || n === undefined ? '' : String(n)
}

export function isDeniedTool(name) {
  return DENIED.has(String(name || ''))
}

/**
 * 判一次工具调用：要不要拦。
 * @returns {{deny:boolean, sessionId:string, toolName:string, reason:string}}
 */
export function decide(exec, store) {
  const sessionId = sessionIdOf(exec)
  const toolName = toolNameOf(exec)
  if (!sessionId) return { deny: false, sessionId, toolName, reason: '没有会话 id' }
  let guest = false
  try {
    guest = !!store.isGuestSession(sessionId)
  } catch {
    guest = false
  }
  if (!guest) return { deny: false, sessionId, toolName, reason: '不是客人会话' }
  if (!isDeniedTool(toolName)) return { deny: false, sessionId, toolName, reason: '工具不在禁用清单' }
  return { deny: true, sessionId, toolName, reason: DENY_REASON }
}

export function denyDecision() {
  return { kind: 'deny', reason: DENY_REASON, info: { ...DENY_INFO } }
}

/**
 * 申请审批的决定（2026-12-13 master 定：先别禁用，使用需要申请）。
 * DSH 侧缺审批支持时会自动降级成拒绝 —— 偏严，可以接受。
 */
export function askDecision(toolName) {
  const reason = askReason(toolName)
  return {
    kind: 'ask',
    reason,
    displayReason: {
      en: `A guest account asked to use "${String(toolName || 'a tool')}". Approve to let it run.`,
      zh: reason,
    },
  }
}
