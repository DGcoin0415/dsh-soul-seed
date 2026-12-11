// 自测：出行抢道时按重要性挑（2026-12-11 master 定）
// 根因：取车链/外卖窗口/日程块/回家同时发 world_go，谁后发谁覆盖 → 一分钟改道五次。
import { goPriority } from './lib/world-queue.mjs'

let pass = 0, fail = 0
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}

// ① 外卖贴单店 > 回家（12:57 那次就是回家把看单顶掉了）
ok(goPriority('wanli-home').p > goPriority('home').p, '外卖店 > 回家')

// ② 外卖贴单店 > 取车（有单先跑，取车可以让一让）
ok(goPriority('cafe-corner').p > goPriority('bike-shop').p, '外卖店 > 取车')

// ③ 取车 > 菜园（没车跑不了单）
ok(goPriority('bike-shop').p > goPriority('garden').p, '取车 > 菜园')

// ④ 菜园 > 回家
ok(goPriority('garden').p > goPriority('home').p, '菜园 > 回家')

// ⑤ 回家是最低的
const all = ['laojie-noodle', 'seafood-stall', 'cafe-corner', 'wanli-home', 'yuhuo-bbq', 'qiantan-tea', 'canteen', 'beimen-snack', 'rongxia-noodle', 'baozi-shop', 'bike-shop', 'garden', 'home', 'somewhere']
ok(all.every((x) => goPriority('home').p <= goPriority(x).p), '回家优先级最低')

// ⑥ 每个都带得出理由（不能只说分数）
ok(all.every((x) => typeof goPriority(x).why === 'string' && goPriority(x).why.length > 0), '每个目的地都有理由')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
