// 决策/选择自动记录（2026-12-12 master 定：记录我的所有选择，不只一次）
// 每个 world_go / world_do / world_update 都写一条到 ~/.dsh/im/state/decide-log.jsonl，
// 这样「我当时选了啥」有全量流水；理由用 node decide-log.mjs add --why 补。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'decide-log.jsonl')

export function appendDecision(rec = {}) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    const d = new Date(Date.now() + 8 * 3600e3)
    const at = d.toISOString().slice(0, 16).replace('T', ' ')
    const row = {
      at,
      what: String(rec.what || ''),
      choose: String(rec.choose || ''),
      why: String(rec.why || ''),
      result: String(rec.result || ''),
      status: String(rec.status || 'auto'),
      code: String(rec.code || ''),
      src: String(rec.src || 'auto'),
    }
    fs.appendFileSync(FILE, JSON.stringify(row) + '\n')
    return true
  } catch {
    return false
  }
}

export { FILE as DECIDE_LOG_FILE }
