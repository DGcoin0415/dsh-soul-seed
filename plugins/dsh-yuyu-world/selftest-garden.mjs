/**
 * 鱼世界 · 菜园固定点自测（2026-12-09 加；2026-12-17 改口径）
 *
 * 现行口径（task-gates.mjs 的 gardenWindow）：
 *  菜园窗 = 10:30–11:00 上午空档 + 20:30–22:00 收尾；
 *  auto-job 在窗口里把「去北坡菜园打理」排进手动待办（一天一次），下一拍由手动待办发 world_go garden。
 * 旧用例还按「早上 8–10 点轨道第一站直接去菜园」断言，四段制/固定点改口径后已过期。
 */
import { makeAutoJob } from './lib/auto-job.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const T_AM = Date.parse('2026-12-09T02:40:00Z')   // UTC 02:40 = 北京 10:40（上午菜园窗）
const T_PM = Date.parse('2026-12-09T12:45:00Z')   // UTC 12:45 = 北京 20:45（收尾菜园窗）
const T_1500 = Date.parse('2026-12-09T07:00:00Z') // UTC 07:00 = 北京 15:00（不在窗）
const realNow = Date.now

function mk(nowText) {
  const calls = []
  const wake = { trackDone: { day: '2026-12-09', kinds: [] }, manualTasks: [] }
  const aj = makeAutoJob({
    callMcpTool: async (name, args) => {
      calls.push(name + ' ' + ((args && args.place) || ''))
      if (name === 'world_now') return nowText
      if (name === 'world_go') return '出发'
      return ''
    },
    AUTO_CHARGE: ['tie-ma'], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => wake,
    saveWake: () => {},
    autoSellStep: async () => null, autoScrapStep: async () => null, funStep: async () => null,
    harvestChargePoints: () => {}, bootLog: () => {}, pickOrderSpot: () => null,
  })
  return { calls, aj, wake }
}

const NOWTXT = '你在：海边·北堤\n电动车：停在铁马修车铺（电还有 69%，在充电）'

// ① 10:40 菜园窗、当天没排过 → 排进手动待办一条
Date.now = () => T_AM
const a = mk(NOWTXT)
await a.aj.autoJobCycle({ log: () => {} })
const seeded = (a.wake.manualTasks || []).filter((t) => t && t.place === 'garden')
ok(seeded.length === 1 && a.wake.gardenSeeded === '2026-12-09', '上午菜园窗（10:40）→ 排进手动待办一条（place garden）')

// ② 下一拍：手动待办里的去菜园变成 world_go
await a.aj.autoJobCycle({ log: () => {} })
ok(a.calls.some((c) => /^world_go garden$/.test(c)), '下一拍发 world_go garden')

// ③ 当天已经排过 → 不再重复排
const b = mk(NOWTXT)
b.wake.gardenSeeded = '2026-12-09'
await b.aj.autoJobCycle({ log: () => {} })
ok(!(b.wake.manualTasks || []).some((t) => t && t.place === 'garden'), '当天已排过 → 不再重复排菜园')

// ④ 15:00 不在菜园窗口 → 不排、不发
Date.now = () => T_1500
const c = mk(NOWTXT)
await c.aj.autoJobCycle({ log: () => {} })
ok(!(c.wake.manualTasks || []).some((t) => t && t.place === 'garden') && !c.calls.some((x) => /world_go garden/.test(x)), '下午 3 点不在菜园窗 → 不排、不硬去')

// ⑤ 晚上收尾窗 20:45 → 也排
Date.now = () => T_PM
const d = mk(NOWTXT)
await d.aj.autoJobCycle({ log: () => {} })
ok((d.wake.manualTasks || []).some((t) => t && t.place === 'garden'), '晚上收尾菜园窗（20:45）→ 排进手动待办')

Date.now = realNow
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
