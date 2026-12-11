/**
 * 鱼世界 · 「读得到、没人写」类的补齐自测（2026-12-09 定）
 *
 * 扫全库发现 16 个 wake 字段只有读、没有写。这里验最要命的几个：
 *   tideTable / lastDest / goSeq / rateLimitedUntil / fishingNow
 * 共性：从状态里读，却从不从状态里写 → 功能上线起就没工作过。
 */
import { absorbNow, recordGo, recordRateLimit, extractTideTable, extractRateLimit } from './lib/absorb-now.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const NOW = Date.parse('2026-12-09T18:50:00+08:00')

// ① 潮汐表：从 world_now 抽出来并存进去（「看潮汐表提前空出钓鱼时间」靠它）
const NOWT = `你在：海边·北堤
在做：钓鱼（在防波堤上）
今天的潮汐：农历十月十八，中潮；满潮 14:20，干潮 20:40；涨潮 11:10–14:20，退潮 14:20–20:40`

{
  const w = {}
  const wrote = absorbNow(w, NOWT, NOW)
  ok(wrote.includes('tideTable'), '把潮汐表记进了 wake')
  ok(w.tideTable && /满潮 14:20/.test(w.tideTable.text), `内容对（${w.tideTable && w.tideTable.text.slice(0, 30)}）`)
  ok(w.tideTable.at === NOW, '记了时间')
}

// ② 没有满潮时间的段不记（别把无关的「潮」字也当潮汐表）
{
  const w = {}
  absorbNow(w, '你在：海边·北堤\n随口说了句潮', NOW)
  ok(!w.tideTable, '不像潮汐表的不记')
}

// ③ 在钓鱼要落盘（补甩闸、交接都用）
{
  const w = {}
  absorbNow(w, NOWT, NOW)
  ok(w.fishingNow === true, '正在钓鱼 → 落盘')
  ok(w.lastFishingAt === NOW, '记了最近钓鱼时间')
  const w2 = {}
  absorbNow(w2, '你在：海鲜排档', NOW)
  ok(w2.fishingNow === false, '没在钓 → false')
}

// ④ 发 go 之后记目的地 + 序号（防循环、交接、换衣都要）
{
  const w = {}
  recordGo(w, { place: 'beach-n', name: '海边·北堤', at: NOW })
  ok(w.lastDest && w.lastDest.place === 'beach-n', '记了目的地')
  ok(w.lastDest.name === '海边·北堤', '记了名字')
  ok(w.lastGoAt === NOW, '记了出发时间')
  ok(w.goSeq && w.goSeq.n === 1, '序号从 1 开始')
  recordGo(w, { place: 'home', name: '家', at: NOW + 1000 })
  ok(w.goSeq.n === 2, '第二次变成 2（防循环靠它）')
  ok(w.lastDest.place === 'home', '目的地跟着更新')
}

// ⑤ 限速记下来（限速期间只做打工吃饭）
{
  const w = {}
  const until = NOW + 20 * 60_000
  recordRateLimit(w, until)
  ok(w.rateLimitedUntil === until, '记了限速到什么时候')
  const parsed = extractRateLimit('游戏限速到 18:57:00：这期间只做打工/吃饭吃药', NOW)
  ok(parsed && parsed > NOW, `能从回执里抽出解除时间（${parsed && new Date(parsed).toISOString()}）`)
  ok(extractRateLimit('一切正常', NOW) === null, '没限速就是 null')
}

// ⑥ 不该动别人写的字段
{
  const w = { news: ['一条别的'], phaseNow: 'noon', cursor: 'abc' }
  absorbNow(w, NOWT, NOW)
  ok(w.news.length === 1 && w.news[0] === '一条别的', '没动 news')
  ok(w.phaseNow === 'noon', '没动 phaseNow')
  ok(w.cursor === 'abc', '没动 cursor')
}

// ⑦ 空输入不炸
{
  const w = {}
  const wrote = absorbNow(w, '', NOW)
  ok(Array.isArray(wrote), '空状态不炸')
  ok(absorbNow(null, 'x', NOW) !== null, 'wake 传 null 也不炸')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
