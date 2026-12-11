/**
 * 鱼世界 · 玩法真执行自测（2026-12-09 master 定：看还有什么要加的）
 *
 * 扫出来的缺口：说明书 30 个主题里，插件只「解析」不「执行」的有 7 个——
 * 刮刮乐、斗地主、学车、住酒店、结伴、送礼、炒股，历史上一次都没发过对应 world_do。
 */
import { pickScratch, pickCards, pickDriving, pickHotel, pickTogether, pickGift, pickStock, pickPlayAction, actPlay } from './lib/play-actions.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const LOTTERY = `12-09 周三 19:00 · 晴
你在：老城彩票站
在这里能做：
· 刮一张幸运刮刮乐 scratch-lucky —— 5 贝，一下子的事
· 兑奖 prize-1
· 看别人刮 lottery-watch`

const CARDS = `你在：棋牌室
在这里能做：
· 上桌打一局斗地主 cards-table-1 —— 一下子的事
· 看别人打 cards-watch`

const DRIVING = `你在：稳途驾校
在这里能做：
· 上一个课时 lesson-1 —— 80 贝，60 分钟
· 练直角转弯 drive-corner`

const HOTEL = `你在：海角旅馆
在这里能做：
· 住一晚 stay-room-1 —— 60 贝
· 在大堂坐一会儿 lobby`

const TOGETHER = `你在：海边·北堤
周围：
· 小鱼丸#4175（当面）
在这里能做：
· 邀她一起钓鱼 together-fish-1
· 结伴去菜园 together-garden`

const GIFT = `你在：海鲜排档
在这里能做：
· 请她吃一顿 treat-seafood —— 80 贝
· 送她一瓶汽水 gift-soda —— 8 贝`

const STOCK = `你在：城南证券
在这里能做：
· 买入 100 股 stock-buy-1 —— 100 贝
· 看看行情 stock-quote`

// ① 七个玩法都能认出该发哪个 id
ok(pickScratch(LOTTERY)?.id === 'scratch-lucky', '刮刮乐：认出 scratch-lucky')
ok(pickCards(CARDS)?.id === 'cards-table-1', '斗地主：认出上桌 id')
ok(pickDriving(DRIVING)?.id === 'lesson-1', '学车：认出课时 id')
ok(pickHotel(HOTEL)?.id === 'stay-room-1', '住酒店：认出过夜 id')
ok(pickTogether(TOGETHER)?.id === 'together-fish-1', '结伴：认出结伴 id')
ok(pickGift(GIFT)?.id === 'treat-seafood', '送礼/请客：认出请客 id')
ok(pickStock(STOCK)?.id === 'stock-buy-1', '炒股：认出买入 id')

// ② pickPlayAction 按 kind 分发
for (const [k, want] of [['lottery', 'scratch-lucky'], ['cards', 'cards-table-1'], ['driving', 'lesson-1'], ['hotel', 'stay-room-1'], ['together', 'together-fish-1'], ['gift', 'treat-seafood'], ['stock', 'stock-buy-1']]) {
  const got = pickPlayAction(k === 'lottery' ? LOTTERY : k === 'cards' ? CARDS : k === 'driving' ? DRIVING : k === 'hotel' ? HOTEL : k === 'together' ? TOGETHER : k === 'gift' ? GIFT : STOCK, k)
  ok(got?.id === want, `${k} 分发到 ${want}（实际 ${got?.id}）`)
}

// ③ 真执行：找到就发 world_do
{
  const calls = []
  const r = await actPlay('lottery', {
    nowText: LOTTERY,
    callMcpTool: async (n, a) => { calls.push(`${n} ${a?.id}`); return 'ok' },
  })
  ok(/lottery/.test(String(r)), '刮刮乐：真的执行了')
  ok(calls.some((c) => /scratch-lucky/.test(c)), '发的是 world_do scratch-lucky')
}

// ④ 找不到就绝不瞎发（说明书：id 必须出现在当前地点）
{
  const calls = []
  const r = await actPlay('cards', {
    nowText: '你在：家\n在这里能做：\n· 睡觉 sleep',
    callMcpTool: async (n, a) => { calls.push(n); return 'ok' },
  })
  ok(r === null, '没有斗地主就返回 null')
  ok(calls.length === 0, '一次命令都没发')
}

// ⑤ 失败不抛
{
  const r = await actPlay('hotel', {
    nowText: HOTEL,
    callMcpTool: async () => { throw new Error('世界拒绝') },
  })
  ok(r === null, '执行失败返回 null，不抛')
}

// ⑥ 没有 callMcpTool 也不炸
ok(await actPlay('stock', { nowText: STOCK }) === null, '没给工具函数 → null')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
