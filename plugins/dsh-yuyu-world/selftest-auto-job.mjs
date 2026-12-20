/**
 * 鱼世界 · 自动干活 / 轨道车况自测（2026-12-09 加）
 *
 * 堵三件今天真发生的事：
 *  ① 车在修车铺充电，轨道按写死的 priority 把钓鱼排第一 → 人饿着被拉到海堤（13:31）
 *  ② 「这一带」那段没列出来时，饿了的兜底解析出 0 家 → 一直「没有能直接做的事」（14:20）
 *  ③ 行尾「营业到 10:30」被当成开着 → 14 点挑中早关门的包子铺
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { composeBlocks } from './lib/track-blocks.mjs'
import { makeAutoJob } from './lib/auto-job.mjs'
import { pickOpenEatingPlace } from './lib/act.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const BLOCKS = [
  { id: 'work', kind: 'work', label: '打工', window: '09:00-21:00', priority: 2 },
  { id: 'fish', kind: 'fish', label: '钓鱼', window: '13:00-17:00,20:00-22:00', priority: 3 },
  { id: 'eat-canteen', kind: 'eat', label: '食堂', window: '06:30-09:30,11:00-13:30,17:00-20:30', priority: 4 },
]

// ① 车况改顺序
const free = composeBlocks(BLOCKS, { nowMin: 14 * 60, context: { charging: false } }).map((b) => b.kind)
const charging = composeBlocks(BLOCKS, { nowMin: 14 * 60, context: { charging: true } }).map((b) => b.kind)
ok(free[0] === 'eat' || free[0] === 'fish', `车能骑时按原优先级（${free.join('>')}）`)
ok(charging.indexOf('work') < charging.indexOf('fish'), `车在充电时 work 压过 fish（${charging.join('>')}）`)
ok(charging[0] === 'work', '车在充电时第一站是零工')

// ② 饿了的兜底：这一带没列出来，也要自己查到开着的店
const FIND = '· 青屿大学二食堂 canteen（食堂）步行 8 分钟，营业到 19:30\n· 北坡包子铺 baozi（包子）步行 6 分钟，营业到 10:30'
function mkJob(calls, nowText, findText = FIND, nowMin = 14 * 60) {
  return makeAutoJob({
    callMcpTool: async (name, args) => {
      calls.push(name + ' ' + JSON.stringify(args || {}))
      if (name === 'world_now') return nowText
      if (name === 'world_find') return findText
      if (name === 'world_go') return '出发：步行'
      return ''
    },
    AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({}), saveWake: () => {},
    autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
    harvestChargePoints: () => {}, bootLog: () => {}, pickOrderSpot: () => null,
    nowMinOverride: nowMin,
  })
}

const calls = []
await mkJob(calls, '你在：海边·北堤\n身体：饿了\n电动车：停在铁马修车铺（电还有 57%，在充电）').autoJobCycle({ log: () => {} })
ok(calls.some((c) => c.startsWith('world_go')), '饿了兜底：真发了出发（以前只 log 空转）')
ok(calls.some((c) => /world_go .*canteen/.test(c)), '饿了兜底：挑中开着的二食堂，没挑关门的包子铺')

// ②-b 已经在路上就不重挑、不发 go（15:03 撞「已经在去…的路上」那次）
const callsOnWay = []
await mkJob(callsOnWay, '你在：去海鲜排档的路上（步行），15:06 到\n身体：饿了\n电动车：停在铁马修车铺（电还有 69%，在充电）').autoJobCycle({ log: () => {} })
ok(!callsOnWay.some((c) => c.startsWith('world_go')), '在路上：不发 world_go')
ok(!callsOnWay.some((c) => c.startsWith('world_find')), '在路上：连查都不查')

// ②-c 走路超过 10 分钟的不去（Y23）
const callsFar = []
await mkJob(callsFar, '你在：海边·北堤\n身体：饿了', '· 浪花汉堡 burger（汉堡）步行 46 分钟，24 小时').autoJobCycle({ log: () => {} })
ok(!callsFar.some((c) => c.startsWith('world_go')), '超 10 分钟：不去（15:03 白跑 43 分钟那次）')

// ③ 营业时间比对
const H = { isOpen: () => null }
ok(pickOpenEatingPlace(FIND, { hours: H, nowMin: 14 * 60 })?.name === '青屿大学二食堂', '14:00 挑二食堂')
ok(pickOpenEatingPlace(FIND, { hours: H, nowMin: 9 * 60 })?.name === '北坡包子铺', '09:00 挑包子铺')
ok(pickOpenEatingPlace(FIND, { hours: H, nowMin: 20 * 60 }) === null, '20:00 都关了 → 返回 null（回家吃）')

// ④ 挑零工那一支（2026-12-09 修的一串）：
//   16:25 起每 45 秒「挑零工失败：YUYU_DIR is not defined」—— YUYU_DIR 只在对象字面量里出现过。
//   还要保证：人在店里就当场 world_do work（别发 world_go 撞「你已经在这里了」）、
//   正在班上的时候别再按上班。
// 固定在北京 10:45：零工窗口内、外卖空档（2026-12-12 加了 14:00–17:00 下午外卖段，
// 原先固定的 16:30 落到外卖段里了，零工分支自然不触发——测试时间跟着新日程挪）
const FAKE_WORK_T = Date.parse('2026-12-09T02:45:00Z')
const realNowW = Date.now
Date.now = () => FAKE_WORK_T
const WORK_NOW = '你在：海鲜排档\n身体：没感到饿\n电动车：停在铁马修车铺（电还有 93%，在充电）'
const WORK_FIND = '· 海鲜排档 seafood（海滨区 · 打零工 55 贝一班）就在这里，营业到 23:00'
const TMP_W = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-aw-'))
function mkWork(calls, nowText) {
  return makeAutoJob({
    yuyuDir: TMP_W,
    callMcpTool: async (name, args) => {
      calls.push(name + ' ' + JSON.stringify(args || {}))
      if (name === 'world_now') return nowText
      if (name === 'world_find') return WORK_FIND
      return 'ok'
    },
    AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({ trackDone: { day: '2026-12-09', kinds: ['delivery', 'order-check', 'garden'] }, dayStats: { day: '2026-12-09', order: 0, delivered: 0, work: 0, fish: 0 } }),
    saveWake: () => {},
    autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
    harvestChargePoints: () => {}, bootLog: () => {},
    pickOrderSpot: () => ({ place: '', cursor: 0, skipped: 'out-of-window' }),
  })
}

const callsW = []
await mkWork(callsW, WORK_NOW).autoJobCycle({ log: () => {} })
ok(callsW.some((c) => /world_do.*"work"/.test(c)), '零工：人在店里当场按上班（不再 YUYU_DIR 报错）')
ok(!callsW.some((c) => c.startsWith('world_go')), '零工：人已经在店里不发 world_go')

const callsOnShift = []
await mkWork(callsOnShift, '你在：海鲜排档\n在做：在海鲜排档打零工（17:35 下班；处理了 0 件活，没顾上 0 件）\n电动车：停在铁马修车铺（电还有 93%，在充电）').autoJobCycle({ log: () => {} })
ok(!callsOnShift.some((c) => /world_do.*"work"/.test(c)), '正在班上：不再重复按上班')

// ⑤ 店里有单先接（别转身去下一家）
// 2026-12-15 修：四段制里 7:30–11:00 是早上块（只洗漱/早饭/不出门），10:45 会先被
// 「早晨块人不在家，先回家」拦下——⑤ 要测的是午段有单先接，假时间挪到 11:20（午段 + 外卖窗口内）。
Date.now = () => Date.parse('2026-12-09T03:20:00Z')
const callsOrd = []
const FIND_ORD = '你在：海鲜排档\n身体：没感到饿\n电动车：停在你身边（电 80%）\n外卖单：\n· 一份炒花甲 order-2825，送到银杏里，19:00 前送到给 31 贝'
await makeAutoJob({
  callMcpTool: async (name, args) => {
    callsOrd.push(name + ' ' + JSON.stringify(args || {}))
    if (name === 'world_now') return FIND_ORD
    return 'ok'
  },
  AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
  readWake: () => ({ trackDone: { day: '2026-12-09', kinds: [] }, dayStats: { day: '2026-12-09', order: 1, delivered: 0, work: 4, fish: 0 } }),
  saveWake: () => {},
  autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
  harvestChargePoints: () => {}, bootLog: () => {},
  pickOrderSpot: () => ({ place: 'noodle', cursor: 1 }),
}).autoJobCycle({ log: () => {} })
ok(callsOrd.some((c) => /world_do.*order-2825/.test(c)), '店里有单：先接这单')

Date.now = realNowW
fs.rmSync(TMP_W, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
