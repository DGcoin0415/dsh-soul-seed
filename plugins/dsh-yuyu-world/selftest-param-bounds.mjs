/**
 * 鱼世界 · 参数边界自测（2026-12-09 加）
 *
 * 堵的是这个坑：自进化把 gapMin 5→7 写进 wake.json，但 wake-config 读回来时
 * 用 Math.min(…,5) 又顶回 5，调了等于没调、报告还写「没生效」。
 */
import { makeWakeConfig } from './lib/wake-config.mjs'
import { PARAM_BOUNDS, clampParam } from './lib/param-bounds.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// 1) 夹取本身
ok(clampParam('gapMin', 7) === 7, 'gapMin 7 不被顶回')
ok(clampParam('gapMin', 99) === PARAM_BOUNDS.gapMin[1], 'gapMin 超界夹到上限')
ok(clampParam('gapMin', 0) === PARAM_BOUNDS.gapMin[0], 'gapMin 低于下限抬到下限')
ok(clampParam('urgentGapMin', 4) === 4, 'urgentGapMin 4 保住')
ok(clampParam('idleMin', 20) === 20, 'idleMin 20 保住')

// 2) 读配置往返：自进化写进去的值，读回来必须还在
const D = { enabled: true, idleMin: 15, gapMin: 10, dayMax: 0, urgentGapMin: 2, quietEnabled: true, quietStart: '23:00', quietEnd: '07:30', kinds: [], wakeAt: [], target: '' }
const c = makeWakeConfig({
  WAKE_FILE: 'C:/nonexistent-test/wake.json',
  DEFAULT_WAKE_AT: [],
  DEFAULT_WAKE_CONFIG: D,
  WAKE_AT_WINDOW: 120000,
  WAKE_KINDS_DEFAULT: [],
})
const r = c.normalizeWakeConfig({ gapMin: 7, urgentGapMin: 4, idleMin: 20 })
ok(r.gapMin === 7, '往返后 gapMin 还是 7（以前被顶回 5）')
ok(r.urgentGapMin === 4, '往返后 urgentGapMin 还是 4')
ok(r.idleMin === 20, '往返后 idleMin 还是 20（以前被顶回 9）')

// 3) 超界还是得夹住，不能因为放开就失控
const r2 = c.normalizeWakeConfig({ gapMin: 999, urgentGapMin: 999, idleMin: 999 })
ok(r2.gapMin === PARAM_BOUNDS.gapMin[1], '超界的 gapMin 仍夹住')
ok(r2.urgentGapMin === PARAM_BOUNDS.urgentGapMin[1], '超界的 urgentGapMin 仍夹住')
ok(r2.idleMin === PARAM_BOUNDS.idleMin[1], '超界的 idleMin 仍夹住')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
