// 2026-12-17 master 定：鱼世界插件内部「没发出去」的拦截统一计数
// （地点 id 闸 / 15 秒重复丢 / 重复出行 / 刚失败过跳过 / 目的锁），写到 state/intercept-counts.json。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'intercept-counts.json')

export function countIntercept(kind) {
  try {
    let db = {}
    if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
    db[day] = db[day] || {}
    const k = String(kind || 'unknown')
    db[day][k] = (db[day][k] || 0) + 1
    fs.writeFileSync(FILE, JSON.stringify(db, null, 2), 'utf8')
  } catch {}
}
