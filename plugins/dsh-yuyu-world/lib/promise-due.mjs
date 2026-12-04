// 把「答应的事」并进唤醒（2026-12-04 master 定）：不用靠模型记着跑 promise.mjs due。
// 读 im/promises.jsonl（跟脚本同一份格式），今天到点的返回出来，交给唤醒塞进 news。
import fs from 'node:fs'
import path from 'node:path'

const bjNow = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}
const bjDate = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function duePromises(imDir) {
  const file = path.join(imDir, 'promises.jsonl')
  let rows = []
  try {
    rows = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
  const now = bjNow()
  const today = bjDate()
  return rows
    .filter((r) => !r.done && r.day === today && (!r.due || r.due <= now))
    .map((r) => ({
      id: r.id,
      text: `该办了：${r.who} — ${r.what}${r.due ? `（约的 ${r.due}）` : ''}${r.place ? ` @${r.place}` : ''}`,
    }))
}
