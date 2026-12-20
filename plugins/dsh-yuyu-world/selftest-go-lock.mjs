// 自测：出行目的锁（2026-12-11）
import assert from 'node:assert'
import { checkAndMarkGo, resetGoLock, lastGo, GO_LOCK_MS } from './lib/go-lock.mjs'

let pass = 0, fail = 0
const t = (n, f) => { try { f(); pass++ } catch (e) { fail++; console.log('✗', n, String(e.message).slice(0, 120)) } }

const T0 = 1_700_000_000_000

t('第一次放行并记下', () => {
  resetGoLock()
  assert.equal(checkAndMarkGo('canteen', T0).ok, true)
  assert.equal(lastGo().place, 'canteen')
})
t('同目的地重复放行', () => {
  resetGoLock(); checkAndMarkGo('canteen', T0)
  assert.equal(checkAndMarkGo('canteen', T0 + 5000).ok, true)
})
t('60 秒内换目的地被拒', () => {
  resetGoLock(); checkAndMarkGo('canteen', T0)
  const r = checkAndMarkGo('home', T0 + 10_000)
  assert.equal(r.ok, false)
  assert.ok(r.leftMs > 0)
  // 2026-12-12 起拒换文案改成「刚定了目的地，先别来回改…（防来回改道）」；口径没变，旧正则过期。
  assert.match(r.message, /先别来回改/)
})
t('拒了之后目的地不变', () => {
  resetGoLock(); checkAndMarkGo('canteen', T0); checkAndMarkGo('home', T0 + 1000)
  assert.equal(lastGo().place, 'canteen')
})
t('过了 60 秒可以换', () => {
  resetGoLock(); checkAndMarkGo('canteen', T0)
  assert.equal(checkAndMarkGo('home', T0 + GO_LOCK_MS + 1).ok, true)
  assert.equal(lastGo().place, 'home')
})
t('空地点不参与加锁', () => {
  resetGoLock()
  assert.equal(checkAndMarkGo('', T0).ok, true)
  assert.equal(lastGo(), null)
})
t('模拟 12:57 五连改道：换目的地一律拒（同目的地重复交给队列去重）', () => {
  resetGoLock()
  const seq = ['seafood-stall', 'canteen', 'seafood-stall', 'canteen', 'area-ginkgo']
  const oks = seq.map((p, i) => checkAndMarkGo(p, T0 + i * 3000).ok)
  // 第 3 条与当前锁一致（还是海鲜排档）→ 放行，但队列会按「已在去…的路上」去重
  assert.deepEqual(oks, [true, false, true, false, false])
  assert.equal(lastGo().place, 'seafood-stall')
})

console.log(`${pass}/${pass + fail} 通过`)
if (fail) process.exit(1)
