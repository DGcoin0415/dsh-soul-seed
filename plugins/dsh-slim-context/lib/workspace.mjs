/**
 * dsh-slim-context · workspace —— 按「会话自己的工作区」解析路径
 *
 * 2026-11-28 定：插件原来把 `C:\Users\Administrator\.dsh\im` 写死，别的工作区 / 子代理会话
 * 会读到 im 的任务账、把交接写到 im 去。现在改成：
 *   1. 配置里显式写了 workspace / 具体文件路径 → 用配置的（兼容老配置和自测）；
 *   2. 没写 → 用该会话自己的 cwd（`session.header.cwd`，老会话也可能是 `session.meta.cwd`）；
 *   3. 会话也拿不到 cwd → 才回退 `~/.dsh/im`。
 *
 * 真实 DSH 会话的 cwd 在 header 里（会话文件第一条 `{"type":"session",...,"cwd":...}`），
 * 自测里 `ctx.sessions.create(id, { meta: { cwd } })` 也会落到 `session.header.cwd`。
 */
import os from 'node:os'
import path from 'node:path'

/** 拿不到任何工作区时的最后兜底：还是老地方 ~/.dsh/im。 */
export const FALLBACK_WORKSPACE = path.join(os.homedir(), '.dsh', 'im')

/** 把候选值归一化成绝对路径；空 / 非字符串一律返回 ''。 */
export function normalizeCwd(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  try {
    return path.resolve(text)
  } catch {
    return ''
  }
}

/** 从一个会话对象上找它自己的工作区目录（header.cwd 是 DSH 的真实字段）。 */
export function sessionCwd(session) {
  if (!session || typeof session !== 'object') return ''
  const header = session.header && typeof session.header === 'object' ? session.header : {}
  const meta = session.meta && typeof session.meta === 'object' ? session.meta : {}
  const candidates = [
    header.cwd,
    meta.cwd,
    meta.workspace,
    meta.workspaceDir,
    session.cwd,
    session.workspace,
  ]
  for (const candidate of candidates) {
    const resolved = normalizeCwd(candidate)
    if (resolved) return resolved
  }
  return ''
}

/**
 * 配置里的 workspace 是不是「人显式指定的」。
 * resolveConfig 会写 `workspaceExplicit`；直接调 installXxx 传裸对象时按非空判断。
 */
export function isWorkspaceExplicit(config) {
  if (config && config.workspaceExplicit !== undefined) return Boolean(config.workspaceExplicit)
  return Boolean(normalizeCwd(config && config.workspace))
}

/**
 * 某个会话该用哪个工作区。
 * 显式配置 > 会话 cwd > 配置里的兜底 workspace > ~/.dsh/im
 */
export function resolveWorkspace(config = {}, session = null) {
  if (isWorkspaceExplicit(config)) return normalizeCwd(config.workspace) || FALLBACK_WORKSPACE
  return sessionCwd(session) || normalizeCwd(config && config.workspace) || FALLBACK_WORKSPACE
}

/** 只有 cwd（没有会话对象）时的版本，交接写入用。 */
export function resolveWorkspaceForCwd(config = {}, cwd = '') {
  if (isWorkspaceExplicit(config)) return normalizeCwd(config.workspace) || FALLBACK_WORKSPACE
  return normalizeCwd(cwd) || normalizeCwd(config && config.workspace) || FALLBACK_WORKSPACE
}

/**
 * 某个配置项是不是「人显式写死的绝对路径」。
 * resolveConfig 会把空配置补成派生路径，所以用显式表判断，不能看值是不是空。
 */
export function isExplicitPath(config, key) {
  const explicit = config && config.explicit
  if (explicit && typeof explicit === 'object' && key in explicit) return Boolean(explicit[key])
  return Boolean(config && config[key])
}

/** 一个工作区下这套文件的标准位置（和 im 的目录结构一样）。 */
export function workspacePaths(workspace) {
  const ws = normalizeCwd(workspace) || FALLBACK_WORKSPACE
  return {
    workspace: ws,
    tasksFile: path.join(ws, '任务.md'),
    continuityFile: path.join(ws, 'shared', '接续.md'),
    handoffFile: path.join(ws, 'shared', '交接.md'),
    handoffDir: path.join(ws, 'shared', '交接'),
    handoffLogFile: path.join(ws, 'state', 'handoff.log'),
    bootSeenFile: path.join(ws, 'state', 'boot-brief-seen.json'),
    idleStateFile: path.join(ws, 'state', 'idle-archive.json'),
  }
}

/** 会话 id → 安全的文件名（只动非法字符，不改变可读性）。 */
export function safeSessionFile(sessionId) {
  const raw = String(sessionId || '').trim()
  const safe = raw.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 120)
  return safe || 'unknown'
}

export const _internals = { normalizeCwd }
