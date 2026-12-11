/**
 * 鱼世界插件 · 模块自测（2026-12-03 master 定：拆模块后统一测试）
 * 跑法：node selftest-modules.mjs（在插件目录下）
 * 只测 lib/ 里的纯函数，不连游戏、不叫模型。
 */
const L = './lib/'
let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) {
    pass++
    console.log('  ok  ' + name)
  } else {
    fail++
    console.log('  FAIL ' + name)
  }
}

const fishing = await import(L + 'fishing.mjs')
ok(fishing.isFishingText('鱼咬钩了') === true, 'fishing.isFishingText')
ok(fishing.hasFreshFish('鲈鱼 fish-bass 1 条') === true, 'fishing.hasFreshFish')
ok(typeof fishing.makeAutoSell({ callMcpTool: async () => '' }) === 'function', 'fishing.makeAutoSell')

const life = await import(L + 'life.mjs')
ok(life.clothesAdvice('你在：家\n身体：体感有点热', Date.now()) === null, 'life.clothesAdvice 有点热不折腾（2026-12-06 改）')
ok(life.clothesAdvice('你在：外面\n身体：体感有点冷', Date.now()) === null, 'life.clothesAdvice 有点冷不折腾（2026-12-06 改）')
ok(String(life.bodyAdvice('身体：嘴起泡')).includes('营养'), 'life.bodyAdvice 起泡')

const work = await import(L + 'work.mjs')
ok(work.classifyWorkEvent('你接到单了') === 'order', 'work.order')
ok(work.classifyWorkEvent('送到了客人手里') === 'delivery-done', 'work.delivery-done')
ok(work.classifyWorkEvent('班上来活了 task-1') === 'task', 'work.task')

const social = await import(L + 'social-ledger.mjs')
ok(social.isTalkEvent('当面对你说了句话') === true, 'social.isTalkEvent')
ok(social.pickQuote('小汐说：你好呀').length > 0, 'social.pickQuote')

const mcp = await import(L + 'mcp.mjs')
ok(JSON.stringify(mcp.parseMcpBody('{"a":1}')) === '{"a":1}', 'mcp.parseMcpBody')
ok(mcp.extractContent({ content: [{ type: 'text', text: 'hi' }] }) === 'hi', 'mcp.extractContent')
ok(mcp.McpHttpError && new mcp.McpHttpError(401, 'x', (s, n) => String(s).slice(0, n)).status === 401, 'mcp.McpHttpError')

const time = await import(L + 'time.mjs')
ok(/^\d{2}:\d{2}$/.test(time.bjClock(Date.now())), 'time.bjClock')
ok(time.bjDateKey(Date.now()).length === 10, 'time.bjDateKey')
ok(typeof time.atomicWriteJson === 'function', 'time.atomicWriteJson')

const wp = await import(L + 'wake-policy.mjs')
ok(typeof wp.filterFresh === 'function' && typeof wp.fingerprintOf === 'function', 'wake-policy 导出')
ok(wp.filterFresh([{ kind: 'talk', t: Date.now(), time: '20:30', text: 'a' }], new Set()).fresh.length === 1, 'wake-policy.filterFresh')

const causes = await import(L + 'causes.mjs')
const c = causes.causeFor('班上来活了')
ok(typeof c === 'string' || (c && typeof c === 'object'), 'causes.causeFor')

const ledger = await import(L + 'ledger.mjs')
ok(typeof ledger.addIncome === 'function' && typeof ledger.listIncome === 'function', 'ledger 导出')

const journal = await import(L + 'days.mjs')
ok(typeof journal.buildTable === 'function' || typeof journal.renderMarkdown === 'function', 'journal 导出')

const scrap = await import(L + 'scrap.mjs')
ok(scrap.hasScrapItems('旧纸箱 scrap-cardboard 3 个') === true, 'scrap.hasScrapItems 有废品')
ok(scrap.hasScrapItems('鲈鱼 fish-bass 1 条') === false, 'scrap.hasScrapItems 只有鱼')
ok(scrap.isScrapWindow(new Date('2026-12-03T10:00:00+08:00').getTime()) === true, 'scrap.isScrapWindow 上午开门')
ok(scrap.isScrapWindow(new Date('2026-12-03T20:00:00+08:00').getTime()) === false, 'scrap.isScrapWindow 夜里不开')
ok(scrap.readBattery('电动车：停在北坡菜园（电还有 52%）') === 52, 'scrap.readBattery')
ok(scrap.isBusyText('你在做什么：送外卖（到 12:30）') === true, 'scrap.isBusyText 送单')
ok(typeof scrap.makeAutoScrap({ callMcpTool: async () => '' }) === 'function', 'scrap.makeAutoScrap')

const fun = await import(L + 'fun.mjs')
ok(fun.pickShow('· 19:00 开场（world_do 填 show-1900），票价 25 贝', new Date('2026-12-03T18:30:00+08:00').getTime())?.id === 'show-1900', 'fun.pickShow 挑场次')
ok(fun.pickShow('· 22:00 开场（world_do 填 show-2200）', new Date('2026-12-03T21:30:00+08:00').getTime()) === null, 'fun.pickShow 太晚不看')
const quotes = fun.parseLotteryQuotes('在这里能买：· 刮刮乐 scratch-lotto10 一张 10 贝')
ok(quotes.length === 1 && quotes[0].id === 'scratch-lotto10' && quotes[0].price === 10, 'fun.parseLotteryQuotes 只抄价')
ok(fun.hasStallGoods('旧货 flea-cup 1 个') === true, 'fun.hasStallGoods 有旧货')
ok(fun.isMealWindow(new Date('2026-12-03T12:00:00+08:00').getTime()) === true, 'fun.isMealWindow 饭点')
ok(fun.isMealWindow(new Date('2026-12-03T15:00:00+08:00').getTime()) === false, 'fun.isMealWindow 非饭点')
ok(typeof fun.makeFunStep({ callMcpTool: async () => '' }) === 'function', 'fun.makeFunStep')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
