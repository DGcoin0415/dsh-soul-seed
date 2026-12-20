/**
 * dsh-content-guard 自测：node selftest.mjs
 * 只跑纯函数 + 假 ctx，不碰真会话、不写盘（日志写临时目录）。
 */
import { normalizeContent, normalizeMessages } from './lib/normalize.mjs'
import { createHandler, name as pluginName } from './index.js'

let pass = 0
let fail = 0
function ok(label, cond) {
  if (cond) { pass++; console.log(`  ✓ ${label}`) }
  else { fail++; console.log(`  ✗ ${label}`) }
}
function eq(label, a, b) {
  const same = JSON.stringify(a) === JSON.stringify(b)
  ok(`${label}${same ? '' : `（实际 ${JSON.stringify(a)}，期望 ${JSON.stringify(b)}）`}`, same)
}

console.log('== 1. normalizeContent ==')
{
  const r = normalizeContent('hello')
  eq('1a 字符串 → 数组', r.content, [{ type: 'text', text: 'hello' }])
  ok('1b 字符串算改动过', r.changed === true)

  const arr = [{ type: 'text', text: 'x' }]
  const r2 = normalizeContent(arr)
  ok('1c 已是数组 → 原对象不动（保前缀缓存）', r2.content === arr && r2.changed === false)

  eq('1d 空字符串 → 空数组', normalizeContent('').content, [])
  eq('1e null → 空数组', normalizeContent(null).content, [])
  eq('1f undefined → 空数组', normalizeContent(undefined).content, [])
  eq('1g 数字 → 文本', normalizeContent(123).content, [{ type: 'text', text: '123' }])

  const obj = { a: 1 }
  eq('1h 对象 → JSON 文本', normalizeContent(obj).content, [{ type: 'text', text: '{"a":1}' }])

  const loop = {}
  loop.self = loop
  const r3 = normalizeContent(loop)
  ok('1i 循环引用不抛、给空数组', Array.isArray(r3.content) && r3.content.length === 0)
}

console.log('== 2. normalizeMessages ==')
{
  const msgs = [
    { role: 'user', content: '纯字符串' },
    { role: 'user', content: [{ type: 'text', text: '数组' }] },
    { role: 'tool', content: '' },
    null,
    { role: 'user' },
  ]
  const r = normalizeMessages(msgs)
  eq('2a 只修了 3 条（字符串/空串/缺 content）', r.fixed, 3)
  eq('2b 字符串被包好', r.messages[0].content, [{ type: 'text', text: '纯字符串' }])
  ok('2c 已是数组的那条保持同一对象', r.messages[1] === msgs[1])
  eq('2d 空串 → 空数组', r.messages[2].content, [])
  ok('2e null 消息原样留着', r.messages[3] === null)
  eq('2f 缺 content → 空数组', r.messages[4].content, [])

  const clean = [{ role: 'user', content: [{ type: 'text', text: 'a' }] }]
  const r2 = normalizeMessages(clean)
  ok('2g 全干净时返回原数组（零开销）', r2.messages === clean && r2.fixed === 0)

  ok('2h 传非数组安全返回', normalizeMessages(undefined).fixed === 0)
}

console.log('== 3. agent/pre-step 钩子 ==')
{
  const logs = []
  const h = createHandler({ log: (m) => logs.push(m) })
  const payload = { agent: { id: 'sess-1' }, turn: 2, step: 5 }

  // 3a 正常（全数组）→ 原样
  {
    const d = { kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'ok' }] }] }
    const out = await h.onPreStep(payload, async () => d)
    ok('3a 全数组 → 原 decision 原样返回', out === d)
  }

  // 3b 有字符串 content → 规整
  {
    const d = { kind: 'enter', messages: [{ role: 'user', content: '坏消息' }] }
    const out = await h.onPreStep(payload, async () => d)
    eq('3b 字符串 content → 被包成数组', out.messages[0].content, [{ type: 'text', text: '坏消息' }])
    ok('3c kind 没被改', out.kind === 'enter')
    ok('3d startsRequestSeries 之类字段保留', out.startsRequestSeries === d.startsRequestSeries)
    ok('3e 写了日志', logs.some((l) => l.includes('规整了 1 条消息')))
  }

  // 3f reject 不碰
  {
    const d = { kind: 'reject' }
    const out = await h.onPreStep(payload, async () => d)
    ok('3f reject 原样返回', out === d)
  }

  // 3g enter 但 messages 不是数组
  {
    const d = { kind: 'enter', messages: 'oops' }
    const out = await h.onPreStep(payload, async () => d)
    ok('3g messages 不是数组时不动它', out === d)
  }

  // 3h next 抛错 → 原样抛出（不吞）
  {
    let thrown = false
    try {
      await h.onPreStep(payload, async () => { throw new Error('boom') })
    } catch { thrown = true }
    ok('3h next 抛错原样抛回（不吞错）', thrown)
  }

  // 3i 统计
  eq('3i 统计：修了 1 步 / 1 条消息', [h.stats.fixedSteps, h.stats.fixedMessages], [1, 1])

  // 3j payload 缺 agent 也不炸
  {
    const d = { kind: 'enter', messages: [{ role: 'user', content: 'x' }] }
    let okj = true
    try { await h.onPreStep({}, async () => d) } catch { okj = false }
    ok('3j payload 缺字段也不炸', okj)
  }
}

console.log('== 4. apply() 挂载 ==')
{
  const hooks = []
  const fakeCtx = { on: (n, fn) => { hooks.push([n, typeof fn]) } }
  const { apply } = await import('./index.js')
  const r = apply(fakeCtx)
  eq('4a 挂了四个钩子', hooks.length, 4)
  ok(
    '4b 钩子名齐',
    hooks.map((h) => h[0]).join(',') === 'agent/pre-step,llm/stream,agent/error,compaction/summary-error',
  )
  ok('4c 四个钩子都是函数', hooks.every((h) => h[1] === 'function'))
  ok('4d 返回了 handler', typeof r.handler.onPreStep === 'function')
  ok('4e 插件名正确', pluginName === 'dsh-content-guard')
}

console.log('== 5. 边界 ==')
{
  eq('5a 超长字符串也包得住', Array.isArray(normalizeContent('x'.repeat(100000)).content), true)
  const many = Array.from({ length: 500 }, () => ({ role: 'user', content: 'str' }))
  eq('5b 500 条全修', normalizeMessages(many).fixed, 500)
}

console.log('== 6. llm/stream 钩子（compact 走这条）==')
{
  const logs = []
  const h = createHandler({ log: (m) => logs.push(m) })

  // 6a 全数组：options 原样、next 照调
  {
    const options = { provider: 'p', model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'ok' }] }] }
    const before = options.messages
    let called = 0
    h.onLlmStream(options, () => { called++; return 'stream' })
    ok('6a 全数组：next 被调用', called === 1)
    ok('6b 全数组：messages 没被换', options.messages === before)
  }

  // 6c 有字符串 content：就地换成数组
  {
    const options = { provider: 'deepseek', model: 'x', purpose: 'compact', messages: [{ role: 'user', content: '坏的' }] }
    let called = 0
    h.onLlmStream(options, () => { called++; return 'stream' })
    eq('6c 字符串被规整', options.messages[0].content, [{ type: 'text', text: '坏的' }])
    ok('6d next 照常被调用', called === 1)
    ok('6e 写了日志且带 purpose', logs.some((l) => l.includes('purpose=compact')))
  }

  // 6f options 冻结：改不动也不抛，原样放行
  {
    const frozen = Object.freeze({
      provider: 'p', model: 'm',
      messages: Object.freeze([Object.freeze({ role: 'user', content: '冻结的' })]),
    })
    let called = 0
    let threw = false
    try { h.onLlmStream(frozen, () => { called++; return 'stream' }) } catch { threw = true }
    ok('6f 冻结时不抛', threw === false)
    ok('6g 冻结时 next 照常被调用', called === 1)
    ok('6h 冻结时记了日志', logs.some((l) => l.includes('冻结改不动')))
  }

  // 6i messages 不是数组 / options 为空
  {
    let called = 0
    h.onLlmStream({ provider: 'p', model: 'm', messages: 'oops' }, () => { called++; return 's' })
    h.onLlmStream(null, () => { called++; return 's' })
    h.onLlmStream({}, () => { called++; return 's' })
    ok('6i 异常形状都原样放行', called === 3)
  }

  // 6j 统计
  ok('6j 统计：调用 6 次、修 1 次、冻结 1 次', h.stats.llmCalls === 6 && h.stats.llmFixed === 1 && h.stats.llmFrozen === 1)
}

console.log(`\n${fail === 0 ? '✓ 全部通过' : '✗ 有失败'}：${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
