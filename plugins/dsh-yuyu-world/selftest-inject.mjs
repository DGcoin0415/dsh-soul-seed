// selftest-inject.mjs —— 鱼世界基本注入 + 注入闸（2026-12-09 加）
// 跑法：cd ~/.dsh/plugins/dsh-yuyu-world && node selftest-inject.mjs
import assert from 'node:assert/strict'
import { YUYU_BASIC_INJECT } from './lib/basic-inject.mjs'
import { BUILTIN_DENY, shouldDrop, installInjectGate } from './lib/inject-gate.mjs'

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    pass++
    console.log('PASS', name)
  } catch (e) {
    fail++
    console.log('FAIL', name, '→', e?.message || e)
  }
}

// ---------- 基本注入 ----------
ok('基本注入非空、带标题', () => {
  assert.ok(YUYU_BASIC_INJECT.length > 400)
  assert.match(YUYU_BASIC_INJECT, /基本注入/)
})
ok('基本注入含因果段', () => {
  assert.match(YUYU_BASIC_INJECT, /因果/)
  assert.match(YUYU_BASIC_INJECT, /memory_related|memory_edges/)
})
ok('基本注入含记忆检索与记账', () => {
  for (const k of ['memory_search', 'rag-recall', 'income-ledger', 'promise.mjs', 'interact.mjs']) {
    assert.ok(YUYU_BASIC_INJECT.includes(k), `缺 ${k}`)
  }
})
ok('基本注入不含生图/斗图那类无关内容', () => {
  for (const k of ['draw_image', 'send_meme', '斗图']) assert.ok(!YUYU_BASIC_INJECT.includes(k), `不该有 ${k}`)
})

// ---------- 注入闸 ----------
ok('闸：内置拒生图说明', () => {
  assert.equal(shouldDrop('image-studio:guide', { deny: [], allow: [] }), true)
})
ok('闸：前缀匹配摘掉 qwen-paint 两段', () => {
  assert.equal(shouldDrop('qwen-paint:inline-generated-image', { deny: [], allow: [] }), true)
  assert.equal(shouldDrop('qwen-paint:brief-reply-then-draw', { deny: [], allow: [] }), true)
})
ok('闸：斗图规则摘掉', () => {
  assert.equal(shouldDrop('dsh-expression:companion', { deny: [], allow: [] }), true)
})
ok('闸：鱼世界自己的段和基本段不摘', () => {
  for (const n of ['yuyu-world-auto', 'yuyu-runs', 'misa-card', 'dsh-mood', 'speak-rules', 'memory-index']) {
    assert.equal(shouldDrop(n, { deny: [], allow: [] }), false, `${n} 不该摘`)
  }
})
ok('闸：配置 deny 能追加、allow 能放行', () => {
  assert.equal(shouldDrop('some-plugin:rule', { deny: ['some-plugin:*'], allow: [] }), true)
  assert.equal(shouldDrop('image-studio:guide', { deny: [], allow: ['image-studio:guide'] }), false)
})
ok('闸：空名字不动', () => {
  assert.equal(shouldDrop('', { deny: ['*'], allow: [] }), false)
  assert.equal(shouldDrop(undefined, { deny: [], allow: [] }), false)
})

// ---------- 装上以后真的摘 ----------
function makeCtx({ yuyu }) {
  const handlers = []
  const ctx = {
    on(name, fn) {
      handlers.push({ name, fn })
    },
  }
  const sid = yuyu ? 'session-owner' : 'session-other'
  const context = { agent: { session: { id: sid } } }
  return { ctx, handlers, context }
}

const sections = [...BUILTIN_DENY.map((n) => ({ name: n.replace(/\*$/, 'x'), text: 'drop me' })), ...BUILTIN_DENY.filter((n) => n.endsWith('*')).map((n) => ({ name: n.slice(0, -1) + 'foo', text: 'drop me' })), { name: 'yuyu-world-auto', text: 'keep me' }, { name: 'dsh-mood', text: 'keep me' }, { name: '', text: 'keep me' }]

const gate = makeCtx({ yuyu: true })
installInjectGate(gate.ctx, { isYuyuSession: (s) => String(s?.id || '') === 'session-owner' })

ok('闸：鱼世界会话里无关段被摘、有用的留下', async () => {
  const h = gate.handlers.find((x) => x.name === 'system-prompt/assemble')
  assert.ok(h, '没挂上钩子')
  const out = await h.fn({}, gate.context, async () => ({ sections }))
  const names = out.sections.map((s) => s.name)
  assert.ok(!names.some((n) => n.startsWith('image-studio')), '生图说明还留着')
  assert.ok(!names.some((n) => n.startsWith('qwen-paint')), 'qwen-paint 还留着')
  assert.ok(!names.includes('dsh-expression:companion'), '斗图还留着')
  assert.ok(names.includes('yuyu-world-auto') && names.includes('dsh-mood'), '有用的被误摘了')
})
ok('闸：别的会话原样不动', async () => {
  const h = gate.handlers.find((x) => x.name === 'system-prompt/assemble')
  const other = { agent: { session: { id: 'session-other' } } }
  const out = await h.fn({}, other, async () => ({ sections }))
  assert.equal(out.sections.length, sections.length)
})
ok('闸：contexts（生图说明走这条）也摘', async () => {
  const h = gate.handlers.find((x) => x.name === 'system-prompt/assemble')
  const contexts = [
    { name: 'image-studio:guide', text: 'drop' },
    { name: 'qwen-paint:brief-reply-then-draw', text: 'drop' },
    { name: 'other:context', text: 'keep' },
  ]
  const out = await h.fn({}, gate.context, async () => ({ sections: [], contexts }))
  const names = out.contexts.map((c) => c.name)
  assert.deepEqual(names, ['other:context'])
})
ok('闸：没有 sections/contexts 字段也不炸', async () => {
  const h = gate.handlers.find((x) => x.name === 'system-prompt/assemble')
  const out = await h.fn({}, gate.context, async () => ({ tools: [] }))
  assert.ok(out && Array.isArray(out.tools))
})

console.log(`\n${pass}/${pass + fail} 通过`)
if (fail) process.exit(1)
