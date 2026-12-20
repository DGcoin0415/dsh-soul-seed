// selftest-attention.mjs — attention.mjs 的用例（2026-12-17）
import assert from 'node:assert'
import { decide, ageDecay, dedupePool, popResume, isEligibleToInterrupt } from './lib/attention.mjs'

const now = 1_760_000_000_000
const cur = { label: '吃饭', startedAt: now - 60_000, stepMaxMs: 300_000 }
let n = 0
const ok = (name, fn) => { fn(); n++ }

ok('非急件、小步没超时 → 进池', () => {
  const r = decide({ item: { key: 'order', priority: 1, at: now }, current: cur, state: {}, now })
  assert.equal(r.action, 'queue')
})
ok('不可逆急件 → 插队且压栈', () => {
  const r = decide({ item: { key: 'bill', irreversible: true, at: now }, current: cur, state: {}, now })
  assert.equal(r.action, 'interrupt'); assert.equal(r.resume.length, 1); assert.equal(r.resume[0].label, '吃饭')
})
ok('master 发话 → 插队（不受上限）', () => {
  const r = decide({ item: { key: 'm', fromMaster: true, at: now }, current: cur, state: { interruptsThisRound: 5 }, now })
  assert.equal(r.action, 'interrupt')
})
ok('一轮插满 2 次 → 第 3 个急件也排队', () => {
  const r = decide({ item: { key: 'x', priority: 9, at: now }, current: cur, state: { interruptsThisRound: 2 }, now })
  assert.equal(r.action, 'queue')
})
ok('旧闻降级：15 分钟前的 priority 3 不再算急件', () => {
  const it = { key: 'old', priority: 3, at: now - 15 * 60_000 }
  assert.equal(ageDecay(3, now - it.at), 2)
  assert.equal(isEligibleToInterrupt(it, now), false)
  const r = decide({ item: it, current: cur, state: {}, now })
  assert.equal(r.action, 'queue')
})
ok('小步超时 → 非急件也能直接做（不算插队）', () => {
  const stale = { label: '吃饭', startedAt: now - 400_000, stepMaxMs: 300_000 }
  const r = decide({ item: { key: 'order', priority: 1, at: now }, current: stale, state: {}, now })
  assert.equal(r.action, 'run')
})
ok('没在做事 → 直接做', () => {
  const r = decide({ item: { key: 'order', priority: 1, at: now }, current: null, state: {}, now })
  assert.equal(r.action, 'run')
})
ok('同类合并只留最新 + 60 分钟过期', () => {
  const p = dedupePool([{ key: 'a', at: now - 1000, v: 1 }, { key: 'a', at: now, v: 2 }, { key: 'b', at: now - 70 * 60_000 }], now)
  assert.equal(p.length, 1); assert.equal(p[0].v, 2)
})
ok('popResume 取回被打断的步', () => {
  const s = { resume: [cur] }
  const r = popResume(s)
  assert.equal(r.current.label, '吃饭'); assert.equal(r.resume.length, 0)
})
console.log(`selftest-attention：${n}/${n} 通过`)
