// 自测：结构化状态快照（2026-12-11）
import assert from 'node:assert'
import { parseSnapshot, whereNow, parseDoing, travelTo, parseFeel, textOf, snapshotAgeMs, saveSnapshot, readSnapshot, stateFile } from './lib/world-state.mjs'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

let pass = 0, fail = 0
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log('✗', name, String(e.message).slice(0, 120)); } }

const NOW_TEXT = [
  '你在：家 · 客厅',
  '身体：饿了 · 很累',
  '体感：正合适（外面 -2°C）',
  '电动车：停在楼下（电还有 25%，在充电）',
  '在做：睡觉',
].join('\n')

t('解析地点', () => assert.equal(parseSnapshot(NOW_TEXT).place, '家 · 客厅'))
t('解析电量（电还有 25%）', () => assert.equal(parseSnapshot(NOW_TEXT).battery, 25))
t('解析车（楼下 25% 充电）', () => {
  const b = parseSnapshot(NOW_TEXT).bike
  assert.equal(b.at, '楼下'); assert.equal(b.pct, 25); assert.equal(b.charging, true)
})
t('解析在做', () => {
  const d = parseSnapshot(NOW_TEXT).doing
  assert.equal(d.name, '睡觉'); assert.equal(d.kind, 'sleep')
})
t('班活带结束时间', () => {
  const d = parseDoing('在做：在青禾超市打零工（21:18–22:18）')
  assert.equal(d.kind, 'work'); assert.equal(d.endsAt, 22 * 60 + 18)
})
t('在途识别', () => {
  const s = parseSnapshot('你在：青屿大学二食堂\n在做：在去银杏里的路上\n')
  assert.equal(s.travelTo, '银杏里')
  assert.deepEqual(whereNow(s), { place: '银杏里', traveling: true })
})
t('不在途时 whereNow 就是所在地', () => {
  assert.deepEqual(whereNow(parseSnapshot(NOW_TEXT)), { place: '家 · 客厅', traveling: false })
})
t('体感冷热', () => {
  const f = parseFeel('体感：正合适（外面 -2°C）')
  assert.equal(f.hot, false)
  assert.equal(parseFeel('体感：有点热（屋里 22°C）').hot, true)
})
t('回执文本归一', () => {
  assert.equal(textOf('abc'), 'abc')
  assert.equal(textOf({ text: 'x' }), 'x')
  assert.equal(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
})
t('落盘+读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'))
  process.env.DSH_YUYU_HOME = dir
  const snap = parseSnapshot(NOW_TEXT, Date.now() - 5000)
  assert.ok(saveSnapshot(snap, stateFile()))
  const back = readSnapshot(stateFile())
  assert.equal(back.place, '家 · 客厅')
  assert.ok(snapshotAgeMs(back) >= 4000)
  fs.rmSync(dir, { recursive: true, force: true })
  delete process.env.DSH_YUYU_HOME
})
t('没有快照时 age=Infinity', () => assert.equal(snapshotAgeMs(null), Infinity))
t('空文本不产生快照', () => assert.equal(parseSnapshot('').place, ''))

console.log(`${pass}/${pass + fail} 通过`)
if (fail) process.exit(1)
