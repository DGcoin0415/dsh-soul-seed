// 自测：动作目录（以前干过的动作都进轨道）
import { CATALOG, pickFromCatalog, srcOk } from './lib/track-catalog.mjs'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }

const base = { hour: 15, bat: 80, atHome: false, atWork: false, atWater: false, hasRod: false, hasWorkHere: false, gardenNeedsWater: false, orderWindow: false, orderLeft: 0, workLeft: 0, homePlace: 'home', hungry: false, tired: false, cold: false, sleepy: false, wet: false, dirty: false, hasDirtyClothes: false, hasBook: false, bookId: '', hasScrap: false, fishId: '', atShop: false, atMarket: false, canBin: false }
const ctx = (o = {}) => ({ ...base, ...o })
const pick = (o) => pickFromCatalog(ctx(o))
const step = (o) => (pick(o) || {}).step || {}

ok(CATALOG.length >= 20, `目录条数 ${CATALOG.length} ≥ 20`)
// 2026-12-13 master 抓过「怎么还有猜」：每个 id 必须有出处，没出处直接红。
ok(CATALOG.every((x) => x.src === 'guide' || x.src === 'log'), '每条都标了 src（guide/log）')
{
  const bad = CATALOG.filter((x) => !srcOk(x)).map((x) => `${x.id}(${x.src}/${x.realId || '-'})`)
  ok(bad.length === 0, `每条 id 都能在说明书/boot.log 白名单里对上${bad.length ? '：' + bad.join(',') : ''}`)
}
ok(CATALOG.every((x) => x.id && x.label && typeof x.when === 'function' && typeof x.make === 'function' && Number.isFinite(x.prio)), '每条都有 id/label/when/make/prio')
ok(new Set(CATALOG.map((x) => x.id)).size === CATALOG.length, 'id 不重复')

for (const id of ['bin', 'clean', 'stretch', 'sleep', 'bath', 'menu', 'browse']) {
  ok(CATALOG.some((x) => x.id === id), `历史动作 ${id} 在目录里`)
}
// 2026-12-14 master 抓：报纸城里没了、咖啡没核实过出处 —— 两条都不许再排
for (const id of ['coffee', 'newspaper']) {
  ok(!CATALOG.some((x) => x.id === id), `已取消的动作 ${id} 不在目录里`)
}

// 优先级（身体 > 电量/时间 > 挣钱 > 钓鱼/菜园 > 家务）
ok(pick({ hungry: true, atHome: true, orderWindow: true }).id === 'eat-out', '饿了压过外卖窗口')
ok(pick({ sleepy: true, atHome: true }).id === 'sleep', '困了先睡')
ok(step({ bat: 18, atHome: true }).place === 'home', '电 18% 在家 → 回家充')
ok(step({ bat: 18 }).place === 'bike-shop', '电 18% 在外 → 车行充')
ok(step({ hour: 22, atHome: false }).place === 'home', '22 点后在外 → 回家')
ok(pick({ hour: 22, atHome: true }).id === 'bedtime', '22 点后在家 → 睡觉')
ok(step({ orderWindow: true, orderLeft: 3 }).place === 'order-near', '外卖窗口内剩 3 单 → 看单')
ok(pick({ orderWindow: true, orderLeft: 0, hasWorkHere: true, workLeft: 2 }).id === 'work-shift', '单满了在招工店 → 上工')
ok(step({ atWork: true }).id === 'task-1', '上班中 → 处理班活')
ok(/^cast-/.test(step({ atWater: true, hasRod: true, bat: 60 }).id || ''), '水边有竿电够 → 挂竿（cast-<饵>，说明书口径）')
ok(pick({ atWater: true, hasRod: true, bat: 20 }).id === 'charge', '水边有竿但电 20% → 先充')
ok(step({ gardenNeedsWater: true, hour: 9 }).place === 'garden', '早 9 点菜地缺水 → 菜园')
ok(step({ fishId: 'fish-crucian' }).id === 'sell-fish-crucian', '身上有鱼 → 卖')
ok(['stretch', 'clean', 'tea'].includes(pick({ atHome: true, hour: 15 })?.id), '啥也没了在家 → 落到最低档家务/休闲')
ok(pick({ atHome: true, hasBook: true, bookId: 'read-abc', hour: 15 }).id === 'read', '在家有书 → 读书')
ok(pick({ hour: 15, atHome: false, atWater: false, orderWindow: false, workLeft: 0 }) === null, '没事可干 → 不硬排')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
