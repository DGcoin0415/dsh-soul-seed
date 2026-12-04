// 入口压缩（重做版）自测：不挂事件钩子，走 surface 替换
import { inPlaceIntake } from './lib/intake-inplace.mjs'

let pass = 0, fail = 0
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) { pass += 1; console.log('  ok  ', name) } else { fail += 1; console.log('  FAIL', name, '→', JSON.stringify(got), 'want', JSON.stringify(want)) }
}

// 均匀 JSON：走表化重编码，实测能压掉一半
const bigJson = '[' + Array.from({ length: 120 }, (_, i) => JSON.stringify({ id: i, name: `item-${i}`, qty: i + 1, price: i + 0.5, tags: ['a', 'b'] })).join(',') + ']'
// 平铺重复日志：压完反而更长，应该被门控拒掉
const flatLog = Array.from({ length: 80 }, (_, i) => `INFO 第 ${i} 行 普通内容`).join('\n')

function fake(toolText) {
  const appends = []
  const session = { append: (type, payload, opts) => appends.push({ type, payload, opts }) }
  const entries = [{ seq: 11, message: { role: 'tool', content: [{ type: 'text', text: toolText }] }, event: { data: { toolName: 'read' } } }]
  return { session, entries, appends }
}

{
  const { session, entries, appends } = fake(bigJson)
  const r = inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.' }, null)
  eq('大 JSON 被压一次', r.done, 1)
  eq('写出一条 surface replace', appends.length, 1)
  eq('替换区间是原 seq', appends[0].opts.surfaceOp, { op: 'replace', startSeq: 11, endSeq: 11 })
  const newText = appends[0].payload.message.content[0].text
  eq('替换后更短', newText.length < bigJson.length, true)
  eq('带取回提示', /取回|原文/.test(newText), true)
  eq('省下的字数 > 0', r.savedChars > 0, true)
}

{
  const { session, entries, appends } = fake('短内容，不值得压')
  const r = inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.' }, null)
  eq('小输出不压', [r.done, appends.length], [0, 0])
}

{
  const { session, entries, appends } = fake(flatLog)
  const r = inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.' }, null)
  eq('压不动就放行（门控）', [r.done, appends.length], [0, 0])
}

{
  const already = '原文已取回：C:\\x.jsonl\n\n' + bigJson
  const { session, entries, appends } = fake(already)
  const r = inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.' }, null)
  eq('压过的不重复压', [r.done, appends.length], [0, 0])
}

{
  // 每轮最多压 2 条
  const appends = []
  const session = { append: (t, p, o) => appends.push({ p, o }) }
  const mkJson = (n) => '[' + Array.from({ length: n }, (_, i) => JSON.stringify({ id: i, name: `item-${i}`, qty: i + 1, price: i + 0.5 })).join(',') + ']'
  const mk = (seq) => ({ seq, message: { role: 'tool', content: [{ type: 'text', text: mkJson(120 + seq) }] }, event: { data: {} } })
  const entries = [mk(1), mk(2), mk(3)]
  const r = inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.', intake: { maxPerTick: 2 } }, null)
  eq('每轮最多压 2 条', [r.done, appends.length], [2, 2])
}

{
  // 大的优先：三条里最大的那条先被压
  const mkJson = (n) => '[' + Array.from({ length: n }, (_, i) => JSON.stringify({ id: i, name: `item-${i}`, qty: i + 1 })).join(',') + ']'
  const appends = []
  const session = { append: (t, p, o) => appends.push({ p, o }) }
  const entries = [
    { seq: 1, message: { role: 'tool', content: [{ type: 'text', text: mkJson(240) }] }, event: { data: {} } },
    { seq: 2, message: { role: 'tool', content: [{ type: 'text', text: mkJson(240) }] }, event: { data: {} } },
    { seq: 3, message: { role: 'tool', content: [{ type: 'text', text: mkJson(160) }] }, event: { data: {} } },
  ]
  inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.', intake: { maxPerTick: 1 } }, null)
  eq('大的先压（选中 seq=2）', appends[0]?.o?.surfaceOp?.startSeq, 2)
}

{
  // 同体积时靠后的优先：改得越靠后，缓存作废越少
  const mkJson = (n, extra) => '[' + Array.from({ length: n }, (_, i) => JSON.stringify({ id: i, name: `item-${i}`, qty: i + 1, extra })).join(',') + ']'
  const appends = []
  const session = { append: (t, p, o) => appends.push({ o }) }
  const entries = [
    { seq: 1, message: { role: 'tool', content: [{ type: 'text', text: mkJson(140, 'a') }] }, event: { data: {} } },
    { seq: 2, message: { role: 'tool', content: [{ type: 'text', text: mkJson(140, 'b') }] }, event: { data: {} } },
  ]
  inPlaceIntake(session, entries, { archiveDir: process.env.TEMP || '.', intake: { maxPerTick: 1 } }, null)
  eq('同体积时靠后的先压（seq=2）', appends[0]?.o?.surfaceOp?.startSeq, 2)
}

console.log(`\n入口压缩自测：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)

