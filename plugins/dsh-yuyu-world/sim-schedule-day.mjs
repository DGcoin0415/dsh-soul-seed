/**
 * 一整天日程模拟（2026-12-08 按新口径重写）：
 * 现在「时间不固定死」——schedule.json 只留硬点（起床 07:30、睡觉 23:00），
 * 其余交给 day-phases.json 的 7 段 + 轨道块。这里只核对结构对不对，不碰游戏。
 */
import fs from 'node:fs'
import path from 'node:path'

const HOME = process.env.USERPROFILE || 'C:\\Users\\Administrator'
const SCHED = path.join(HOME, '.dsh', 'yuyu', 'schedule.json')
const PHASES = path.join(HOME, '.dsh', 'yuyu', 'day-phases.json')

const doc = JSON.parse(fs.readFileSync(SCHED, 'utf8'))
const ph = JSON.parse(fs.readFileSync(PHASES, 'utf8'))
const at = doc.routines
  .filter((r) => r.enabled !== false && /^\d{2}:\d{2}$/.test(String(r.at || '')))
  .map((r) => ({ id: r.id, at: String(r.at), title: r.title }))
  .sort((a, b) => a.at.localeCompare(b.at))
const phases = ph.phases || []

console.log('== 硬点 ==')
for (const r of at) console.log(`${r.at}  ${r.title}`)

console.log('\n== 分段 ==')
for (const p of phases) console.log(`${p.from}-${p.to}  ${p.name}：${p.focus}`)

let bad = 0
const check = (name, ok) => {
  if (!ok) bad += 1
  console.log(`${ok ? 'OK ' : 'ERR'} ${name}`)
}

console.log('\n== 结构核对 ==')
check('起床点在 07:30', at.some((r) => /起床/.test(r.title) && r.at === '07:30'))
check('睡觉点在 23:00', at.some((r) => /睡/.test(r.title) && r.at === '23:00'))
check('分段是 7 段', phases.length === 7)
check('早饭在第一段', /早点|早饭/.test(phases[0]?.focus || ''))
check('午饭在中午段', phases.some((p) => p.id === 'noon' && /午饭/.test(p.focus)))
check('晚饭在傍晚段', phases.some((p) => p.id === 'evening' && /晚饭/.test(p.focus)))
check('下午段先钓鱼', phases.some((p) => p.id === 'afternoon' && /钓鱼/.test(p.focus)))
check('夜里段 21:30 起（22 点前到家）', phases.some((p) => p.id === 'sleep' && p.from <= '21:30'))
check('外卖优先（各段写明外卖）', phases.filter((p) => /外卖/.test(p.focus)).length >= 4)
check('零工是兜底（每段都写「没单才零工」）', phases.every((p) => !/零工/.test(p.focus) || /没单|剩的时间|转零工/.test(p.focus)))

console.log(bad === 0 ? '\n结果：全过' : `\n结果：${bad} 项有问题`)
process.exit(bad === 0 ? 0 : 1)
