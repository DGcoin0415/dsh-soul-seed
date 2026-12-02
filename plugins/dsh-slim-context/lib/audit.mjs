// 逐条审计（2026-12-02 master 定）：每次裁剪/折叠/跳过都记一行，能查清「为什么没压这条」。
// 写 ~/.dsh/slim-context/audit.jsonl，一行一个 JSON；写失败只吞掉，绝不影响压缩。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const HOME = process.env.USERPROFILE || os.homedir()
const DEFAULT_FILE = path.join(HOME, '.dsh', 'slim-context', 'audit.jsonl')

export function auditPath(config = {}) {
  return config.auditFile || process.env.DSH_SLIM_AUDIT || DEFAULT_FILE
}

/**
 * 记一条审计。
 * @param {object} config 插件配置（读 auditFile）
 * @param {object} entry {sessionId, stage, action, reason, before, after, count, extra}
 */
export function audit(config = {}, entry = {}) {
  try {
    if (config.enableAudit === false) return
    const file = auditPath(config)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      session: String(entry.sessionId || '').slice(0, 12),
      stage: String(entry.stage || ''),
      action: String(entry.action || ''),
      reason: String(entry.reason || ''),
      before: Number.isFinite(entry.before) ? entry.before : undefined,
      after: Number.isFinite(entry.after) ? entry.after : undefined,
      count: Number.isFinite(entry.count) ? entry.count : undefined,
      extra: entry.extra && typeof entry.extra === 'object' ? entry.extra : undefined,
    }) + '\n'
    fs.appendFileSync(file, line, 'utf8')
  } catch { /* 审计失败不影响主流程 */ }
}

/** 读最近 N 条（排查用）。 */
export function readAudit(config = {}, limit = 20) {
  try {
    const file = auditPath(config)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    return lines.slice(-limit).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch {
    return []
  }
}
