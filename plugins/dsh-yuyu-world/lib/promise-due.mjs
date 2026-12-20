// 把「答应的事」并进唤醒（2026-12-04 master 定）：不用靠模型记着跑 promise.mjs due。
// 读 im/promises.jsonl（跟脚本同一份格式），今天到点的返回出来，交给唤醒塞进 news。
// 2026-12-10 修（忘性大：说了不做）：原版只返回 day===today 的，跨天没办的永远沉底。
// 现在两类都返回——①今天到点的；②跨天没办的升级成【逾期N天】，要求当场三选一（办/改期/取消）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 2026-12-10 修：数据在 ~/.dsh/yuyu/promises.jsonl（promise.mjs 和 handover.mjs 都读这份），
// 原来这里读 im/promises.jsonl——文件根本不存在，【答应的事】注入一直是空的。
const promiseFile = (imDir) => {
  const p = path.join(os.homedir(), '.dsh', 'yuyu', 'promises.jsonl')
  if (fs.existsSync(p)) return p
  return path.join(imDir, 'promises.jsonl')
}

const bjNow = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}
const bjDate = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}
const dayGap = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000))

/** 纯函数：给一批承诺行 + 当前时间，算今天该提醒的（自测直接调它，不碰磁盘）。 */
export function dueFromRows(rows, { now = bjNow(), today = bjDate() } = {}) {
  const overdue = []
  const due = []
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r.done) continue
    const dueStr = String(r.due || '')
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(dueStr)
    const isFutureDate = isDate && dueStr > today
    // 2026-12-13 修（master 抓「怎么还在」）：due 可能是日期（2026-12-16）也可能是时间（18:00）。
    // 原来一律拿 now（"21:13"）比，字符串比较下 "2026-12-16" < "21:13" 恒成立，
    // 于是三天后的承诺被当成「到点」天天催。日期跟今天比，时间才跟 now 比。
    const dueArrived = !dueStr || (isDate ? dueStr <= today : dueStr <= now)
    if (r.day && r.day < today && !isFutureDate) {
      // 跨天没办：按 day 算逾期天数（due 是「明天」这类自然语言的也算）
      const n = dayGap(r.day, today)
      overdue.push({
        id: r.id,
        overdue: n,
        text: `【逾期${n}天】${r.who} — ${r.what}${r.place ? ` @${r.place}` : ''}（原约 ${r.due || r.day}）→ 今天必须处置：办 / 改期 / 取消，三选一，不许再放着`,
      })
    } else if (r.day === today && dueArrived) {
      due.push({
        id: r.id,
        text: `该办了：${r.who} — ${r.what}${r.due ? `（约的 ${r.due}）` : ''}${r.place ? ` @${r.place}` : ''}`,
      })
    }
  }
  // 逾期久的排前面，先看见
  overdue.sort((a, b) => b.overdue - a.overdue)
  return [...overdue, ...due]
}

export function duePromises(imDir) {
  const file = promiseFile(imDir)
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
  return dueFromRows(rows)
}
