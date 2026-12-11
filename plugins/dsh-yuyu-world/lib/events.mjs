// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * events.mjs —— 鱼世界的「正在发生」（活动/突发事件）记录（2026-12-04 master 定）。
 *
 * world_now 里会有一行「正在发生：……」（流浪猫、路上遇到的人、店里的热闹），
 * 只有当时在场碰得到，过了就没了。这里抓下来记进 state/events.jsonl，
 * 同一条 6 小时内只记一次，日报和复盘能带出来。
 */
import fs from 'node:fs'
import path from 'node:path'

const DEDUP_MS = 6 * 3600_000

export function recordOngoing(imDir, worldNow, now = Date.now()) {
  const m = String(worldNow || '').match(/正在发生：([^\n]+)/)
  if (!m) return null
  const text = String(m[1] || '').trim()
  if (!text || text.length < 2) return null
  const f = path.join(imDir || process.cwd(), 'state', 'events.jsonl')
  // 去重：同文本 6 小时内不重记
  try {
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-80)
    for (const line of lines) {
      try {
        const e = JSON.parse(line)
        if (String(e.text || '') === text && now - Number(e.at_ms || 0) < DEDUP_MS) return null
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/events.mjs", e) }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/events.mjs", e) }
  const rec = { at: new Date(now).toISOString(), at_ms: now, text }
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, JSON.stringify(rec) + '\n', 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/events.mjs", e) }
  return text
}

/** 读最近的几条，给日报/复盘用。 */
export function recentEvents(imDir, limit = 10) {
  const f = path.join(imDir || process.cwd(), 'state', 'events.jsonl')
  try {
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-limit)
    return lines.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch {
    return []
  }
}
