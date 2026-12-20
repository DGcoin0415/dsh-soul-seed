/**
 * selftest-runner-shadow.mjs —— 影子接线自测（2026-12-18 补接后新增）
 * 验三样：①池子非空能选出候选 ②池子为空不报错、picked 为 null ③jsonl 真写进去一行
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildPool, buildCtx, buildRunnerInput, appendShadow, shadowFile, parseTaskText } from './lib/runner-pool.mjs'
import { shadowTurn } from './lib/runner.mjs'

let pass = 0, fail = 0
function ok(name, fn) {
  try { fn(); pass++; console.log('  ok  ' + name) }
  catch (e) { fail++; console.log('  NG  ' + name + ' → ' + (e && e.message)) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-shadow-'))
process.env.RUNNER_SHADOW_DIR = tmp

ok('1 待办文本能解析成候选', () => {
  assert.deepEqual(parseTaskText('world_do|{"id":"cast-bait-squid"}'), { kind: 'do', id: 'cast-bait-squid', cost: 0 })
  assert.deepEqual(parseTaskText('重试：world_go|{"place":"beach-n"}'), { kind: 'go', place: 'beach-n' })
  assert.equal(parseTaskText('随手记一句'), null)
})

const wakeOne = {
  lastCall: { at: Date.now() },
  lastNowText: '电动车：停在海边·北堤（电还有 27%）',
  manualTasks: [
    { id: 'a', text: 'world_do|{"id":"cast-bait-squid"}', done: false },
    { id: 'b', text: 'world_go|{"place":"beach-n","by":"walk"}', done: false },
    { id: 'c', text: 'world_do|{"id":"cast-bait-squid"}', done: false },
    { id: 'd', text: 'world_do|{"id":"work"}', done: true },
  ],
}

ok('2 池子按 kind+id 去重、跳过 done', () => {
  const pool = buildPool(wakeOne)
  assert.equal(pool.length, 2)
  assert.equal(pool[0].id, 'cast-bait-squid')
  assert.equal(pool[1].place, 'beach-n')
})

ok('3 白名单只放池子里的 id，电量从现况读出来', () => {
  const { pool, ctx } = buildRunnerInput(wakeOne)
  assert.deepEqual(ctx.allowedDo, ['cast-bait-squid'])
  assert.ok(ctx.allowedPlaces.includes('beach-n'))
  assert.ok(ctx.allowedPlaces.includes('home'))
  assert.equal(ctx.battery, 27)
  assert.equal(ctx.batteryKnown, true)
  assert.equal(pool.length, 2)
})

ok('4 池子非空时影子能挑出候选', () => {
  const { pool, ctx } = buildRunnerInput(wakeOne)
  const sh = shadowTurn({ wake: wakeOne, pool, ctx, now: Date.now() })
  assert.equal(sh.mode, 'shadow')
  assert.ok(sh.picked, '应挑出一个候选')
})

ok('5 池子为空时不报错、picked 为 null', () => {
  const w0 = { lastCall: { at: Date.now() }, manualTasks: [] }
  const { pool, ctx } = buildRunnerInput(w0)
  assert.equal(pool.length, 0)
  const sh = shadowTurn({ wake: w0, pool, ctx, now: Date.now() })
  assert.equal(sh.picked, null)
})

ok('6 jsonl 真写进去一行', () => {
  const f = shadowFile(tmp)
  const before = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0
  const { pool, ctx } = buildRunnerInput(wakeOne)
  const sh = shadowTurn({ wake: wakeOne, pool, ctx, now: Date.now() })
  assert.equal(appendShadow(sh, { stage: 'selftest' }, tmp), true)
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
  assert.equal(lines.length, before + 1)
  const row = JSON.parse(lines[lines.length - 1])
  assert.equal(row.stage, 'selftest')
  assert.ok('picked' in row)
})

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(fail ? `\n${pass} 通过 / ${fail} 失败` : `\n全部通过：${pass} 条`)
process.exit(fail ? 1 : 0)
