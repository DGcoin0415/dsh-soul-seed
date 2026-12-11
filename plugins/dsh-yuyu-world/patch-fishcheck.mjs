import fs from 'node:fs'

const p = 'lib/wake-tick.mjs'
let s = fs.readFileSync(p, 'utf8')
const anchor = '    // 2026-12-06 master 定（说明书同步）：两天一次、放半夜 03:00–05:00。'
const block = [
  '    // 2026-12-06 master 定：钓鱼巡检只在真钓鱼时开——按「在做：」自动开关，收竿就关。',
  '    try {',
  "      const sf = path.join(yuyuDir, 'schedule.json')",
  "      const sch = JSON.parse(fs.readFileSync(sf, 'utf8'))",
  "      const fc = (sch.routines || []).find((r) => r.id === 'fish-check')",
  '      if (fc) {',
  "        const fishing = /在做：钓鱼/.test(String(wake.lastNowText || ''))",
  "        if (fishing && !fc.enabled) { fc.enabled = true; fs.writeFileSync(sf, JSON.stringify(sch, null, 2), 'utf8'); log('开始钓鱼，开钓鱼巡检') }",
  "        else if (!fishing && fc.enabled) { fc.enabled = false; fs.writeFileSync(sf, JSON.stringify(sch, null, 2), 'utf8'); log('收竿了，关钓鱼巡检') }",
  '      }',
  "    } catch (eFc) { silent('wake-tick/fish-check', eFc) }",
  '',
].join('\n')

if (s.includes('钓鱼巡检只在真钓鱼时开')) {
  console.log('已存在')
} else if (s.includes(anchor)) {
  s = s.replace(anchor, block + anchor)
  fs.writeFileSync(p, s, 'utf8')
  console.log('已插入自动开关')
} else {
  console.log('锚点没对上')
}
