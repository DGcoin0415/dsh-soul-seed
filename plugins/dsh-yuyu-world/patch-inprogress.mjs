import fs from 'node:fs'

const p = 'index.js'
let s = fs.readFileSync(p, 'utf8')
const startMark = "  if (toolName === 'world_go' || toolName === 'world_do' || toolName === 'world_update') {"
const endMark = '  // 2026-12-05 master 定：穿衣这块不再加新限制'
const start = s.indexOf(startMark)
const end = s.indexOf(endMark)
if (start < 0 || end < 0 || end < start) {
  console.log('定位失败', start, end)
  process.exit(1)
}
const neu = [
  '  // 2026-12-06 抽出 lib/inprogress.mjs（纯函数，sim-suite 能直接测）：',
  '  // 洗澡、上班、钓鱼、在路上这种不能中途停的，一律不发。',
  '  {',
  '    const wNow = readWake()',
  "    const r = busyBlock({ nowText: String(wNow.lastNowText || ''), toolName, id: String((argumentsObj && argumentsObj.id) || ''), lastNowAt: wNow.lastNowAt, now: Date.now() })",
  '    if (r.blocked) throw new Error(r.message)',
  '  }',
  '',
].join('\n')
s = s.slice(0, start) + neu + s.slice(end)
if (!s.includes("from './lib/inprogress.mjs'")) {
  s = s.replace("import { makeInventory } from './lib/inventory.mjs'", "import { makeInventory } from './lib/inventory.mjs'\nimport { busyBlock } from './lib/inprogress.mjs'")
}
fs.writeFileSync(p, s, 'utf8')
console.log('替换完成; busyBlock 引用', (s.match(/busyBlock/g) || []).length)
