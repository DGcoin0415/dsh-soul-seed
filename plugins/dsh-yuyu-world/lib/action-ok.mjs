/**
 * 动作成功台账（2026-12-12 master 定）：世界收下的动作，把「怎么发成的」记下来。
 * 下次同一个动作报错，先查这里——照着上次成功的形状发，不再从头猜。
 */
import fs from 'node:fs'
import path from 'node:path'

const DIR = 'C:/Users/Administrator/.dsh/yuyu'
const FILE = path.join(DIR, 'action-ok.jsonl')

export function recordOk(toolName, args) {
  try {
    if (!/^world_(do|go|update)$/.test(String(toolName || ''))) return
    const line = JSON.stringify({ at: Date.now(), tool: toolName, args: args || {} })
    fs.appendFileSync(FILE, line + '\n', 'utf8')
  } catch {}
}

export function hintFor(toolName, args) {
  try {
    const id = String((args && (args.id || args.place)) || '')
    if (!id) return null
    if (!fs.existsSync(FILE)) return null
    const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).slice(-400)
    for (let i = lines.length - 1; i >= 0; i--) {
      const o = JSON.parse(lines[i])
      if (!o || o.tool !== toolName || !o.args) continue
      const oid = String(o.args.id || o.args.place || '')
      if (oid === id) return JSON.stringify(o.args).slice(0, 120)
    }
    return null
  } catch { return null }
}
