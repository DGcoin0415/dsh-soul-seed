// 2026-12-19 统一意图台面 + 醒来续跑 自测
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert'
import { addIntent, activeIntent, dueIntents, dropIntent, loadBoard, PRIORITY } from './lib/intent-board.mjs'
import { resumeNotice } from './lib/resume.mjs'

const file = path.join(os.tmpdir(), 'dsh-intent-board-selftest-' + process.pid + '.json')
try { fs.rmSync(file, { force: true }) } catch {}
const now = Date.now()

// 1. 低优先级先登，高优先级后来 → 低的被顶成 superseded，active 是高那条
const a = addIntent({ source: 'auto', tool: 'world_go', args: { place: 'snack-street' }, dueAt: now, reason: '预排' }, { file, now })
assert.equal(a.status, 'active')
const b = addIntent({ source: 'master', tool: 'world_go', args: { place: 'milk-tea' }, dueAt: now, reason: 'master 说去浅滩奶茶' }, { file, now })
assert.equal(b.status, 'active')
assert.equal(activeIntent(file, now).id, b.id)
assert.equal(loadBoard(file).intents.find((x) => x.id === a.id).status, 'superseded')

// 2. 高优先级在时，低优先级登不上（dropped，不抢）
const c = addIntent({ source: 'track', tool: 'world_do', args: { id: 'work' }, dueAt: now }, { file, now })
assert.equal(c.status, 'dropped')
assert.match(c.reason, /顶掉/)
assert.equal(activeIntent(file, now).tool, 'world_go')

// 3. 高优先级到期后 → 低的被顶不行、低的到期就行（用到期后的时间点） & 到期列表
const now2 = now + 11 * 60_000
const d = addIntent({ source: 'bridge', tool: 'world_go', args: { place: 'home' }, dueAt: now2 - 1 }, { file, now: now2 })
assert.equal(d.status, 'active')
assert.equal(activeIntent(file, now2).source, 'bridge')
assert.ok(dueIntents(file, now2).some((x) => x.id === d.id))

// 4. 完成销账
dropIntent(d.id, 'done', 'ok', { file, now: now2 })
assert.notEqual((activeIntent(file, now2) || {}).id, d.id)

// 5. 醒来续跑：不到 5 分钟不续；超过且没续过 → 续；10 分钟内不重复续；无 lastActionAt 不续
const t0 = now
assert.equal(resumeNotice({ wake: { lastActionAt: t0 }, tickMs: t0 + 4 * 60_000 }), null)
const r1 = resumeNotice({ wake: { lastActionAt: t0 }, tickMs: t0 + 8 * 60_000 })
assert.ok(r1 && /续上/.test(r1.text) && /8 分钟/.test(r1.text))
assert.equal(resumeNotice({ wake: { lastActionAt: t0, resumeAt: t0 + 8 * 60_000 }, tickMs: t0 + 12 * 60_000 }), null)
assert.ok(resumeNotice({ wake: { lastActionAt: t0, resumeAt: t0 + 8 * 60_000 }, tickMs: t0 + 20 * 60_000 }))
assert.ok(/欠着/.test(resumeNotice({ wake: { lastActionAt: t0, pendingAction: { tool: 'world_go', args: { place: 'home' } } }, tickMs: t0 + 8 * 60_000 }).text))
assert.equal(resumeNotice({ wake: {}, tickMs: t0 }), null)

// 6. 优先级表：master 高于一切；reply-gate 低于 bridge
assert.ok(PRIORITY.master > PRIORITY.bridge && PRIORITY.bridge > PRIORITY['reply-gate'] && PRIORITY['reply-gate'] > PRIORITY.track)

try { fs.rmSync(file, { force: true }) } catch {}
console.log('intent-board + resume 自测：8 条全过')
