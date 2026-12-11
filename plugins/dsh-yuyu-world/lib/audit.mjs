// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * MCP 调用审计（2026-12-04 master 定）：不管哪个会话发的 world_* 命令，都留一条。
 *
 * 为什么：今天 14:25 的暂停，插件日志只记插件自己发的，别的会话直接调 MCP 谁都看不见；
 * 会话检索又坏了，事后查不出是谁发的。
 *
 * 写法：一行一条 JSON，落 ~/.dsh/yuyu/state/mcp-audit.jsonl，超过 4MB 轮转一次。
 * 只记摘要：工具名、参数前 200 字、成功/错误码、来源（session/plugin）、来源会话 id。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'mcp-audit.jsonl')
const MAX_BYTES = 4 * 1024 * 1024

function rotateIfNeeded() {
  try {
    const st = fs.statSync(FILE)
    if (st.size < MAX_BYTES) return
    fs.renameSync(FILE, FILE.replace(/\.jsonl$/, '.1.jsonl'))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/audit.mjs", e) }
}

/** 记一条调用。args 只留前 200 字，避免把大对象写进去。 */
export function auditCall({ tool, args, src = 'plugin', sessionId = '', ok = null, error = '' } = {}) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    rotateIfNeeded()
    let argText = ''
    try {
      argText = JSON.stringify(args || {}).slice(0, 200)
    } catch {
      argText = String(args).slice(0, 200)
    }
    const row = {
      ts: new Date().toISOString(),
      tool: String(tool || ''),
      args: argText,
      src,
      sessionId: String(sessionId || ''),
      ok,
      error: String(error || '').slice(0, 200),
    }
    fs.appendFileSync(FILE, JSON.stringify(row) + '\n', 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/audit.mjs", e) }
}

/** 读最近 N 条（排查用）。 */
export function tailAudit(n = 20) {
  try {
    const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n')
    return lines.slice(-n).map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return { raw: l }
      }
    })
  } catch {
    return []
  }
}

export const AUDIT_FILE = FILE
