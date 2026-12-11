/**
 * 鱼世界 · 一天目标推进自测（2026-12-09 加）
 *
 * master 定的目标：全自动跑满一天 6 单外卖 + 4 班零工；活干完晚上自由活动。
 * 这里验三条「以前根本没人做」的接线：
 *  ① 轨道轮到看单/送单 → 真去一家贴单店（以前 auto-job 没这一支，12:47 后一单没接）
 *  ② 活全干完、轨道轮到玩/钓鱼 → 交给 funStep 自由活动（funStep 以前是死参数）
 *  ③ 活没干完 → 不许跑去玩
 *
 * 2026-12-09 16:50 改：工作量计数从 wake.json 搬到 day-stats.json 了（wake 会被同拍旧副本盖掉），
 * 所以这里也改成往临时目录里写账本，别动真账本、也别再往 wake 里塞 dayStats。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeAutoJob } from './lib/auto-job.mjs'
import { statsFile } from './lib/day-stats.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const D = '2026-12-09'
const EVE = Date.parse('2026-12-09T12:30:00Z') // 北京 20:30
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-goal-'))

/** 把今天的工作量写进临时账本。 */
function seed(stats) {
  fs.mkdirSync(TMP, { recursive: true })
  fs.writeFileSync(statsFile(TMP), JSON.stringify({ day: D, seen: [], workOpen: false, ...stats }), 'utf8')
}

function build({ text, stats, funRet = null, orderSpot = { place: '', cursor: 0, skipped: 'out-of-window' }, doneKinds = ['delivery', 'work', 'garden', 'order-check'] }) {
  seed(stats)
  const calls = []
  let funN = 0
  const aj = makeAutoJob({
    callMcpTool: async (n, a) => {
      calls.push(n + ' ' + ((a && (a.id || a.place)) || ''))
      if (n === 'world_now') return text
      return 'ok'
    },
    AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({ trackDone: { day: D, kinds: doneKinds } }),
    saveWake: () => {},
    autoSellStep: async () => null,
    autoScrapStep: async () => null,
    funStep: async () => { funN++; return funRet },
    harvestChargePoints: () => {},
    bootLog: () => {},
    pickOrderSpot: () => orderSpot,
    yuyuDir: TMP,
  })
  return { aj, calls, funN: () => funN }
}

const realNow = Date.now
Date.now = () => EVE

// ① 晚上、外卖还差 3 单 → 去看单（不是去玩）
{
  const b = build({
    text: '12-09 周三 20:30\n你在：老街旧货市集\n身体：没感到饿\n电动车：停在你身边（电 80%）\n外卖单：\n· 现在没有单',
    stats: { order: 3, delivered: 3, work: 4, fish: 0 },
    orderSpot: { place: 'noodle', cursor: 1 },
    funRet: '看了一场电影',
  })
  await b.aj.autoJobCycle({ log: () => {} })
  ok(b.calls.some((c) => /world_go noodle/.test(c)), '外卖没满 → 去看单（去贴单店）')
  ok(b.funN() === 0, '外卖没满 → 不跑去玩')
}

// ② 活全干完、有得玩 → 玩，不发别的 go
{
  const b = build({
    text: '12-09 周三 20:30\n你在：老街旧货市集\n身体：没感到饿\n电动车：停在你身边（电 80%）',
    stats: { order: 6, delivered: 6, work: 4, fish: 0 },
    funRet: '看了一场电影',
  })
  const r = await b.aj.autoJobCycle({ log: () => {} })
  ok(b.funN() === 1, '活全干完 → 调 funStep')
  ok(String(r).includes('电影'), '返回玩的结果')
  ok(!b.calls.some((c) => /world_go/.test(c)), '玩的时候不多发 go')
}

// ③ 活全干完但没得玩 → 按轨道走（不卡死）
{
  const b = build({
    text: '12-09 周三 20:30\n你在：老街旧货市集\n身体：没感到饿\n电动车：停在你身边（电 80%）',
    stats: { order: 6, delivered: 6, work: 4, fish: 0 },
    funRet: null,
  })
  await b.aj.autoJobCycle({ log: () => {} })
  ok(b.funN() === 1, '没得玩也试过一次')
  // 没得玩就该安静待着（不乱发命令），只要别报错、别循环就行
  ok(b.calls.filter((c) => !/world_now/.test(c)).length === 0, '没得玩 → 不乱发命令（不硬找事做）')
}

// ④ 活没干完 → 不玩
{
  const b = build({
    text: '12-09 周三 20:30\n你在：老街旧货市集\n身体：没感到饿\n电动车：停在你身边（电 80%）',
    stats: { order: 3, delivered: 2, work: 1, fish: 0 },
    funRet: '看了一场电影',
  })
  await b.aj.autoJobCycle({ log: () => {} })
  ok(b.funN() === 0, '活没干完 → 不玩')
}

Date.now = realNow
fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
