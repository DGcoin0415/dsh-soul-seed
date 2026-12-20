/**
 * 鱼世界 · 手上饵/窝料份数自测（2026-12-15 定）
 *
 * 现场：16:38 在北堤，world_now 明写活虾饵 1 盒、沙蚕 2 盒（一盒还剩 2 条）、
 * 鱿鱼条 3 盒（一盒还剩 2 条），五样窝料都在手上，old 正则只认带「还剩 N」的行，
 * 把整盒未拆的算成 0，56 份被判成 18 竿 → 「不够 20 竿」硬拦，甩不了竿。
 */
import { stockOf, baitAndChumStock, UNITS_PER_PACK } from './lib/bait-stock.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// world_now 15:34 在潮信渔具那版原文（「在这里能买」整段一行、顿号隔开）
const SHOP_LINE = `· 钓鱼：竹竿 rod-bamboo 60 贝（中件；你有 1 根）、玻璃钢竿 rod-glass 150 贝（中件）、碳素竿 rod-carbon 240 贝（中件；你有 1 根）、鱼饵 bait-plain 15 贝一盒（10 份）、活虾饵 bait-shrimp 30 贝一盒（10 只）、沙蚕 bait-worm 25 贝一盒（10 条）（你有 2 盒（其中一盒用了一些，还剩 2 条））、鱿鱼条 bait-squid 30 贝一盒（10 条）（你有 3 盒（其中一盒用了一些，还剩 2 条））、面饵 bait-dough 8 贝一袋（10 份）、玉米窝料 chum-corn 10 贝一袋（10 份）（你有 1 袋（用了一些，还剩 9 份））、海藻窝料 chum-seaweed 15 贝一袋（10 份）（你有 1 袋）、虾粉窝料 chum-shrimp 20 贝一袋（10 份）（你有 2 袋（其中一袋用了一些，还剩 5 份））、鱼糜窝料 chum-fishpaste 20 贝一袋（10 份）（你有 1 袋）、磷虾窝料 chum-krill 25 贝一袋（10 份）（你有 1 袋（用了一些，还剩 5 份））、贝肉窝料 chum-clam 30 贝一袋（10 份）、老范秘制窝料 chum-secret 40 贝一袋（10 份）`

// ① 整盒未拆（只有「你有 1 盒」没有「还剩」）→ 10 份
{
  const t = '用活虾饵甩一竿 cast-bait-shrimp —— 你有 1 盒'
  const b = baitAndChumStock(t)
  ok(b.bait === 10 && b.hasBaitList, `活虾饵 1 盒算 10 份（算出 ${b.bait}）`)
}

// ② 2 盒其中一盒还剩 2 条 → (2-1)*10+2 = 12
{
  const t = '用沙蚕甩一竿 cast-bait-worm —— 你有 2 盒（其中一盒用了一些，还剩 2 条）'
  const b = baitAndChumStock(t)
  ok(b.bait === 12, `沙蚕 2 盒(一盒剩 2 条)算 12 份（算出 ${b.bait}）`)
}

// ③ 3 盒其中一盒还剩 2 条 → 22
{
  const t = '用鱿鱼条甩一竿 cast-bait-squid —— 你有 3 盒（其中一盒用了一些，还剩 2 条）'
  const b = baitAndChumStock(t)
  ok(b.bait === 22, `鱿鱼条 3 盒(一盒剩 2 条)算 22 份（算出 ${b.bait}）`)
}

// ④ 窝料同口径：2 袋其中一袋还剩 5 份 → 15
{
  const t = '撒虾粉窝料打窝 chum-shrimp —— 你有 2 袋（其中一袋用了一些，还剩 5 份）'
  const b = baitAndChumStock(t)
  ok(b.chum === 15, `虾粉窝料 2 袋(一袋剩 5 份)算 15 份（算出 ${b.chum}）`)
}

// ⑤ 老格式（只剩 N，没有「你有」）照旧认 12
{
  const b = baitAndChumStock('· 红虫 cast-bait-worm —— 还剩 12 份')
  ok(b.bait === 12, `老格式「还剩 12 份」仍算 12（算出 ${b.bait}）`)
}

// ⑥ 整段买店 listing 一行几样顿号隔开，不能串数
{
  const b = baitAndChumStock(SHOP_LINE)
  const byId = Object.fromEntries(b.items.map((x) => [x.id, x.count]))
  ok(byId['cast-bait-shrimp'] === undefined, 'shop listing 的 bait-shrimp 不会冒充 cast-bait-shrimp')
  ok(byId['chum-corn'] === 9, `玉米窝料 1 袋剩 9 份（算出 ${byId['chum-corn']}）`)
  ok(byId['chum-seaweed'] === 10, `海藻窝料整袋 10 份（算出 ${byId['chum-seaweed']}）`)
  ok(byId['chum-shrimp'] === 15, `虾粉窝料 15 份、没被后面的磷虾串到（算出 ${byId['chum-shrimp']}）`)
  ok(byId['chum-krill'] === 5, `磷虾窝料 1 袋剩 5 份（算出 ${byId['chum-krill']}）`)
  ok(byId['chum-fishpaste'] === 10, `鱼糜窝料整袋 10 份、没被后面串到（算出 ${byId['chum-fishpaste']}）`)
  ok(byId['chum-clam'] === undefined, '没买的贝肉窝料不出现')
}

// ⑦ 16:38 现场存量：44 份饵（10+12+22），窝料 49 份（9+10+15+10+5）→ 够 20 竿
{
  const now = `能用的：
· 用活虾饵甩一竿 cast-bait-shrimp —— 你有 1 盒
· 用沙蚕甩一竿 cast-bait-worm —— 你有 2 盒（其中一盒用了一些，还剩 2 条）
· 用鱿鱼条甩一竿 cast-bait-squid —— 你有 3 盒（其中一盒用了一些，还剩 2 条）
· 撒玉米窝料打窝 chum-corn —— 你有 1 袋（用了一些，还剩 9 份）
· 撒海藻窝料打窝 chum-seaweed —— 你有 1 袋
· 撒虾粉窝料打窝 chum-shrimp —— 你有 2 袋（其中一袋用了一些，还剩 5 份）
· 撒磷虾窝料打窝 chum-krill —— 你有 1 袋（用了一些，还剩 5 份）
· 撒鱼糜窝料打窝 chum-fishpaste —— 你有 1 袋`
  const b = baitAndChumStock(now)
  ok(b.bait === 44, `16:38 饵 44 份（算出 ${b.bait}）`)
  ok(b.chum === 49, `16:38 窝料 49 份（算出 ${b.chum}）`)
  ok(b.total === 93, `合计 93 份 ≥ 20，不该拦（算出 ${b.total}）`)
}

// ⑧ 真不够 20 时该拦
{
  const b = baitAndChumStock('用沙蚕甩一竿 cast-bait-worm —— 你有 1 盒（用了一些，还剩 2 条）')
  ok(b.total === 2 && b.total < 20, `只剩 2 份时总数 2、确实不够 20（算出 ${b.total}）`)
}

// ⑨ 同一 id 在 listing 和钓鱼段都出现 → 取大值去重
{
  const both = '玉米窝料 chum-corn 10 贝一袋（10 份）（你有 1 袋（用了一些，还剩 9 份））\n· 撒玉米窝料打窝 chum-corn —— 你有 1 袋（用了一些，还剩 8 份）'
  const items = stockOf(both)
  ok(items.filter((x) => x.id === 'chum-corn').length === 1, '同一窝料只留一条')
  ok(items.find((x) => x.id === 'chum-corn').count === 9, '同 id 取大值 9')
}

// ⑩ 单位常量照说明书（一盒 10）
ok(UNITS_PER_PACK === 10, '一盒/一袋 10 份')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
