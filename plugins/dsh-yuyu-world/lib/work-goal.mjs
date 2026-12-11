/**
 * 鱼世界 · 「去上班」目标（2026-12-09 加）
 *
 * 为什么单独存一个文件：原来目标写在 wake.json 的 workGoal 里，可是同一拍里
 * wake-tick 先读了一份 wake、auto-job 又读了另一份写回 workGoal，然后 wake-tick
 * 拿自己那份**旧的**存回去 —— 目标就被覆盖没了。日志里 14:34 到 14:44 连着
 * 挑了七八次零工、每次都发 world_go 撞「已经在去…的路上」，就是这么来的。
 *
 * 目标单独落盘，谁覆盖 wake.json 都影响不到它。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function goalFile(yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(yuyuDir, 'work-goal.json')
}

/** 读当前目标；超过 maxAgeMs 的当作过期（人早到了/早该到了）。 */
export function readWorkGoal(yuyuDir, now = Date.now(), maxAgeMs = 40 * 60_000) {
  try {
    const g = JSON.parse(fs.readFileSync(goalFile(yuyuDir), 'utf8'))
    if (!g || !g.place) return null
    if (now - Number(g.at || 0) > maxAgeMs) return null
    return g
  } catch {
    return null
  }
}

export function writeWorkGoal(yuyuDir, goal, now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(goalFile(yuyuDir)), { recursive: true })
    fs.writeFileSync(goalFile(yuyuDir), JSON.stringify({ ...goal, at: now }), 'utf8')
    return true
  } catch {
    return false
  }
}

export function clearWorkGoal(yuyuDir) {
  try {
    fs.unlinkSync(goalFile(yuyuDir))
    return true
  } catch {
    return false
  }
}

export default { goalFile, readWorkGoal, writeWorkGoal, clearWorkGoal }
