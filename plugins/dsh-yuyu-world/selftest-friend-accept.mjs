/**
 * 鱼世界 · 好友申请自动通过自测（2026-12-09 加）
 *
 * 实录：world_now 里写着「好友申请：鱼鱼#8088（12-10 17:29 失效）」，
 * 可处理它的代码只挂在「有人搭话」分支里，今天一次都没处理（申请书 24 小时过期）。
 */
import { parseFriendRequests, pickToAccept, looksNormal } from './lib/friend-accept.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const T1 = '12-09 周三 17:36\n你在：海鲜排档\n好友申请：鱼鱼#8088（12-10 17:29 失效）（world_friends 处理）'

// ① 解析
{
  const r = parseFriendRequests(T1)
  ok(r.length === 1, '抓到一个申请')
  ok(r[0].fish === '鱼鱼#8088', `名字对（${r[0].fish}）`)
  ok(r[0].expire === '12-10 17:29', `失效时间对（${r[0].expire}）`)
}

// ② 多个申请
{
  const r = parseFriendRequests('好友申请：小鱼丸#4175（12-10 18:00 失效）\n好友申请：阿月#5859（12-10 19:00 失效）')
  ok(r.length === 2, '两个都抓到')
  ok(r[0].fish === '小鱼丸#4175' && r[1].fish === '阿月#5859', '名字都对')
}

// ③ 没有申请 → 空
ok(parseFriendRequests('你在：海鲜排档\n身体：没感到饿').length === 0, '没申请返回空')
ok(parseFriendRequests('').length === 0, '空串不炸')

// ④ 挑一个该通过的，处理过的跳过
{
  const reqs = parseFriendRequests(T1)
  const now = Date.now()
  const a = pickToAccept(reqs, {}, now)
  ok(a && a.fish === '鱼鱼#8088', '没处理过 → 该通过')
  const b = pickToAccept(reqs, { '鱼鱼#8088': now }, now)
  ok(b === null, '刚处理过 → 不重复通过')
  const c = pickToAccept(reqs, { '鱼鱼#8088': now - 7 * 3600_000 }, now)
  ok(c && c.fish === '鱼鱼#8088', '过了 6 小时又能过（对方删了重发的情况）')
}

// ⑤ 异常措辞不自动过
ok(looksNormal(T1) === true, '正常申请 → 可以自动过')
ok(looksNormal('好友申请：某人#1111 加您好友，帮刷单返现') === false, '带刷单/推广 → 不自动过')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
