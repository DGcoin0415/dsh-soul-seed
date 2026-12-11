/**
 * 鱼世界 · 吃饭遇急事自测（2026-12-09 master 定）
 *
 * master 原话：「有急事的时候：刚开始吃就别吃了；快吃完了就直接吃完；提前知道就别吃」
 */
import { eatOrGo, shouldStartEating, mealWindow } from './lib/meal-urgent.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// 一顿 40 分钟的海鲜，15:47 开始、16:27 结束
const mk = (hhmm) => `12-09 周三 ${hhmm} · 晴\n你在：海鲜排档\n在做：吃一顿海鲜（16:27 结束）`

// ① 刚开始吃（15:48，才吃 1 分钟 / 40 分钟）→ 别吃了
{
  const r = eatOrGo({ nowText: mk('15:48'), totalMin: 40, urgent: '一般' })
  ok(r.stop === true, '刚吃几口遇急事 → 别吃了')
  ok(/刚吃没几口/.test(r.why), `说清楚（${r.why}）`)
}

// ② 吃了大半（16:20，吃了 33/40）→ 吃完
{
  const r = eatOrGo({ nowText: mk('16:20'), totalMin: 40, urgent: '很急' })
  ok(r.stop === false && r.wait === true, '快吃完了，再急也吃完')
  ok(/快吃完了/.test(r.why), `说清楚（${r.why}）`)
}

// ③ 剩不到 5 分钟 → 一律吃完
{
  const r = eatOrGo({ nowText: mk('16:24'), totalMin: 40, urgent: '很急' })
  ok(r.wait === true, '只剩 3 分钟 → 吃完')
}

// ④ 中间（吃了一半）+ 事很急 → 放下走
{
  const r = eatOrGo({ nowText: mk('16:07'), totalMin: 40, urgent: '很急' })
  ok(r.stop === true, '吃一半、事很急 → 先走')
  ok(/事很急/.test(r.why), `说清楚（${r.why}）`)
}

// ⑤ 中间 + 不算急 → 吃完
{
  const r = eatOrGo({ nowText: mk('16:07'), totalMin: 40, urgent: '一般' })
  ok(r.stop === false, '吃一半、不算急 → 吃完')
}

// ⑥ 没在吃 → 什么都不做
{
  const r = eatOrGo({ nowText: '你在：海鲜排档\n身体：没感到饿', totalMin: 20 })
  ok(r.stop === false && r.wait === false, '没在吃 → 不动')
}

// ⑦ 提前知道有急事：来不及就别开吃
{
  ok(shouldStartEating({ knownUrgent: true, minutesToUrgent: 10, mealMin: 40 }).eat === false, '10 分钟后要办事、饭吃 40 分钟 → 别吃')
  ok(shouldStartEating({ knownUrgent: true, minutesToUrgent: 90, mealMin: 40 }).eat === true, '时间够 → 吃')
  ok(shouldStartEating({ knownUrgent: false }).eat === true, '没急事 → 吃')
}

// ⑧ 解析一顿饭的时间窗
{
  const w = mealWindow(mk('15:47'))
  ok(w && /吃/.test(w.doing), '认出在吃饭')
  ok(w.leftMin === 40, `算出还剩 40 分钟（${w.leftMin}）`)
  ok(mealWindow('你在：海鲜排档') === null, '没在吃 → null')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
