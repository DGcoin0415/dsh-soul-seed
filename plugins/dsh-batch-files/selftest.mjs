// selftest.mjs —— 直接调 index.js 导出的读文件逻辑，不走宿主
// 用法：node selftest.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from './index.js'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) } else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}

// 抓注册出来的工具
const registered = new Map()
const ctx = {
  inject: (_deps, fn) => fn({
    get: () => ({ register: (def) => { registered.set(def.name, def) } }),
    effect: (fn2) => fn2(),
  }),
}
apply(ctx)

const many = registered.get('read_many')
const byRef = registered.get('read_ref')
const run = (args) => many.execute(args, {})
const runRef = (args) => byRef.execute(args, {})

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-files-'))
const a = path.join(tmp, 'a.txt')
const b = path.join(tmp, 'b.txt')
fs.writeFileSync(a, ['line1', 'line2', 'line3'].join('\n'))
fs.writeFileSync(b, Array.from({ length: 500 }, (_, i) => `row ${i + 1}`).join('\n'))

console.log('dsh-batch-files selftest')
ok('注册了 read_many', !!many)
ok('注册了 read_ref', !!byRef)
ok('read_many 参数有 paths', !!many.parameters.properties.paths)
ok('read_many 参数有 force', !!many.parameters.properties.force)
ok('read_ref 参数有 ref', !!byRef.parameters.properties.ref)

const r1 = await run({ paths: [a, b] })
ok('一次读两个都出现', r1.text.includes('a.txt') && r1.text.includes('b.txt'))
ok('内容读到了', r1.text.includes('line2') && r1.text.includes('row 1'))
ok('大文件被 limit 截住', r1.text.includes('共 500 行') && r1.text.includes('显示 1–200'))
ok('头部带 ref', /\[ref f\d+\]/.test(r1.text))

const refA = (r1.text.match(/a\.txt \[ref (f\d+)\]/) || [])[1]
ok('拿到 a.txt 的 ref', !!refA, JSON.stringify(r1.text.slice(0, 120)))

const r2 = await run({ paths: [a], limit: 2 })
ok('命中引用不重发全文', r2.text.includes('已读过') && !r2.text.includes('line3'), r2.text.slice(0, 200))

const r3 = await run({ paths: [a], limit: 2, force: true })
ok('force 能强制重发', r3.text.includes('line1') && r3.text.includes('line2'))

const r4 = await runRef({ ref: refA, offset: 2, limit: 2 })
ok('按引用取行', r4.text.includes('line2') && r4.text.includes('line3') && !r4.text.includes('line1'), r4.text.slice(0, 200))

const r5 = await runRef({ ref: 'f9999' })
ok('失效 ref 有提示', r5.text.includes('不在缓存里'))

const r6 = await runRef({})
ok('没给 ref 有提示', r6.text.includes('没给 ref'))

const r7 = await run({ paths: [path.join(tmp, 'nope.txt')] })
ok('缺文件标读不了', r7.text.includes('读不了'))

const r8 = await run({ paths: [] })
ok('空 paths 有提示', r8.text.includes('没给 paths'))

const r9 = await run({ paths: Array.from({ length: 25 }, () => a) })
ok('超过 20 个有提示', r9.text.includes('一次最多 20 个'))

const r10 = await run({ paths: [tmp] })
ok('目录列出文件名', r10.text.includes('a.txt'))

// 文件改过：ref 自动重读、给新 ref
const refB = (r10.text.match(/\[ref (f\d+)\]/) || [])[1] || (r1.text.match(/b\.txt \[ref (f\d+)\]/) || [])[1]
fs.appendFileSync(b, '\nrow 501')
const r11 = await runRef({ ref: refB, offset: 500, limit: 5 })
ok('文件变了自动重读', r11.text.includes('row 501') && r11.text.includes('文件已变'), r11.text.slice(0, 200))

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} 过 / ${fail} 挂`)
process.exit(fail ? 1 : 0)
