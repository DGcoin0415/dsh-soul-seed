// 自测：出错当场修（2026-12-11 master 定：不是换下一件，是看哪错了当场改）
import assert from 'node:assert'
import { parseUnknownCandidates } from './lib/err-repair.mjs'

let pass = 0
let fail = 0
function t(name, fn) {
  try { fn(); pass++; console.log(`✓ ${name}`) } catch (e) { fail++; console.log(`✗ ${name} —— ${e?.message || e}`) }
}

const REAL = '鱼的世界工具执行失败：[E_UNKNOWN] 没有 id 叫「casa」的地点。你是不是想找：街角咖啡 cafe-corner、地铁大学城站 sub-campus、大学城站 st-campus、青禾超市 campus-mart —— 现在 09:42 · 在东操场'

t('从真实报错里抠出候选 id', () => {
  const c = parseUnknownCandidates(REAL)
  assert.deepEqual(c, ['cafe-corner', 'sub-campus', 'st-campus', 'campus-mart'])
})

t('只认 slug，不把中文名当 id', () => {
  const c = parseUnknownCandidates(REAL)
  assert.ok(!c.some((x) => /[\u4e00-\u9fa5]/.test(x)), '候选里不该有中文')
})

t('不是 E_UNKNOWN 的消息不抠', () => {
  assert.deepEqual(parseUnknownCandidates('鱼的世界工具执行失败：[E_RULE] 路上换不了衣服'), [])
})

t('E_UNKNOWN 但没给候选：返回空', () => {
  assert.deepEqual(parseUnknownCandidates('[E_UNKNOWN] 没有 id 叫「xx」的地点。'), [])
})

t('候选去重', () => {
  const c = parseUnknownCandidates('[E_UNKNOWN] 你是不是想找：a-home a-home b-place')
  assert.deepEqual(c, ['a-home', 'b-place'])
})

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
