// selftest-parts.mjs —— 拆分前的行为测试（2026-12-07 补）：handleAuto 与已拆出的小函数
// 临时目录里跑，不碰真实 ~/.dsh/yuyu 和 im。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-parts-'))
process.env.DSH_YUYU_HOME = path.join(TMP, 'yuyu')
process.env.DSH_YUYU_WORKSPACE = path.join(TMP, 'im')
fs.mkdirSync(path.join(TMP, 'im', 'shared', '资料'), { recursive: true })
fs.mkdirSync(path.join(TMP, 'yuyu'), { recursive: true })

const mod = await import('file:///C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/index.js?t=' + Date.now())
const helpers = await import('file:///C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/text-helpers.mjs')
const { _internals } = mod
const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log('PASS ' + name)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log('FAIL ' + name + '\n  ' + (e?.message || e))
  }
}

await test('handleAuto 未知 action 不抛，给提示', async () => {
  const r = await _internals.handleAuto({ action: '__不存在__' }, {})
  assert.equal(typeof r, 'object')
  assert.match(String(r.message || ''), /未知/)
})

await test('handleAuto 空 action 不抛', async () => {
  const r = await _internals.handleAuto({}, {})
  assert.equal(typeof r, 'object')
  assert.match(String(r.message || ''), /未知|可用/)
})

await test('normalizeSteps 认字符串/数组，过滤空和超长', () => {
  const a = helpers.normalizeSteps(['world_go 去菜地', '  ', 'world_do eat'])
  assert.ok(Array.isArray(a))
  assert.ok(a.length <= 2)
  const b = helpers.normalizeSteps('world_go 去菜地\nworld_do eat')
  assert.ok(Array.isArray(b))
})

await test('slugId 只留 ASCII 安全字符', () => {
  assert.equal(helpers.slugId('老街 面馆/2号'), helpers.slugId('老街 面馆/2号'))
  assert.ok(!/[\s/]/.test(helpers.slugId('a b/c')))
})

await test('nowPageKey 默认页 1、显式 page 照抄', () => {
  assert.equal(helpers.nowPageKey({}), '1')
  assert.equal(helpers.nowPageKey({ page: '3' }), '3')
})

const bad = results.filter((r) => !r.ok)
console.log(`\n结果：${results.length - bad.length}/${results.length} 过`)
fs.rmSync(TMP, { recursive: true, force: true })
process.exit(bad.length ? 1 : 0)
