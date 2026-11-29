/**
 * dsh-slim-context · 归档：被裁掉的原消息按天追加进 jsonl，一条不丢。
 * 文件：<archiveDir>/dropped-YYYYMMDD.jsonl
 * 每行：{ ts, sessionId, seq, reason, message }
 */
import fs from 'node:fs'
import path from 'node:path'

export function dropFileName(dir, date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return path.join(dir, `dropped-${y}${m}${d}.jsonl`)
}

function nowIso() {
  return new Date().toISOString()
}

/**
 * 追加归档。写失败重试一次，再失败抛错（调用方只记日志，不阻断请求）。
 * @param {{dir:string, sessionId:string, entries:Array<{seq:number, reason?:string, message:object}>}} input
 * @returns {{file:string, count:number}}
 */
export function appendDropped({ dir, sessionId, entries }) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) return { file: '', count: 0 }
  const file = dropFileName(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const ts = nowIso()
  const payload = list.map(entry => JSON.stringify({
    ts,
    sessionId: String(sessionId ?? 'unknown'),
    seq: entry.seq,
    reason: entry.reason || '',
    message: entry.message,
  }) + '\n').join('')
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.appendFileSync(file, payload, 'utf8')
      return { file, count: list.length }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}
