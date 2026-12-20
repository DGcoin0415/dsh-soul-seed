/**
 * 鱼世界 · 组合场景自测（2026-12-09 master 定：所有可能都试一试）
 *
 * master 原话：「测试的时候所有可能都试一试 所有的组合都试试看
 *   什么外卖期间吃个饭啊 但是来不及了 吃一半就要走啊什么的」
 *
 * 做法：把真实模块按「正在做什么 × 有没有急事 × 工具 × 身体 × 车况 × 时间」排列组合，
 * 每条写清「谁拦、该不该拦」。跑的是 lib 里的真函数，不是另写一套判断。
 */
import { busyBlock } from './lib/inprogress.mjs'
import { canSay } from './lib/say-gate.mjs'
import { shouldFetchBike } from './lib/bike-fetch.mjs'
import { pickTransport } from './lib/transport-pick.mjs'
import { canDoHeavy } from './lib/energy.mjs'
import { shiftDone } from './lib/shift-tasks.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const T = (o) => {
  const base = {
    clock: '19:30',
    place: '海鲜排档',
    doing: '',
    body: '没感到饿 · 精神不错',
    bike: '停在你身边（电 80%）',
    extra: '',
  }
  const x = { ...base, ...o }
  return [
    `12-09 周三 ${x.clock} · 晴 4°C`,
    `你在：${x.place}`,
    x.doing ? `在做：${x.doing}` : '',
    `身体：${x.body}`,
    `电动车：${x.bike}`,
    x.extra,
  ].filter(Boolean).join('\n')
}

const NOW = Date.parse('2026-12-09T19:30:00+08:00')

// ── 一、外卖途中吃饭（master 点名要试的） ──
console.log('\n== 外卖/干活途中吃饭 ==')

// 刚吃 20%：有急事就走
{
  const t = T({ doing: '吃一份海鲜炒饭（19:50 结束）', clock: '19:30' })
  const r = busyBlock({ nowText: t, toolName: 'world_go', now: NOW, lastNowAt: NOW })
  ok(r.blocked === false, '吃 20% + 有急事 → 放行（刚开吃，别吃了，走）')
}
// 吃到大半 90%：就差两口，等吃完
{
  const t = T({ doing: '吃一份海鲜炒饭（19:32 结束）', clock: '19:30' })
  const r = busyBlock({ nowText: t, toolName: 'world_go', now: NOW + 30_000, lastNowAt: NOW + 30_000 })
  ok(r.blocked === true, '吃到大半（还剩 2 分钟）→ 拦住，吃完再走')
  ok(/还剩/.test(String(r.message)), `提示还剩几分钟（${r.message}）`)
}
// 已经到点：放行
{
  const t = T({ doing: '吃一份海鲜炒饭（19:30 结束）', clock: '19:30' })
  const r = busyBlock({ nowText: t, toolName: 'world_go', now: NOW + 60_000, lastNowAt: NOW + 60_000 })
  ok(r.blocked === false, '已到结束时间 → 放行（吃完了）')
}
// 送外卖途中：改道是允许的（说明书：怎么去你自己选），但不能再接第二单
{
  const t = T({ doing: '送外卖（手上的外卖还热着）', clock: '19:30' })
  const go = busyBlock({ nowText: t, toolName: 'world_go', now: NOW, lastNowAt: NOW })
  ok(go.blocked === false, '手上有单 + 改道 → 放行（怎么去自己选）')
  const second = busyBlock({ nowText: t, toolName: 'world_do', id: 'order-3001', now: NOW, lastNowAt: NOW })
  ok(second.blocked === true || /一单/.test(String(second.message)), '手上有单 + 再接一单 → 拦（一次只能带一单）')
}
// 上班中：班活要能发
{
  const t = T({ doing: '在海鲜排档打零工（20:29 下班；处理了 1 件活）', clock: '19:30' })
  const r = busyBlock({ nowText: t, toolName: 'world_do', id: 'task-2', now: NOW, lastNowAt: NOW })
  ok(r.blocked === false, '上班中处理班活 → 放行（别把班活挡了）')
}

// ── 二、车况 × 要出门 ──
console.log('\n== 车况组合 ==')
{
  const BIKE_SHUT = '· 铁马修车铺 tiema-bike（大学城）现在关着门（09:00–19:00）'
  const r = shouldFetchBike('铁马修车铺', BIKE_SHUT, { tripsLeft: 5 })
  ok(r.go === false, '修车铺现在关着门 → 不去取（走不进去）')
  // 2026-12-10 修：world_find 的「到的时候关着门」是按步行/公交到达时间算的，
  // 打车可能赶在关门前到——不能拿它当「现在关门」一概拦掉（今晚渔具店就是这么锁死的）。
  const BIKE_FUTURE = '· 铁马修车铺 tiema-bike（大学城）步行 79 分钟；公交 43 分钟 2 贝；打车 20 分钟 23 贝，到的时候关着门（09:00–19:00）'
  const r2 = shouldFetchBike('铁马修车铺', BIKE_FUTURE, { tripsLeft: 5, nowMin: 14 * 60 })
  ok(r2.go !== false, '下午两点、打车 20 分钟能赶在 19:00 关门前到 → 去取（不看慢走法的「到的时候关着门」）')
  const r3 = shouldFetchBike('铁马修车铺', BIKE_FUTURE, { tripsLeft: 5, nowMin: 20 * 60 + 30 })
  ok(r3.go === false, '20:30 最快打车 20 分钟也到 20:50，早过 19:00 关门点 → 不去白跑（takework 就卡这）')
}
{
  const NEAR = '· 铁马修车铺 步行 8 分钟，24 小时'
  const r = shouldFetchBike('铁马修车铺', NEAR, { tripsLeft: 3 })
  ok(r.go === true, '车在走路 8 分钟、开着的店 → 去取')
}
{
  const FAR_OPEN = '· 车行 bike-shop 步行 36 分钟；打车 12 分钟 16 贝，营业到 21:00'
  const r = shouldFetchBike('车行', FAR_OPEN, { tripsLeft: 6, orderPay: 60 })
  ok(r.go === true, '走路 36 分钟但打车便宜、后面还有 6 趟 → 去取')
}

// ── 三、走法（30 分钟公交 / 60 分钟打车） ──
console.log('\n== 走法组合 ==')
ok(pickTransport({ walkMin: 30, busMin: 15 }).by === 'bus', '走 30 分钟 → 坐公交（2026-12-11 改：走路别排那么前）')
ok(pickTransport({ walkMin: 31, busMin: 15 }).by === 'bus', '走 31 分钟 → 坐公交')
ok(pickTransport({ walkMin: 35, busMin: null, taxiMin: 10 }).by === 'taxi', '走 35 分钟、没公交 → 打车')
ok(pickTransport({ walkMin: 95, busMin: 70, taxiMin: 25 }).by === 'taxi', '不坐出租也要 70 分钟 → 打车')
{
  const r = pickTransport({ walkMin: 79, busMin: 43, taxiMin: 20, taxiCost: 23 })
  ok(r.by === 'bus', `夜里从修车铺回排档：走路 79、公交 43 → 坐公交（${r.by}）`)
}

// ── 四、说话（在不在身边 × 是不是好友） ──
console.log('\n== 说话组合 ==')
const NEAR_FISH = T({ doing: '钓鱼（在防波堤上）', place: '海边·北堤', extra: '周围：\n· 鱼鱼#8088（当面）' })
const FAR_FISH = T({ doing: '钓鱼（在防波堤上）', place: '海边·北堤', extra: '好友申请：鱼鱼#8088（12-10 失效）' })
ok(canSay({ nowText: NEAR_FISH, who: '鱼鱼#8088' }).ok === true, '在身边 → 能当面说')
ok(canSay({ nowText: FAR_FISH, who: '鱼鱼#8088', friends: [] }).ok === false, '不在身边 + 不是好友 → 不发')
ok(canSay({ nowText: FAR_FISH, who: '鱼鱼#8088', friends: ['鱼鱼#8088'] }).ok === true, '不在身边但是好友 → 能发消息')

// ── 五、精力 × 接活 ──
console.log('\n== 精力组合 ==')
ok(canDoHeavy({ nowText: T({ body: '没感到饿 · 很累' }), kind: 'work' }).can === false, '很累 → 不接零工')
ok(canDoHeavy({ nowText: T({ body: '没感到饿 · 很累' }), kind: 'fish' }).can === true, '很累 → 还能钓鱼')
ok(canDoHeavy({ nowText: T({ body: '没感到饿 · 累了' }), kind: 'work' }).can === true, '累了 → 还能干一班')
ok(canDoHeavy({ nowText: T({ body: '没感到饿 · 困得不行' }), kind: 'order' }).can === false, '困得不行 → 不接单')

// ── 六、班活（处理 0~4 件 × 漏没漏） ──
console.log('\n== 班活组合 ==')
ok(shiftDone('在做：在海鲜排档打零工（21:29 下班；处理了 2 件活，没顾上 0 件）').done === false, '中途 2 件没漏 → 还没清完（但不必报警）')
ok(shiftDone('在处理了 2 件活，没顾上 0 件').finished === false, '同上：finished=false')
ok(shiftDone('处理了 4 件活，没顾上 0 件').done === true, '4 件全清 → 清完')
ok(shiftDone('处理了 3 件活，没顾上 1 件').missed === 1, '漏 1 件 → 记下 missed=1')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
