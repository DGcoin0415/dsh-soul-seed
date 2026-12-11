/**
 * 鱼世界 · 「跑不满就别强求」自测（2026-12-09 master 定）
 *
 * 以前到处是「额度没清就不许收工」，于是 20:00 只剩 2 小时、外卖还差 5 单照样往外推。
 * 现在先算「剩下这几样到底还够不够做」，不够就不催、也不当欠账。
 */
import { remainingCapacity, worthPushing, MINUTES_PER, HARD_STOP_MIN } from './lib/quota-feasible.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const hm = (h, m = 0) => h * 60 + m

// ① 时间充裕：催
{
  const r = remainingCapacity({ nowMin: hm(11), orderLeft: 4, workLeft: 3 })
  ok(r.doable === true, '11:00、差 4 单 3 班 → 还做得完，该催')
  ok(r.order === 4, `能跑满 4 单（算出 ${r.order}）`)
  ok(r.work === 3, `能跑满 3 班（算出 ${r.work}）`)
}

// ② 21:40、还差 5 单 → 只剩 20 分钟，一单都跑不了 → 不强求
{
  const r = remainingCapacity({ nowMin: hm(21, 40), orderLeft: 5, workLeft: 0 })
  ok(r.doable === false, '21:40、还差 5 单 → 跑不满，不强求')
  ok(r.order === 0, '一单都排不进')
  ok(/跑不满了/.test(r.why), `说明写清楚（${r.why}）`)
}

// ③ 22:30 已过收工线 → 什么都不该做
{
  const r = remainingCapacity({ nowMin: hm(22, 30), orderLeft: 3, workLeft: 2 })
  ok(r.doable === false, '22:30 过了收工线 → 不催')
  ok(r.minutesLeft === 0, '剩余 0 分钟')
}

// ④ 只剩够一班的：能做的部分照做，不做过头的部分
{
  const r = remainingCapacity({ nowMin: hm(21), orderLeft: 0, workLeft: 4 })
  ok(r.minutesLeft === 60, '21:00 到 22:00 还有 60 分钟')
  ok(r.work === 1, '只够 1 班就报 1 班')
  ok(r.doable === true, '还够 1 班 → 不算强求，可以去')
}

// ⑤ 零工必须整班开完：剩 59 分钟开不了一班
{
  const r = remainingCapacity({ nowMin: hm(21, 1), orderLeft: 0, workLeft: 2 })
  ok(r.work === 0, '剩 59 分钟不够整班 → 不算')
  ok(r.doable === false, '开不完一班就不催')
}

// ⑥ 菜园也要算时间
{
  const r1 = remainingCapacity({ nowMin: hm(9), orderLeft: 0, workLeft: 0, gardenLeft: true })
  ok(r1.garden === 1, '9:00 菜园还能打理')
  const r2 = remainingCapacity({ nowMin: hm(21, 50), orderLeft: 0, workLeft: 0, gardenLeft: true })
  ok(r2.garden === 0, '21:50 不够 15 分钟 → 不去')
}

// ⑦ 全做完了 → 不催
{
  const r = remainingCapacity({ nowMin: hm(19), orderLeft: 0, workLeft: 0 })
  ok(r.doable === false, '都做完了 → 不再催')
  ok(/都做完了/.test(r.why), '说明是「都做完了」而不是「跑不满」')
}

// ⑧ worthPushing 是各处催促前的统一门槛
{
  ok(worthPushing({ nowMin: hm(12), orderLeft: 2, workLeft: 0 }) === true, 'worthPushing：能干就 true')
  ok(worthPushing({ nowMin: hm(21, 50), orderLeft: 2, workLeft: 0 }) === false, 'worthPushing：来不及就 false')
}

// ⑨ 参数健全
ok(MINUTES_PER.order > 0 && MINUTES_PER.work >= 30, '一单/一班用时合理')
ok(HARD_STOP_MIN === 22 * 60, '收工线 22:00')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
