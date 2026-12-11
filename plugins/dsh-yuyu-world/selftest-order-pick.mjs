/**
 * 鱼世界 · 挑单自测（2026-12-09 master 定：时间够就挑贵的）
 *
 * master 原话：「在时间够的情况下优先接更贵的」
 * （12-03 也说过一次：「够的话优先去赚钱高的活」——口径一致，是我上一版搞偏成「优先接慢的」）
 *
 * 依据（说明书 delivery）：时限内送到给全额，晚 60 分钟内只给一半，再晚退单。
 */
import { parseOrders, pickOrder, pickOrderWithWhy, isOnTime, BUFFER_MIN } from './lib/order-pick.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const NOWT = `12-09 周三 19:00 · 晴
你在：海鲜排档
外卖单：
· order-2890 送一份海鲜炒饭到老街 3 栋 502，接了 20 分钟内送到，给 12 贝
· order-2901 送一份烤鱼到湾里人家 1 栋，接了 45 分钟内送到，给 15 贝
· order-2915 送一份奶茶到浅滩小区 6 栋 301，接了 60 分钟内送到，给 18 贝`

// ① 解析
{
  const list = parseOrders(NOWT)
  ok(list.length === 3, `解析出 3 单（${list.length}）`)
  ok(list[0].pay === 12 && list[2].pay === 18, '钱数认对')
  ok(list[2].minutes === 60, '时限认对')
}

// ② 时间都够 → 挑最贵的（master 定）
{
  const pick = pickOrder(parseOrders(NOWT), { walkMin: 10 })
  ok(pick.id === 'order-2915', `时间够 → 挑最贵的（${pick.id}，${pick.pay} 贝）`)
  ok(pick.pay === 18, '挑的是 18 贝那单')
}

// ③ 最贵那单赶不上 → 退而挑次贵的（不是挑最慢的）
{
  const T = `外卖单：
· order-1 送到甲，接了 15 分钟内送到，给 30 贝
· order-2 送到乙，接了 50 分钟内送到，给 12 贝
· order-3 送到丙，接了 40 分钟内送到，给 20 贝`
  const pick = pickOrder(parseOrders(T), { walkMin: 20 })
  ok(pick.id === 'order-3', `30 贝那单赶不上 → 挑 20 贝的（${pick.id}）`)
  ok(pick.pay === 20, '次贵但来得及')
}

// ④ 一样贵 → 挑时限宽松的（容错大）
{
  const T = `外卖单：
· order-7 送到甲，接了 20 分钟内送到，给 15 贝
· order-8 送到乙，接了 55 分钟内送到，给 15 贝`
  const pick = pickOrder(parseOrders(T), { walkMin: 10 })
  ok(pick.id === 'order-8', `同样 15 贝 → 挑时限宽松的（${pick.id}）`)
}

// ⑤ 一单都赶不上 → 不接（硬接白跑还占名额）
{
  const T = `外卖单：
· order-9 送到很远，接了 10 分钟内送到，给 50 贝`
  const pick = pickOrder(parseOrders(T), { walkMin: 30 })
  ok(pick === null, '都赶不上 → null（不接）')
  const w = pickOrderWithWhy(parseOrders(T), { walkMin: 30 })
  ok(/赶不上/.test(w.why), `说明理由（${w.why}）`)
}

// ⑥ 不知道路上几分钟 → 全按来得及算，挑最贵
{
  const pick = pickOrder(parseOrders(NOWT), { walkMin: null })
  ok(pick.id === 'order-2915', '不知道路况 → 挑最贵的')
}

// ⑦ isOnTime 边界
{
  const o = { minutes: 45 }
  ok(isOnTime(o, 41).ok === false, '45 分钟时限、路 41 分钟 → 只余 4 分钟，太紧')
  ok(isOnTime(o, 40).ok === true, '路 40 分钟 → 余 5 分钟，刚够')
  ok(BUFFER_MIN === 5, '余量 5 分钟')
  ok(isOnTime({ minutes: 0 }, 30).ok === true, '看不出时限 → 照接')
}

// ⑧ 空输入
ok(pickOrder([]) === null, '没单 → null')
ok(pickOrder(null) === null, '传 null 不炸')
ok(parseOrders('').length === 0, '空串解析出 0 单')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
