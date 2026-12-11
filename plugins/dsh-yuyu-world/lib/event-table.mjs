// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 事件表（2026-12-04 master 定）
 *
 * 说明书：地方/车上/路上/家里都会发生事，**只有当时在场的鱼碰得到**，持续中的写在「正在发生」里。
 * 这类事件没有专门「处理」动作，所以这里统一记一张表：
 *   时间 · 地点 · 事件 · 状态（在场看到 / 已消失）· 可对应什么
 * 表在 shared/ 下，memory-index 会索引 → 联想能搜到；插件各功能查它决定要不要顺路看。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'im', 'shared', '资料', '鱼世界事件表.md')

const HEADER = `# 鱼世界 · 事件表

> 2026-12-04 master 定：游戏事件只有「当时在场的鱼」碰得到，持续中的写在 world_now 的「正在发生」里；没有专门处理动作。
> 这里统一记，跟插件功能、联想都挂钩：到地方先扫一眼有没有事件可看/可等，学了新玩法补到「可对应什么」。
> 记法：时间 · 地点 · 事件 · 可对应什么。

| 时间 | 地点 | 事件 | 可对应什么 |
| --- | --- | --- | --- |
`

/** 把 world_now 里「正在发生：…」记进表；同一条一天只记一次 */
export function noteEventTable(place = '', worldNowText = '') {
  try {
    const m = String(worldNowText || '').match(/正在发生[：:]\s*([^\n]+)/)
    if (!m) return null
    const raw = m[1].trim()
    if (!raw) return null
    const day = new Date().toISOString().slice(0, 10)
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
    let cur = ''
    try {
      cur = fs.readFileSync(FILE, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/event-table.mjs", e) }
    if (!cur) {
      fs.mkdirSync(path.dirname(FILE), { recursive: true })
      fs.writeFileSync(FILE, HEADER)
      cur = HEADER
    }
    if (cur.includes(day.slice(5)) && cur.includes(raw.slice(0, 20))) return null // 同一条一天一次
    const row = `| ${stamp} | ${String(place || '—').slice(0, 30)} | ${raw.slice(0, 120)} | 看/等/顺路；到地方先扫一眼 |`
    fs.appendFileSync(FILE, row + '\n')
    return row
  } catch {
    return null
  }
}

export const EVENT_FILE = FILE
