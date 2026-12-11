/**
 * 鱼世界 · 传参兜底自测（2026-12-09 加）
 *
 * 今天 9 次 E_FORMAT，全是参数写错被游戏拒。格式错误也算进「30 次暂停」额度，很亏。
 * 这里逐条对上今天的真实报错。
 */
import { normalizeArgs } from './lib/arg-normalize.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 00:23 world_find {"query":"吃饭","kind":"eat"} → 不认识的字段 kind
{
  const r = normalizeArgs('world_find', { query: '吃饭', kind: 'eat' })
  ok(!('kind' in r.args), 'world_find 的 kind 删掉')
  ok(r.args.query === '吃饭', 'query 保留')
}

// ② 07:30 world_guide {"q":"存柜 携带 上限"} → 不认识的字段 q
{
  const r = normalizeArgs('world_guide', { q: '存柜 携带 上限' })
  ok(r.args.topic === '存柜 携带 上限', 'guide 的 q 改成 topic')
  ok(!('q' in r.args), 'q 删掉')
}

// ③ 07:31 world_update {"outfit":[...数组]} → 应该是字符串
{
  const r = normalizeArgs('world_update', { outfit: ['wear-cotton-coat-black', 'acc-scarf-plaid', 'acc-glove-camel', 'acc-hat-navy'] })
  ok(typeof r.args.outfit === 'string', 'outfit 数组改成字符串')
  ok(r.args.outfit === 'acc-hat-navy', `取最后一项（${r.args.outfit}）`)
}

// ④ 08:59 / 15:54 world_history {"limit":60} / {"limit":40} → 1–30
{
  ok(normalizeArgs('world_history', { limit: 60 }).args.limit === 30, 'limit 60 夹到 30')
  ok(normalizeArgs('world_history', { limit: 40 }).args.limit === 30, 'limit 40 夹到 30')
  ok(normalizeArgs('world_history', { limit: 10 }).args.limit === 10, 'limit 10 不动')
  ok(normalizeArgs('world_history', { limit: 0 }).args.limit === 1, 'limit 0 抬到 1')
}

// ⑤ 09:14 world_do {"count":22,"id":"pick-1"} → count 1–10
{
  const r = normalizeArgs('world_do', { id: 'pick-1', count: 22 })
  ok(r.args.count === 10, 'count 22 夹到 10')
  ok(r.args.id === 'pick-1', 'id 保留')
}

// ⑥ 14:39 world_friends {"fish":"鱼鱼#8088","page":1,"action":"list"} → 不认识的字段 page
{
  const r = normalizeArgs('world_friends', { fish: '鱼鱼#8088', page: 1, action: 'list' })
  ok(!('page' in r.args), 'friends 的 page 删掉')
  ok(r.args.action === 'list' && r.args.fish === '鱼鱼#8088', 'action/fish 保留')
}

// ⑦ 14:39 world_friends {"action":"chat"} → 不认这个 action，改走 world_say
{
  const r = normalizeArgs('world_friends', { fish: '鱼鱼#8088', action: 'chat', text: '在吗' })
  ok(r.redirect && r.redirect.tool === 'world_say', 'action=chat 改成走 world_say')
  ok(r.redirect.args.to === '鱼鱼#8088' && r.redirect.args.text === '在吗', '话和对象带过去')
}

// ⑧ 合法参数不许动
{
  const r = normalizeArgs('world_do', { id: 'seafood-meal' })
  ok(r.args.id === 'seafood-meal' && r.fixed.length === 0, '合法参数原样不动')
  const r2 = normalizeArgs('world_history', { limit: 20 })
  ok(r2.args.limit === 20 && r2.fixed.length === 0, 'limit 20 不动')
}

// ⑨ world_go 的 by 保留
{
  const r = normalizeArgs('world_go', { place: 'home', by: 'ebike' })
  ok(r.args.place === 'home' && r.args.by === 'ebike', 'go 的 place/by 保留')
}

// ⑩ 未知工具：只做同义替换，不删字段
{
  const r = normalizeArgs('world_say', { msg: '你好', fish: 'x' })
  ok(r.args.text === '你好', 'msg → text')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
