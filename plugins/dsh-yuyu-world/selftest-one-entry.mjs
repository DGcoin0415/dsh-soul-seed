/**
 * 鱼世界 · 「一进店就办完」自测（2026-12-09 master 定）
 *
 * master 原话：「一进店就把『看单+接单+送到』算作一次决策，别拆开算」
 *
 * 为什么：今天统计看单 114 次、接单 103 次、空跑 22 次——
 * 一单从「出发」到「接上」要两次唤醒，6 单就吃掉 12+ 次额度，额度根本不够。
 * 改成：出发 → 同一次里拉状态看单 → 有单就接上 → 直接出发送到。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-oe-'))
fs.writeFileSync(statsFile(TMP), JSON.stringify({ day: D, seen: [], workOpen: false, order: 0, delivered: 0, work: 4, fish: 20 }), 'utf8')

const AT_STORE = `12-09 周三 19:00 · 晴 4°C
你在：海鲜排档
身体：没感到饿 · 精神不错
外卖单：
· order-3001 送一份炒饭到老街 3 栋，接了 30 分钟内送到，给 15 贝
· order-3002 送一份烤鱼到湾里 1 栋，接了 50 分钟内送到，给 22 贝
电动车：停在你身边（电 80%）`

function mkJob(nowText) {
  const calls = []
  const logs = []
  const aj = makeAutoJob({
    callMcpTool: async (n, a) => {
      calls.push(n + ':' + String((a && (a.id || a.place)) || ''))
      if (n === 'world_now') return nowText
      return 'ok'
    },
    AUTO_CHARGE: [], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({ trackDone: { day: D, kinds: [] } }),
    saveWake: () => {}, autoSellStep: async () => null, autoScrapStep: async () => null,
    funStep: async () => null, harvestChargePoints: () => {}, bootLog: () => {},
    pickOrderSpot: () => ({ place: 'seafood-stall' }),
    yuyuDir: TMP, nowMinOverride: 19 * 60,
  })
  return { aj, calls, logs }
}

// ① 人还在排档、店里有没有单还不知道（排档不是贴单店）→ 出发后同一次就接上
{
  // 注意：外卖单那一段要在 world_go 之后才出现，模拟「到店才看到」
  let gone = false
  const calls = []
  const logs = []
  const aj = makeAutoJob({
    callMcpTool: async (n, a) => {
      const key = n + ':' + String((a && (a.id || a.place)) || '')
      calls.push(key)
      if (n === 'world_now') return gone ? AT_STORE : AT_STORE.replace(/外卖单：[\s\S]*?电动车/, '电动车')
      if (n === 'world_go') { gone = true; return '出发' }
      return 'ok'
    },
    AUTO_CHARGE: [], AUTO_PICKUP: {}, ZONE_OF: {},
    readWake: () => ({ trackDone: { day: D, kinds: [] } }),
    saveWake: () => {}, autoSellStep: async () => null, autoScrapStep: async () => null,
    funStep: async () => null, harvestChargePoints: () => {}, bootLog: () => {},
    pickOrderSpot: () => ({ place: 'seafood-stall' }),
    yuyuDir: TMP, nowMinOverride: 19 * 60,
  })
  await aj.autoJobCycle({ log: (m) => logs.push(m) })
  ok(calls.some((c) => /world_go:seafood-stall/.test(c)), '出发去店里')
  ok(calls.some((c) => /world_do:order-/.test(c)), '到店后当场接单（同一次决策，不等到下次唤醒）')
  ok(logs.some((l) => /到店看到 \d+ 单，接了 order-/.test(l)), '日志说清了「到店看到几单、接了哪单」')
}

// ② 挑单按「时间够挑最贵」：22 贝 > 15 贝
{
  const { aj, calls } = mkJob(AT_STORE)
  await aj.autoJobCycle({ log: () => {} })
  const picked = calls.find((c) => /world_do:order-/.test(c))
  ok(/order-3002/.test(String(picked)), `接了贵的那单（${picked}）`)
}

// ③ 到店没单 → 说清「没单」，不乱接
{
  const NO_ORDER = AT_STORE.replace(/外卖单：[\s\S]*?电动车/, '电动车')
  const { aj, calls, logs } = mkJob(NO_ORDER)
  await aj.autoJobCycle({ log: (m) => logs.push(m) })
  ok(!calls.some((c) => /world_do:order-/.test(c)), '没单不硬接')
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)