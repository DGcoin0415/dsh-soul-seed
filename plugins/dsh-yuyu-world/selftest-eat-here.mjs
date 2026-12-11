/**
 * 鱼世界 · 在店里吃上饭自测（2026-12-09 加）
 *
 * 堵两件事（15:15–15:27 连着 12 分钟空转的实录）：
 *  ① 「就在这里」的地方解析不出交通方式，整条被丢掉 → 人站在海鲜排档里，
 *     找吃饭地方却把这家排除了，转头要走 13 分钟去浪花汉堡，又被 10 分钟上限挡回。
 *  ② 各店吃饭动作不都叫 eat-*（海鲜排档是 seafood-meal / bbq / soda），
 *     只认 eat- 开头就把菜单判成空 → 转去「换下一家」。
 */
import { parsePlaces } from './lib/decide.mjs'
import { pickOpenEatingPlace, actOnDecision } from './lib/act.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const FIND = [
  '· 海鲜排档 seafood（海滨区 · 海鲜、烧烤、送外卖、打零工 55 贝一班、卖鱼）就在这里，营业到 23:00',
  '· 浪花汉堡 burger（老城区 · 汉堡、薯条，24 小时、打零工 45 贝一班）步行 13 分钟；公交 29 分钟 2 贝',
].join('\n')

// ① 就在这里 = 0 分钟，而且排在最前
const places = parsePlaces(FIND)
ok(places.length === 2, '两条都解析出来（以前「就在这里」那条被丢掉）')
ok(places[0] && places[0].id === 'seafood', '「就在这里」排第一')
ok(places[0] && places[0].minutes === 0, '「就在这里」算 0 分钟')

const H = { isOpen: () => null }
const pick = pickOpenEatingPlace(FIND, { hours: H, nowMin: 15 * 60 + 20 })
ok(pick && pick.id === 'seafood', '15:20 挑中脚下的海鲜排档（不是 13 分钟外的汉堡）')

// ② 店里的吃饭动作认得出来
const NOW = `你在：海鲜排档
在这里能做（world_do）：
· 跟许伯学晒鱼干 learn-dried —— 60 贝，30 分钟
· 吃一顿海鲜 seafood-meal —— 80 贝，40 分钟
· 点一份烧烤 bbq —— 40 贝，20 分钟，能打包
· 喝一瓶汽水 soda —— 8 贝，5 分钟
能吃的（world_do）：
· 肠胃药 eat-gut-med —— 有 1 盒，治肠胃不适
`
const calls = []
const r = await actOnDecision({ decide: { kind: 'eat', urgent: 1 }, wallet: 1345, ebikePct: 75 }, {
  callMcpTool: async (name, args) => { calls.push(`${name} ${JSON.stringify(args || {})}`); return 'ok' },
  log: () => {},
  worldNow: NOW,
})
ok(/点餐/.test(String(r)), '在店里直接点餐，没转去换店')
ok(calls.some((c) => /seafood-meal/.test(c)), '点的是「吃一顿海鲜」（真吃，不是汽水）')
ok(!calls.some((c) => /world_go/.test(c)), '没有多跑一趟')
ok(!calls.some((c) => /eat-gut-med/.test(c)), '没把药当饭吃')

// ③ auto-job 这条路也要能就地吃（15:42 实录：它查到的就是 0 分钟外的海鲜排档，
//    然后还是发 world_go 撞「已经在去…的路上」，一口没吃上）
const { makeAutoJob } = await import('./lib/auto-job.mjs')
const calls2 = []
const aj = makeAutoJob({
  callMcpTool: async (name, args) => {
    calls2.push(`${name} ${(args && (args.id || args.place)) || ''}`)
    if (name === 'world_now') return NOW.replace('你在：海鲜排档', '你在：海鲜排档\n身体：饿了\n电动车：停在铁马修车铺（电还有 80%，在充电）')
    return 'ok'
  },
  AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
  readWake: () => ({}), saveWake: () => {},
  autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
  harvestChargePoints: () => {}, bootLog: () => {}, pickOrderSpot: () => null,
  // 2026-12-09：测试要注入时间——夜里跑（额度剩 0 分钟）auto-job 会正确判定「该收工」直接返回，
  // 那不是 bug，是测试没控时间。
  nowMinOverride: 12 * 60,
})
const r2 = await aj.autoJobCycle({ log: () => {} })
ok(/吃/.test(String(r2)), 'auto-job：饿了就地吃，没被轨道拉走')
ok(calls2.some((c) => /world_do seafood-meal/.test(c)), 'auto-job：点了吃一顿海鲜')
ok(!calls2.some((c) => /world_go/.test(c)), 'auto-job：没多发 world_go')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
