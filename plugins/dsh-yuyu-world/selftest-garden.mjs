/**
 * 鱼世界 · 菜园固定点自测（2026-12-09 加）
 *
 * master 定：早上 8–10 点菜园还没打理，就插进轨道第一站。
 * 起因：auto-job 压根没有 garden 这一支，轨道第一站是菜园时只会 log「没有能直接做的事」，
 * 今天「做过」里一直没菜园（自进化 P2 报的就是这个）。
 */
import { makeAutoJob } from './lib/auto-job.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// 把「现在」定在早上 09:00（北京时间）
const FAKE_MS = Date.parse('2026-12-09T01:00:00Z') // UTC 01:00 = 北京 09:00
const realNow = Date.now
Date.now = () => FAKE_MS

function mk(doneKinds, nowText) {
  const calls = []
  const aj = makeAutoJob({
    callMcpTool: async (name, args) => {
      calls.push(name + ' ' + ((args && args.place) || ''))
      if (name === 'world_now') return nowText
      if (name === 'world_go') return '出发'
      return ''
    },
    AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({ trackDone: { day: '2026-12-09', kinds: doneKinds } }),
    saveWake: () => {},
    autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
    harvestChargePoints: () => {}, bootLog: () => {}, pickOrderSpot: () => null,
  })
  return { calls, aj }
}

const NOWTXT = '你在：海边·北堤\n电动车：停在铁马修车铺（电还有 69%，在充电）'

// ① 09:00、菜园没打理过 → 去菜园（哪怕车在充电、轨道把 work 提到第一）
const a = mk([], NOWTXT)
await a.aj.autoJobCycle({ log: () => {} })
ok(a.calls.some((c) => /world_go garden/.test(c)), '早上 9 点、菜园没打理 → 去菜园')

// ② 菜园打理过了 → 不再去
const b = mk(['garden'], NOWTXT)
await b.aj.autoJobCycle({ log: () => {} })
ok(!b.calls.some((c) => /world_go garden/.test(c)), '菜园打理过了 → 不去')

// ③ 人已经在菜园 → 不再发 go（去了就干活，由 places.mjs 接手）
const c = mk([], '你在：北坡菜园\n电动车：停在铁马修车铺（电还有 69%，在充电）')
await c.aj.autoJobCycle({ log: () => {} })
ok(!c.calls.some((x) => /world_go garden/.test(x)), '人已经在菜园 → 不重复发 go')

// ④ 下午 15:00 → 不在菜园窗口，不硬去
const FAKE_PM = Date.parse('2026-12-09T07:00:00Z') // UTC 07:00 = 北京 15:00
Date.now = () => FAKE_PM
const d = mk([], NOWTXT)
await d.aj.autoJobCycle({ log: () => {} })
ok(!d.calls.some((x) => /world_go garden/.test(x)), '下午 3 点 → 不在菜园窗口，不硬去')

Date.now = realNow
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
