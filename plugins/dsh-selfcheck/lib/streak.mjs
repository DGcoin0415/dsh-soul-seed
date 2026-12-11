// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 自检失败连续性（2026-12-10 加，体检报告第 5 条）：
// 同一项连续 3 天失败 → 升级成待办，写 escalations.md，并且 7 天内不再重复升级。
// 目的：别让 path/bom 这种每天都红的项淹没真正的新问题。
import fs from 'node:fs'
import path from 'node:path'

const FILE = 'fail-streak.json'
export const ESCALATE_DAYS = 3
const MAX_KEEP_DAYS = 10
const COOLDOWN_MS = 7 * 24 * 3600 * 1000

function readState(dir) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'))
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

/**
 * 记一轮结果，返回本轮被升级的项。
 * @param {string} dir  selfcheck 目录
 * @param {Array<{target:string, ok:boolean}>} results
 * @param {string} dayKey  YYYY-MM-DD
 */
export function trackFailures(dir, results, dayKey) {
  const st = readState(dir)
  const now = Date.now()
  const escalated = []
  for (const r of results) {
    if (!r || !r.target) continue
    const k = r.target
    const e = st[k] && typeof st[k] === 'object' ? st[k] : { days: [], escalatedAt: 0 }
    e.days = Array.isArray(e.days) ? e.days : []
    if (r.ok) {
      e.days = []
    } else if (!e.days.includes(dayKey)) {
      e.days.push(dayKey)
    }
    e.days = e.days.slice(-MAX_KEEP_DAYS)
    if (!r.ok && e.days.length >= ESCALATE_DAYS && now - Number(e.escalatedAt || 0) > COOLDOWN_MS) {
      e.escalatedAt = now
      escalated.push({ target: k, days: e.days.slice() })
    }
    st[k] = e
  }
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify(st, null, 2))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/streak.mjs", e) }
  if (escalated.length) {
    const rows = escalated.map(
      (x) => `- ${dayKey} · 自检项「${x.target}」连续 ${x.days.length} 天失败（${x.days.join('、')}）· 已升级：先查根因，别再每天推一遍`,
    )
    try {
      fs.appendFileSync(path.join(dir, 'escalations.md'), rows.join('\n') + '\n')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/streak.mjs", e) }
  }
  return escalated
}
