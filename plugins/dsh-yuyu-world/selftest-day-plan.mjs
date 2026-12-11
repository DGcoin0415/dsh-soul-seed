// 自测：每日大致日程（2026-12-11 master 定：外卖 6 单 > 零工 4 班 > 其余随便）
import assert from 'node:assert'
import {
  buildDayPlan, ensureDayPlan, readDayPlan, currentBlock, nextBlock, dayPlanLine,
  ORDER_TARGET, WORK_TARGET, dayPlanFile,
} from './lib/day-plan.mjs'

let pass = 0
let fail = 0
function t(name, fn) {
  try { fn(); pass++; console.log(`✓ ${name}`) } catch (e) { fail++; console.log(`✗ ${name} —— ${e?.message || e}`) }
}

const NOW = Date.parse('2026-12-11T09:20:00+08:00')

t('目标写死：外卖 6 单、零工 4 班', () => {
  assert.equal(ORDER_TARGET, 6)
  assert.equal(WORK_TARGET, 4)
})

t('生成三段外卖窗口', () => {
  const p = buildDayPlan(NOW)
  const orders = p.blocks.filter((b) => b.kind === 'order')
  assert.equal(orders.length, 3, '应有早/午/晚三段')
  assert.deepEqual(orders.map((b) => b.fromText), ['08:00', '11:00', '17:00'])
})

t('块按时间递增、不重叠', () => {
  const p = buildDayPlan(NOW)
  for (let i = 1; i < p.blocks.length; i++) {
    assert.ok(p.blocks[i].from >= p.blocks[i - 1].to, `第 ${i} 块跟上一块重叠`)
  }
})

t('09:20 落在早段外卖窗口', () => {
  const p = buildDayPlan(NOW)
  const cur = currentBlock(p, NOW)
  assert.equal(cur.kind, 'order')
  assert.match(cur.text, /早段/)
})

t('下一块是 10:30 的空档零工', () => {
  const p = buildDayPlan(NOW)
  const nxt = nextBlock(p, NOW)
  assert.equal(nxt.fromText, '10:30')
  assert.equal(nxt.kind, 'work')
})

t('注入行带目标、现在、下一块', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW)
  assert.match(line, /外卖目标 6 单/)
  assert.match(line, /零工 4 班/)
  assert.match(line, /现在（08:00–10:30）/)
  assert.match(line, /下一块 10:30/)
})

t('带进度时不编数：全没做就是 0/6', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, { orderLeft: 6, workLeft: 4 })
  assert.match(line, /外卖 0\/6/)
  assert.match(line, /零工 0\/4/)
})

t('完成 2 单 1 班时显示 2/6、1/4', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, { orderLeft: 4, workLeft: 3 })
  assert.match(line, /外卖 2\/6/)
  assert.match(line, /零工 1\/4/)
})

t('电量够四成：提示能去海边钓鱼', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 76)
  assert.match(line, /电量 76%/)
  assert.match(line, /够去海边钓鱼/)
})

t('电量不到四成：提示别跑海边', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 30)
  assert.match(line, /不到四成/)
  assert.match(line, /菜园/)
})

t('电量太低：先充电别出远门', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 12)
  assert.match(line, /先就近插上充/)
})

t('收尾块写清菜园/钓鱼按电量排时间', () => {
  const p = buildDayPlan(NOW)
  const tail = p.blocks.find((b) => b.to === 22 * 60)
  assert.match(tail.text, /菜园/)
  assert.match(tail.text, /钓鱼/)
  assert.match(tail.text, /40%/)
})

t('ensureDayPlan 当天缓存不重生成', () => {
  const dir = dayPlanFile().replace(/day-plan\.json$/, '') + '__selftest'
  const a = ensureDayPlan(NOW, dir)
  const b = ensureDayPlan(NOW + 60_000, dir)
  assert.equal(a.generatedAt, b.generatedAt, '同一天不该重生成')
  assert.equal(readDayPlan(NOW, dir).date, a.date)
  try { require('node:fs').unlinkSync(dayPlanFile(dir)) } catch {}
})

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
