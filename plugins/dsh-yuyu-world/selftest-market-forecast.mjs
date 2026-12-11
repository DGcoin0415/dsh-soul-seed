// 自测：收盘写次日预判、开盘对账（2026-12-11 master 定）
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeForecast, checkForecast, judgeNews } from './lib/market.mjs'

let pass = 0
let fail = 0
function t(name, fn) {
  try { fn(); pass++; console.log(`✓ ${name}`) } catch (e) { fail++; console.log(`✗ ${name} —— ${e?.message || e}`) }
}

const dir = path.join(os.tmpdir(), `mkt-selftest-${process.pid}`)
fs.mkdirSync(dir, { recursive: true })

t('偏空快讯 → 看跌', () => {
  const r = writeForecast(dir, '2026-12-10', [
    { code: '600647', name: '松园置业', bias: '偏空', why: '支出增加，盈利受压' },
  ], { index: { price: 1017, change: -2.5 } })
  assert.match(r, /松园置业看跌/)
})

t('偏多快讯 → 看涨', () => {
  const r = writeForecast(dir, '2026-12-10', [
    { code: '600212', name: '潮汐商业', bias: '偏多', why: '生鲜补齐' },
  ], { index: { price: 1017, change: -2.5 } })
  assert.match(r, /潮汐商业看涨/)
})

t('没有快讯：明确说不给方向', () => {
  const r = writeForecast(dir, '2026-12-09', [], { index: { price: 1000, change: 0 } })
  assert.match(r, /没有快讯/)
})

t('对账：昨天看跌、今天实际跌 → 对', () => {
  fs.writeFileSync(path.join(dir, 'market-2026-12-10.csv'),
    'time,phase,code,name,price,change\n14:55,closed,600647,松园置业,6.00,-3\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'stock-forecast-2026-12-10.json'), JSON.stringify({
    day: '2026-12-10', items: [{ code: '600647', name: '松园置业', view: '看跌', why: 'x' }],
  }), 'utf8')
  const r = checkForecast(dir, '2026-12-11', { stocks: [{ id: '600647', price: 5.7 }] })
  assert.match(r, /松园置业看跌→实际跌/)
  assert.match(r, /对/)
})

t('对账：昨天看涨、今天实际跌 → 错', () => {
  fs.writeFileSync(path.join(dir, 'stock-forecast-2026-12-10.json'), JSON.stringify({
    day: '2026-12-10', items: [{ code: '600647', name: '松园置业', view: '看涨', why: 'x' }],
  }), 'utf8')
  const r = checkForecast(dir, '2026-12-11', { stocks: [{ id: '600647', price: 5.7 }] })
  assert.match(r, /错/)
})

t('没有昨天的预判：不输出', () => {
  const d2 = path.join(os.tmpdir(), `mkt-selftest-empty-${process.pid}`)
  fs.mkdirSync(d2, { recursive: true })
  assert.equal(checkForecast(d2, '2026-12-11', { stocks: [] }), '')
})

t('judgeNews 认偏空词', () => {
  assert.equal(judgeNews('业主投诉交房延期，将按合同补偿'), '偏空')
})

try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
