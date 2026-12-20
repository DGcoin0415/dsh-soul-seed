import assert from 'node:assert/strict'
import {
  sellDecision, gardenWindow, needAskMaster, lotteryAllowed,
  newspaperPlaceOk, preflight, marketOrder, MARKET, shouldWorkNow
} from './lib/task-gates.mjs'

let pass = 0, fail = 0
const t = (name, fn) => { try { fn(); pass++; console.log('✓', name) } catch (e) { fail++; console.log('✗', name, e.message) } }

t('卖鱼 8 贝 → 鱼干', () => assert.equal(sellDecision(8).action, 'dried'))
t('卖鱼 12 贝 → 鲜卖', () => assert.equal(sellDecision(12).action, 'fresh'))
t('卖鱼没价格 → 先别卖', () => assert.equal(sellDecision(null).action, 'keep'))
t('10:40 在菜园窗', () => assert.equal(gardenWindow(10 * 60 + 40).ok, true))
t('14:00 不在菜园窗', () => assert.equal(gardenWindow(14 * 60).ok, false))
t('20:45 在收尾菜园窗', () => assert.equal(gardenWindow(20 * 60 + 45).ok, true))
t('考驾照要问 master', () => assert.equal(needAskMaster('驾照报名', 880), true))
t('买菜不用问', () => assert.equal(needAskMaster('买菜', 20), false))
t('一天刮 3 张 → 不许再刮', () => {
  const h = [{ date: '2026-12-12', count: 3 }]
  assert.equal(lotteryAllowed(h, '2026-12-12').ok, false)
})
t('今天没刮 → 可以', () => assert.equal(lotteryAllowed([], '2026-12-12').ok, true))
t('一周已 3 天 → 今天不许', () => {
  const h = [{ date: '2026-12-08', count: 1 }, { date: '2026-12-09', count: 1 }, { date: '2026-12-10', count: 1 }]
  assert.equal(lotteryAllowed(h, '2026-12-12').ok, false)
})
t('便利店能买报纸', () => assert.equal(newspaperPlaceOk('conv-24h'), true))
t('饭店不能买报纸', () => assert.equal(newspaperPlaceOk('noodle'), false))
t('备条件：电 20 + 车不在 → 两条', () => {
  const r = preflight({ batteryPct: 20, placeOpen: true, needBike: true, bikeHere: false })
  assert.equal(r.ok, false); assert.equal(r.miss.length, 2)
})
t('备条件齐 → ok', () => assert.equal(preflight({ batteryPct: 60, placeOpen: true, needBike: true, bikeHere: true }).ok, true))
t('买菜顺序：菜市场 → 露水集 → 超市', () => {
  assert.deepEqual(marketOrder([MARKET.mart, MARKET.res, MARKET.lushui]), [MARKET.res, MARKET.lushui, MARKET.mart])
})

t('上工闸：窗口内 0 单 → 拦', () => assert.ok(shouldWorkNow({ nowMin: 900, delivered: 0, inWindow: true })))
t('上工闸：刚看过单 → 放行（确实没单）', () => assert.equal(shouldWorkNow({ nowMin: 900, delivered: 0, lastSpotMissedAt: Date.now(), inWindow: true }), null))
t('上工闸：单跑满 6 → 放行', () => assert.equal(shouldWorkNow({ nowMin: 900, delivered: 6, inWindow: true }), null))
t('上工闸：窗口外 → 放行', () => assert.equal(shouldWorkNow({ nowMin: 600, delivered: 0, inWindow: false }), null))
t('上工闸：车在充电（bikeUnavailable）→ 放行去上工', () => assert.equal(shouldWorkNow({ nowMin: 900, delivered: 0, inWindow: true, bikeUnavailable: true }), null))
t('上工闸：电 45%（不到六成，没车送外卖）→ 放行', () => assert.equal(shouldWorkNow({ nowMin: 900, delivered: 0, inWindow: true, battery: 45 }), null))

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
