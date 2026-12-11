/**
 * 插件派的活落到 任务.md（2026-12-06 master 定：断点 3——要办的事不能只留在唤醒 news 里）。
 * 同一天同一条只写一次，别把任务清单刷爆。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function bjDateStr() {
  const t = new Date(Date.now() + 8 * 3600e3)
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}

/** 把「今天要办的一趟活」写进 任务.md 待办区；已有同样一行就跳过。返回 true 表示新写入。 */
export function appendTaskNote(text) {
  const body = String(text || '').trim()
  if (!body) return false
  try {
    const file = path.join(os.homedir(), '.dsh', 'im', '任务.md')
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const line = `- 〔待办〕[${bjDateStr()}] 插件派的活：${body}`
    const head = line.slice(0, 40)
    if (old.split('\n').some((l) => l.trim().startsWith(head))) return false
    fs.appendFileSync(file, (old.endsWith('\n') || !old ? '' : '\n') + line + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}
