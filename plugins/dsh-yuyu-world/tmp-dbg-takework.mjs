/**
 * 鱼世界 · 取不了车就去打工自测（2026-12-09 master 定）
 *
 * master 说过：「车取不回来，就地打零工」。以前代码只 log 一句「就地打零工」
 * 然后 return null——嘴上说打，一件没干，一天空转。
 *
 * 另外这个文件也是「改了要验」的现场：20:15–20:27 那 12 分钟，
 * 我改了 de-dup 但进程跑的是老代码，日志照旧刷屏，等于没改。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-work-'))
fs.writeFileSync(statsFile(TMP), JSON.stringify({ day: D, seen: [], workOpen: false, order: 0, delivered: 0, work: 1, fish: 0 }), 'utf8')

const NOW = '12-09 周三 20:30\n你在：海鲜排档\n身体：没感到饿 · 精神不错\n外卖单：order-2895 送一份炒饭，接了 20 分钟内送到，给 12 贝\n电动车：停在铁马修车铺（电还有 100%）\n打零工（world_do 填 work 上一班）：食堂帮工，一班 60 分钟，工钱 35 贝'
const FIND = '· 铁马修车铺 tiema-bike 步行 79 分钟；公交 43 分钟 2 贝；打车 20 分钟 23 贝，到的时候关着门（09:00–19:00）'

const calls = []
const logs = []
let saved = null
const aj = makeAutoJob({
  callMcpTool: async (n, a) => {
    calls.push(n + ':' + ((a && (a.id || a.place)) || ''))
    if (n === 'world_now') return NOW
    if (n === 'world_find') return FIND
    return 'ok'
  },
  AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
  readWake: () => (saved || { trackDone: { day: D, kinds: [] } }),
  saveWake: (w) => { saved = JSON.parse(JSON.stringify(w)) },
  autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
  harvestChargePoints: () => {}, bootLog: () => {}, pickOrderSpot: () => ({ place: '', skipped: 'out-of-window' }),
  yuyuDir: TMP, nowMinOverride: 20 * 60 + 30, todayOverride: D,
})

await aj.autoJobCycle({ log: (m) => logs.push(m) })

// ① 车取不回来（关门）→ 不当场接单
ok(!calls.some((c) => /world_do:order-/.test(c)), '车取不回来 → 不接单')
// ② 但要去打工（这就是以前只说不做的地方）
ok(calls.some((c) => /world_do:work/.test(c)), '车取不回来 → 真的上一班零工（不是只 log）')
ok(logs.some((l) => /就地上一班零工/.test(l)), '日志说清了在打工')
// ③ 外卖整条线标 done（车没了送不了，轨道别再排）
ok(saved && Array.isArray(saved.trackDone?.kinds) && saved.trackDone.kinds.includes('order-check'), '外卖线标 done')
// ④ 记下今天不取车，避免每拍重查
ok(saved && saved.bikeSkipDay === D, '记下今天不取车（避免每拍重查）')

console.log("CALLS", JSON.stringify(calls)); console.log("LOGS", logs.join(" | ")); fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)