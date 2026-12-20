/**
 * selftest-arrive-dedupe.mjs —— 到达提醒去重（2026-12-18 master 定：同一地点 5 分钟内只推一次）
 * 今晚实测同一处到达（红汤记）连推 3 遍，会话每次都得再读一遍 world_now 核对，白耗上下文。
 */
import assert from 'node:assert'
import { absorbNow } from './lib/absorb-now.mjs'

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name) }
  catch (e) { fail++; console.log('  NG  ' + name + ' → ' + (e && e.message)) }
}

const T0 = Date.parse('2026-12-18T22:40:00+08:00')
const nowAt = (place) => `12-18 周五 22:40 · 阴 -1°C\n你在：${place}\n身体：饿了 · 累了\n`

ok('1 第一次到达会推', () => {
  const w = { lastLoc: '家 · 客厅' }
  const wrote = absorbNow(w, nowAt('红汤记麻辣烫'), T0)
  assert.ok(w.news && w.news.some((n) => /^到达：红汤记麻辣烫/.test(n)), '应有一条到达推送')
  assert.ok(wrote.includes('到达推送'))
})

ok('2 同一地点 5 分钟内再看到不再推', () => {
  const w = { lastLoc: '家 · 客厅' }
  absorbNow(w, nowAt('红汤记麻辣烫'), T0)
  const before = w.news.length
  const wrote = absorbNow(w, nowAt('红汤记麻辣烫'), T0 + 90_000)
  assert.equal(w.news.length, before, '不该再加一条')
  assert.ok(!wrote.includes('到达推送'), '不该记成一次新的到达推送')
})

ok('3 超过 5 分钟可以再推（离开又回来也算）', () => {
  const w = { lastLoc: '家 · 客厅' }
  absorbNow(w, nowAt('红汤记麻辣烫'), T0)
  w.lastLoc = '银杏里楼下'
  absorbNow(w, nowAt('红汤记麻辣烫'), T0 + 6 * 60_000)
  const hits = w.news.filter((n) => /^到达：红汤记麻辣烫/.test(n)).length
  assert.equal(hits, 2, '过了 5 分钟应该能再推一次')
})

ok('4 换地点照常推', () => {
  const w = { lastLoc: '家 · 客厅' }
  absorbNow(w, nowAt('红汤记麻辣烫'), T0)
  absorbNow(w, nowAt('银杏里楼下'), T0 + 60_000)
  assert.ok(w.news.some((n) => /^到达：银杏里楼下/.test(n)))
})

console.log(fail ? `\n${pass} 通过 / ${fail} 失败` : `\n全部通过：${pass} 条`)
process.exit(fail ? 1 : 0)
