// 鱼世界记忆行（2026-12-07 从 index.js 拆出）
import fs from 'node:fs'
import path from 'node:path'

export function createMemoryLine({ workspaceDir, silent }) {
  function writeWorldMemoryLine(text, place = '') {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    if (!t) return
    const f = path.join(workspaceDir, 'shared', '记忆', '鱼世界.md')
    const line = `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${place ? `[${place}] ` : ''}${t.slice(0, 140)}`
    try {
      const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
      if (old.includes(t.slice(0, 40))) return
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.appendFileSync(f, line + '\n', 'utf8')
    } catch (e) { silent('index.js', e) }
  }
  return writeWorldMemoryLine
}
