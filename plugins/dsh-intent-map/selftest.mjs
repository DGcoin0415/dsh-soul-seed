// 最小自检：node selftest.mjs
// 覆盖：命中 / 多条命中 / 查不到 / 表文件缺失 / 坏 JSON / health
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lookup, health, loadTable, tablePath } from './index.js'

const results = []
function check(name, fn) {
  try {
    const r = fn()
    if (r) results.push({ name, ok: true })
    else results.push({ name, ok: false, error: '断言没通过' })
  } catch (e) {
    results.push({ name, ok: false, error: e?.message || String(e) })
  }
}

const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-map-'))
const badJson = path.join(tmpdir, 'bad.json')
fs.writeFileSync(badJson, '{ not json', 'utf8')
const emptyTable = path.join(tmpdir, 'empty.json')
fs.writeFileSync(emptyTable, '{"entries":[]}', 'utf8')
const missing = path.join(tmpdir, 'nope.json')

check('表文件存在且能读', () => {
  const t = loadTable()
  console.log(`  表：${tablePath()}，条目 ${t.entries.length} 条`)
  return t.ok && t.entries.length >= 10
})

check('命中：翻个身', () => {
  const r = lookup('翻个身')
  console.log(`  → ${r.hits[0]?.aliases?.[0]} / ${r.hits[0]?.intent} / 分数 ${r.hits[0]?.score}`)
  return r.ok && r.hits.length === 1 && /fanshen\.ps1/.test(r.hits[0].action)
})

check('命中：因果', () => {
  const r = lookup('因果')
  console.log(`  → ${r.hits[0]?.aliases?.join('、')} / ${r.hits[0]?.action}`)
  return r.ok && /memory-index|memory_related/.test(r.hits[0].action)
})

check('多条命中：图', () => {
  const r = lookup('图')
  console.log(`  → ${r.hits.map((h) => h.aliases[0]).join(' | ')}`)
  return r.hits.length >= 2 && r.hits[0].score >= r.hits[1].score
})

check('最多返回 3 条', () => {
  const r = lookup('记')
  console.log(`  → ${r.hits.length} 条`)
  return r.hits.length <= 3
})

check('查不到：表里没有', () => {
  const r = lookup('量子纠缠')
  console.log(`  → ${r.message}`)
  return !r.ok && r.hits.length === 0 && /表里没有/.test(r.message)
})

check('表文件缺失：不崩、回表里没有', () => {
  const r = lookup('翻身', { file: missing })
  console.log(`  → ${r.message}`)
  return !r.ok && /表里没有/.test(r.message)
})

check('坏 JSON：不崩', () => {
  const r = lookup('翻身', { file: badJson })
  console.log(`  → ${r.error}`)
  return !r.ok && /表里没有/.test(r.message)
})

check('空表：不崩', () => {
  const r = lookup('翻身', { file: emptyTable })
  return !r.ok && /表里没有/.test(r.message)
})

check('空 query：不崩', () => {
  const r = lookup('')
  return !r.ok && /给个说法/.test(r.message)
})

check('health 自检', () => {
  const h = health()
  console.log(`  → ${h.checks.map((c) => `${c.name}:${c.ok ? 'ok' : 'fail'}`).join(' ')}`)
  return h.ok === true
})

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.error ? ' — ' + r.error : ''}`)
const ok = results.every((r) => r.ok)
console.log(ok ? `OK（${results.length}/${results.length}）` : 'FAILED')
try {
  fs.rmSync(tmpdir, { recursive: true, force: true })
} catch {}
process.exit(ok ? 0 : 1)
