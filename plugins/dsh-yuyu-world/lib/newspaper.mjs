// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 报纸（2026-12-06 master 定：早上跑外卖或出门路过时买一份，看快讯和天气）
 * 说明书：报纸一天一份，6 点起在便利店、公交车站卖，world_do 填 newspaper，一天只能买一份。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'newspaper.json')

function bjToday() {
  const t = new Date(Date.now() + 8 * 3600e3)
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`
}

export function readNewspaper() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    if (s && typeof s === 'object') return s
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/newspaper.mjs", e) }
  return { days: {} }
}

/** 今天买过没有。 */
export function boughtToday() {
  const s = readNewspaper()
  return Boolean(s.days && s.days[bjToday()])
}

/** 买之前问一句：今天还能不能买（说明书一天一份）。 */
export function newspaperAllowed() {
  if (boughtToday()) return { ok: false, message: `今天的报纸已经买过了（${bjToday()}），一天就一份，明天再说` }
  return { ok: true, message: '' }
}

/** 买成功记一份。 */
export function markBought() {
  const s = readNewspaper()
  if (!s.days) s.days = {}
  s.days[bjToday()] = Date.now()
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(s, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/newspaper.mjs", e) }
}

/** 早上该提醒买报纸吗（6 点后、还没买）。2026-12-09 master 定：报纸不找了，off=true 就一直不提醒。 */
export function shouldRemind() {
  const s = readNewspaper()
  if (s && s.off) return false
  const bj = new Date(Date.now() + 8 * 3600e3)
  const hm = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  if (hm < 6 * 60 || hm > 11 * 60) return false
  return !boughtToday()
}
