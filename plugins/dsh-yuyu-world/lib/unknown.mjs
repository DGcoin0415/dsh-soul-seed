// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 待补命令清单（2026-12-04 master 定）
 *
 * 规矩：没确认过的命令别发；万一还是发了、被世界拒了，就统一记到
 * shared/资料/鱼世界待补命令.md，下次到那个地方再去问清楚、补上。
 * 同一条一天只记一次，别刷屏。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'im', 'shared', '资料', '鱼世界待补命令.md')

const HEADER = `# 鱼世界 · 待补命令

> 2026-12-04 master 定：不确定的命令别发；发了被拒的，统一记这儿，到地方再问、再补。
> 一行一条：时间 · 哪个命令 · 什么错 · 现场（world_now 片段）。同一个错一天只记一次。

`

export function noteUnknown(tool = '', args = {}, raw = '') {
  try {
    const now = new Date()
    const day = now.toISOString().slice(0, 10)
    const stamp = now.toISOString().slice(0, 16).replace('T', ' ')
    const argText = JSON.stringify(args || {}).slice(0, 120)
    const line = `- ${stamp} · ${tool} ${argText} · ${String(raw || '').slice(0, 160)}`
    let cur = ''
    try {
      cur = fs.readFileSync(FILE, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/unknown.mjs", e) }
    if (!cur) {
      fs.mkdirSync(path.dirname(FILE), { recursive: true })
      fs.writeFileSync(FILE, HEADER)
      cur = HEADER
    }
    const key = `${tool} ${argText}`
    if (cur.includes(day) && cur.includes(key)) return null
    fs.appendFileSync(FILE, line + '\n')
    return line
  } catch {
    return null
  }
}

export const UNKNOWN_FILE = FILE
