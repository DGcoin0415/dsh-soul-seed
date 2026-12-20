/**
 * dsh-json-guard 自检：用一个「跟 DSH snapshotJsonValue 一样严」的假 append 复现报错，
 * 再看兜底能不能把整轮救回来、批量追加也兜得住、该记的路径有没有记下来，
 * 最后确认「不是这个错」照旧抛出、归一化后再失败也不吞异常。
 *
 * 跑法：node selftest.mjs
 */

import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'

// 自检写到临时日志，别污染 ~/.dsh/im/state/json-guard.log
process.env.DSH_JSON_GUARD_LOG = path.join(os.tmpdir(), `json-guard-selftest-${process.pid}.log`)
const { jsonSafe, patchSession, stats, NON_JSON } = await import('./index.js')

// ---- 复刻 DSH 的「无损 JSON」判定：任何一项不满足就判不合格 ----
function isLosslessJson(value, seen = new Set()) {
  const type = typeof value
  if (value === null) return true
  if (type === 'string' || type === 'boolean') return true
  if (type === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (type !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return false
      if (Object.keys(value).length !== value.length) return false
      return value.every((item) => isLosslessJson(item, seen))
    }
    const proto = Object.getPrototypeOf(value)
    if (!(proto === null || proto === Object.prototype)) return false
    const keys = Reflect.ownKeys(value)
    if (keys.some((key) => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key))) return false
    return keys.every((key) => isLosslessJson(value[key], seen))
  } finally {
    seen.delete(value)
  }
}

/** 假 Session：append 同时支持单条和批量（和真 Session 的两种入参一致）。 */
class FakeSession {
  constructor(id = 'session-test', mode = 'normal') {
    this.id = id
    this.mode = mode
  }
  append(type, data, opts) {
    if (this.mode === 'seq-mismatch') throw new Error('append seq mismatch for "x": expected 7 at index 0, got 1')
    if (this.mode === 'always-bad') {
      const inner = new Error(`session event "${String(type)}" carries non-JSON-serializable data`)
      inner.name = 'TypeError'
      throw inner
    }
    if (typeof type !== 'string') {
      if (!Array.isArray(type)) throw new Error('session batch has an empty member at index 0')
      return type.map((input, index) => {
        if (input === undefined) throw new Error(`session batch has an empty member at index ${index}`)
        const [memberType, memberData] = input
        if (!isLosslessJson(memberData)) {
          throw new Error(`session batch member ${index} ("${String(memberType)}") carries non-JSON-serializable data`)
        }
        return { type: memberType, data: memberData }
      })
    }
    if (!isLosslessJson(data)) throw new Error(`session event "${type}" carries non-JSON-serializable data`)
    return { type, data, opts, seq: 1 }
  }
}

let pass = 0
const check = (label, fn) => {
  try { fn(); pass += 1; console.log(`  ok  ${label}`) } catch (error) { console.error(`  FAIL ${label}：${error.stack || error.message}`); process.exitCode = 1 }
}

const dirtyHead = () => ({
  turn: 1,
  step: 1,
  message: {
    id: 'm1',
    role: 'system',
    content: [{ type: 'text', text: 'hi' }],
    source: { kind: 'system-prompt', sections: [{ name: 'x', order: undefined }] },
    stamp: new Date('2026-12-12T13:00:00.000Z'),
    ratio: Number.NaN,
    neg: -0,
    ctx: { fn() {} },
  },
})

console.log('T1 复现：带 undefined 的 system/message payload 会被核心拒掉')
check('原始 payload 直接抛错', () => {
  assert.throws(() => new FakeSession().append('system/message', dirtyHead()), /carries non-JSON-serializable data/)
})

console.log('T2 兜底：同一 payload 挂上 guard 后能写进去，且不再有非法字段')
check('重写成功、路径有记录、字段符合预期', () => {
  const session = new FakeSession()
  assert.equal(patchSession(session), true, '应当挂上兜底')
  const before = stats.healed
  const event = session.append('system/message', dirtyHead())
  assert.equal(stats.healed, before + 1)
  assert.ok(isLosslessJson(event.data), '重写后的 payload 必须是无损 JSON')
  assert.ok(!('order' in event.data.message.source.sections[0]), 'undefined 键应被删掉')
  assert.equal(event.data.message.stamp, '2026-12-12T13:00:00.000Z')
  assert.equal(event.data.message.ratio, null)
  assert.equal(event.data.message.neg, 0)
  assert.deepEqual(Object.keys(event.data.message.ctx), [])
})

console.log('T3 批量追加（append([[type,data,opts],...])）也兜得住')
check('批量里某一个成员脏，整批重写成功', () => {
  const session = new FakeSession()
  patchSession(session)
  const out = session.append([
    ['system/message', { turn: 1, step: 1, message: { id: 'a', role: 'system', content: [], source: { kind: 'system-prompt', sections: [{ name: 's', order: undefined }] } } }, { surfaceOp: 'append' }],
    ['user/message', { id: 'b', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }],
  ])
  assert.equal(out.length, 2)
  assert.ok(isLosslessJson(out[0].data))
  assert.ok(isLosslessJson(out[1].data))
})

console.log('T4 其它错误一律原样抛（不吞异常、不改行为）')
check('append seq 冲突照旧抛出、不当成 JSON 问题处理', () => {
  const session = new FakeSession('session-seq', 'seq-mismatch')
  patchSession(session)
  const before = stats.healed
  assert.throws(() => session.append('system/message', { turn: 1, step: 1, message: {} }), /append seq mismatch/)
  assert.equal(stats.healed, before, '不该走兜底重写')
})

check('批量里空成员照旧抛出', () => {
  const session = new FakeSession()
  patchSession(session)
  assert.throws(() => session.append([undefined]), /session batch has an empty member at index 0/)
})

console.log('T5 归一化后再失败：抛原错误，不制造新的异常')
check('always-bad 会话抛的是原错误文案', () => {
  const session = new FakeSession('always-bad', 'always-bad')
  patchSession(session)
  const before = stats.retryFailed
  assert.throws(() => session.append('system/message', { turn: 1, step: 1, message: {} }), /carries non-JSON-serializable data/)
  assert.equal(stats.retryFailed, before + 1, '应当记一次重试失败')
})

console.log('T6 归一化的边界情况')
check('环引用 / Map / Set / 类实例 / 数组里的 undefined', () => {
  const circular = { name: 'loop' }
  circular.self = circular
  class Custom { constructor() { this.keep = 1; this.drop = undefined } }
  const { value, notes } = jsonSafe({
    circular,
    list: [1, undefined, 3],
    map: new Map([['a', 1]]),
    set: new Set([1, 2]),
    instance: new Custom(),
    big: 10n,
  })
  assert.ok(isLosslessJson(value))
  assert.equal(value.circular.self, null)
  assert.deepEqual(value.list, [1, null, 3])
  assert.deepEqual(value.map, { a: 1 })
  assert.deepEqual(value.set, [1, 2])
  assert.deepEqual(value.instance, { keep: 1 })
  assert.equal(value.big, '10')
  assert.ok(notes.some((note) => note.includes('circular')))
})

console.log('T7 重复挂载不会套娃')
check('patchSession 幂等', () => {
  const session = new FakeSession()
  patchSession(session)
  const first = Object.getPrototypeOf(session).append
  patchSession(session)
  assert.equal(Object.getPrototypeOf(session).append, first)
})

console.log(`\n通过 ${pass} 项；stats=${JSON.stringify(stats)}；拦截规则=${String(NON_JSON)}`)
if (process.exitCode) console.error('有检查项未通过')
else console.log('全部通过')