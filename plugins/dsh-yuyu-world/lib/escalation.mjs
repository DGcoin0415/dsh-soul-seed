/**
 * 升级给会话（escalation，2026-12-20 补）：鱼世界「拿不准 / 被拦 / 两套口径冲突 / 未知 id / 要 master 拍板」时
 * 落一条记录，等会话来决策，不自己瞎猜。
 * 纯本地：追加写 <yuyuDir>/state/escalation.jsonl；去重（同 kind+detail 1 小时内只记一次）；写失败不抛。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function escalationFile(yuyuDir) {
  return path.join(yuyuDir || path.join(os.homedir(), '.dsh', 'yuyu'), 'state', 'escalation.jsonl')
}

export function escalate({ yuyuDir, kind = 'unknown', detail = '', options = [], now = Date.now() } = {}) {
  const rec = { at: Number(now), kind: String(kind), detail: String(detail).slice(0, 500), options: Array.isArray(options) ? options.slice(0, 5) : [], status: 'pending' }
  const file = escalationFile(yuyuDir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let last = null
    try {
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
      for (let i = lines.length - 1; i >= 0 && i >= lines.length - 20; i--) {
        try { const r = JSON.parse(lines[i]); if (r && r.kind === rec.kind && r.detail === rec.detail) { last = r; break } } catch {}
      }
    } catch {}
    if (last && rec.at - Number(last.at || 0) < 3600e3) return { recorded: false, dup: true, rec: last }
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8')
    return { recorded: true, dup: false, rec }
  } catch (e) {
    return { recorded: false, dup: false, error: String(e && e.message || e), rec }
  }
}
