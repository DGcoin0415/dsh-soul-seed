// 自测：关键行摘要（pickKeyLines）+ 摘要行取关键行（buildToolDigest）
// 用法：node selftest-keylines.mjs
import { pickKeyLines, buildToolDigest, pruneToolMessage } from './lib/plan.mjs'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok   ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')) }
}

// 1. 长 JSON 列表：中间埋一条报错 + 一条路径
const lines = []
for (let i = 0; i < 80; i++) lines.push(`  {"id": ${i}, "name": "item-${i}", "ok": true, "size": ${100 + i}}`)
lines.splice(40, 0, '  {"id": 40, "error": "ENOENT: no such file C:\\Users\\Administrator\\.dsh\\im\\missing.json"}')
const bigJson = '[\n' + lines.join(',\n') + '\n]'
// 压成一行的 JSON（不含报错词、行数 <10）：这才是真缺口——老路只会切头切尾
const cleanItems = []
for (let i = 0; i < 80; i++) cleanItems.push({ id: i, name: `item-${i}`, ok: true, size: 100 + i })
cleanItems.push({ note: '总计 81 条记录，合计 14400 字节' })
const cleanJson = JSON.stringify(cleanItems)

// 2. 表格
const table = ['路径 大小 时间']
for (let i = 0; i < 60; i++) table.push(`C:\\data\\file-${i}.log   ${i * 1024}  2026-12-13`)
table.push('总计 60 个文件，合计 1830000 字节')
const bigTable = table.join('\n')

// 3. 短文本
const short = 'ok'

console.log('pickKeyLines')
const k1 = pickKeyLines(bigJson, { maxChars: 600 })
ok('长 JSON 能挑出来', k1.length > 0)
ok('挑到了埋着的报错行', /ENOENT|error/i.test(k1), k1.slice(0, 120))
ok('比原文小很多', k1.length < bigJson.length * 0.4, `${k1.length} vs ${bigJson.length}`)
ok('带原文说明', k1.includes('原文在归档'))
ok('确定性（两次一样）', pickKeyLines(bigJson, { maxChars: 600 }) === k1)

const k2 = pickKeyLines(bigTable, { maxChars: 600 })
ok('表格挑出结论行', /总计/.test(k2), k2.slice(0, 160))
ok('表格比原文小', k2.length < bigTable.length)

ok('短文本返回空串', pickKeyLines(short) === '')
ok('空输入返回空串', pickKeyLines('') === '')

console.log('pruneToolMessage（没归类的走关键行）')
const cleanMsg = { content: [{ type: 'text', text: cleanJson }] }
const prunedClean = pruneToolMessage(cleanMsg, 200)
ok('干净 JSON 真的压了', !!prunedClean)
ok('压完更小', prunedClean && prunedClean.charsAfter < prunedClean.charsBefore)
ok('标了 kind=keylines', prunedClean && prunedClean.kind === 'keylines', prunedClean && prunedClean.kind)
ok('压完留住了结论行', prunedClean && /总计/.test(prunedClean.content[0].text))

// 带报错的仍然走老的 error 专压（比关键行更合适，别抢它的路）
const errMsg = { content: [{ type: 'text', text: bigJson }] }
const prunedErr = pruneToolMessage(errMsg, 200)
ok('报错类仍走 error 压法', prunedErr && prunedErr.kind === 'error', prunedErr && prunedErr.kind)
ok('报错类压完还看得见报错', prunedErr && /ENOENT|error/i.test(prunedErr.content[0].text))

console.log('buildToolDigest')
const dig = buildToolDigest([{ role: 'tool', source: { toolName: 'read' }, content: [{ type: 'text', text: bigJson }] }])
ok('摘要行含工具名', dig.length === 1 && dig[0].startsWith('read →'))
ok('摘要行不是前 80 字的垃圾', /error|ENOENT|id/i.test(dig[0]), dig[0].slice(0, 120))

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
