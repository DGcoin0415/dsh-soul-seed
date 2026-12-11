// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 刮刮乐额度（2026-12-06 master 定：想起来就去，一周挑三天、每天最多 3 张）。
 * 状态落盘 state/scratch.json：{ days: { 'YYYY-MM-DD': N } }
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'scratch.json')

function bjToday() {
  const t = new Date(Date.now() + 8 * 3600e3)
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    if (s && typeof s === 'object' && s.days && typeof s.days === 'object') return s
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/scratch-limit.mjs", e) }
  return { days: {} }
}

function saveState(s) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(s, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/scratch-limit.mjs", e) }
}

/** 这一周（周一起算）已经有几天买过；含今天。 */
function weekDays(s, today) {
  const t = new Date(today + 'T00:00:00+08:00')
  const dow = (t.getDay() + 6) % 7 // 周一=0
  const start = new Date(t.getTime() - dow * 86400e3)
  const days = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(start.getTime() + i * 86400e3)
    days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
  }
  return days.filter((d) => Number(s.days[d] || 0) > 0)
}

/** 买之前问一句：能不能买。返回 {ok, message}。 */
export function scratchAllowed() {
  const today = bjToday()
  const s = readState()
  const todayN = Number(s.days[today] || 0)
  if (todayN >= 3) return { ok: false, message: `今天已经刮了 ${todayN} 张，一天最多 3 张，明天再说` }
  const used = weekDays(s, today)
  if (!used.includes(today) && used.length >= 3) {
    return { ok: false, message: `这周已经刮过 ${used.length} 天了（${used.join('、')}），一周只挑三天` }
  }
  return { ok: true, message: '' }
}

/** 买成功之后记一张。 */
export function scratchRecord(n = 1) {
  const today = bjToday()
  const s = readState()
  s.days[today] = Number(s.days[today] || 0) + Math.max(1, n)
  saveState(s)
}
