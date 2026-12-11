/**
 * 顺序轨道模拟（2026-12-07 master 定）：
 * 时间不固定死，按「做完就下一个」拼；一天里干活外卖优先；没电先插电再就近打工。
 * 只读 track-blocks.json，调 composeBlocks，不碰游戏。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadBlocks, composeBlocks, parseWindows } from './lib/track-blocks.mjs'

const HOME = process.env.USERPROFILE || 'C:\\Users\\Administrator'
const FILE = path.join(HOME, '.dsh', 'yuyu', 'track-blocks.json')
const blocks = loadBlocks(FILE)

const toMin = (s) => {
  const [h, m] = s.split(':').map(Number)
  return h * 60 + m
}
const label = (b) => ({ garden: '菜园', 'order-check': '看单', delivery: '外卖', work: '零工', fish: '钓鱼', seafood: '卖鱼', home: '回家', 'eat-canteen': '吃饭' }[b.id] || b.id)

const slots = ['08:20', '09:30', '12:30', '14:00', '15:40', '18:10', '19:50', '21:00']
let bad = 0
console.log('== 各时点拼出来的顺序（做完一站就划掉，接着拼下一站）==')
for (const at of slots) {
  const nowMin = toMin(at)
  const done = []
  const order = []
  for (let i = 0; i < 6; i += 1) {
    const list = composeBlocks(blocks, { nowMin, doneToday: done })
    if (!list.length) break
    // 模拟「做完就下一个」：取第一个，记下，继续拼
    const pick = list[0]
    order.push(label(pick))
    done.push(pick.id)
  }
  const line = order.join(' → ')
  console.log(`${at}  ${line}`)

  // 外卖优先：只要同一时点里同时有外卖和零工，外卖必须排在零工前
  if (order.includes('外卖') && order.includes('零工')) {
    const ok = order.indexOf('外卖') < order.indexOf('零工')
    if (!ok) bad += 1
    console.log(`   ${ok ? 'OK ' : 'ERR'} 外卖在零工前`)
  }
}

console.log('\n== 数据核对 ==')
const byId = Object.fromEntries(blocks.map((b) => [b.id, b]))
const checks = [
  ['外卖优先级高于零工', byId.delivery.priority > byId.work.priority],
  ['零工备注写了先插电', /充电/.test(byId.work.note)],
  ['外卖覆盖三个贴单窗口', (parseWindows(byId.delivery.window) || []).length >= 3],
  ['早上菜园压过外卖', byId.garden.priority > byId.delivery.priority],
  ['看单在送外卖之前', byId['order-check'].priority > byId.delivery.priority],
]
for (const [name, ok] of checks) {
  if (!ok) bad += 1
  console.log(`${ok ? 'OK ' : 'ERR'} ${name}`)
}

console.log(`\n结果：${bad === 0 ? '全过' : `${bad} 项有问题`}`)
process.exit(bad === 0 ? 0 : 1)
