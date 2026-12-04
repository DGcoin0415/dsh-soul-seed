/**
 * 鱼世界 · 事件记录（2026-12-04 master 定）
 *
 * 限速开始/结束、额度耗尽、叫醒没人接、连续没动作——这些以前只在日志里过一眼，
 * 事后没法统计。这里统一写 state/incidents.jsonl，一行一个事件。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'incidents.jsonl')

export function noteIncident(kind, detail = '', extra = {}) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.appendFileSync(
      FILE,
      JSON.stringify({ ts: new Date().toISOString(), kind: String(kind), detail: String(detail).slice(0, 300), ...extra }) + '\n',
    )
  } catch {
    /* 记事件失败不影响业务 */
  }
}

export function recentIncidents(n = 10) {
  try {
    const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean)
    return lines.slice(-n).map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export const INCIDENT_FILE = FILE
