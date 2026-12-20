// 自测：每日大致日程（2026-12-11 master 定：外卖 6 单 > 零工 4 班 > 其余随便）
import assert from 'node:assert'
import {
  buildDayPlan, ensureDayPlan, readDayPlan, currentBlock, nextBlock, dayPlanLine, deliveryNow,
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

t('生成四段日程：早上/中午/下午/晚上', () => {
  const p = buildDayPlan(NOW)
  assert.deepEqual(p.blocks.map((b) => b.kind), ['morning', 'noon', 'afternoon', 'evening'])
  assert.deepEqual(p.blocks.map((b) => b.fromText), ['07:30', '11:00', '14:00', '18:00'])
})

t('块按时间递增、不重叠', () => {
  const p = buildDayPlan(NOW)
  for (let i = 1; i < p.blocks.length; i++) {
    assert.ok(p.blocks[i].from >= p.blocks[i - 1].to, `第 ${i} 块跟上一块重叠`)
  }
})

t('09:20 落在早段（早上）', () => {
  const p = buildDayPlan(NOW)
  const cur = currentBlock(p, NOW)
  assert.equal(cur.kind, 'morning')
  assert.match(cur.text, /菜园/)
})

t('下一块是 11:00 的中午', () => {
  const p = buildDayPlan(NOW)
  const nxt = nextBlock(p, NOW)
  assert.equal(nxt.fromText, '11:00')
  assert.equal(nxt.kind, 'noon')
})

t('注入行带目标、现在、下一块', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW)
  assert.match(line, /外卖目标 6 单/)
  assert.match(line, /零工 4 班/)
  assert.match(line, /现在 09:20 在早餐贴单时段/)
  assert.match(line, /下一块 11:00/)
  // 2026-12-19 master 定：贴单截止后没单，别再叫去贴单店——现在钟点直接写清在不在窗口
  assert.match(deliveryNow(new Date('2026-12-19T13:05:00+08:00').getTime()).text, /不在贴单时段.*别去贴单店/)
  assert.match(deliveryNow(new Date('2026-12-19T12:20:00+08:00').getTime()).text, /午饭.*13:00 截止/)
  assert.match(deliveryNow(new Date('2026-12-19T12:20:00+08:00').getTime()).text, /在午饭贴单时段/)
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

t('电量够六成：提示能去海边钓鱼', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 76)
  assert.match(line, /电量 76%/)
  assert.match(line, /够去海边钓鱼/)
})

t('电量不到六成：提示先就近插电 + 就近打工、别跑海边', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 45)
  assert.match(line, /不到六成/)
  assert.match(line, /插电/)
  assert.match(line, /就近打工/)
})

t('电量太低：先充电别出远门', () => {
  const p = buildDayPlan(NOW)
  const line = dayPlanLine(p, NOW, null, 12)
  assert.match(line, /先就近插上充/)
})

t('下午块写清电不到六成就近插电、就近打工、尽可能充满', () => {
  const p = buildDayPlan(NOW)
  const pm = p.blocks.find((b) => b.kind === 'afternoon')
  assert.match(pm.text, /电不到六成/)
  assert.match(pm.text, /就近插电/)
  assert.match(pm.text, /就近打工/)
  assert.match(pm.text, /尽可能充满/)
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
