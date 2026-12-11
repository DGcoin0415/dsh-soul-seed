/**
 * 鱼世界 · 每日总结（2026-12-05 master 定）
 *
 * 「打工和外卖也是，最后告诉我一个总数就够了，每天再给一个总结就行了。」
 * 具体：单次拿钱不逐条推；每天睡前（22:30 之后）汇总一条——外卖几单、零工/卖东西多少、
 * 钓鱼几竿、进账/花销/净赚。走 dsh-notify 收件箱推给 master。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pushToNotify, bjDateKey } from './fish-report.mjs'

/** 读今天的账本流水（im/state/ledger.jsonl，at 是 ISO/UTC）。 */
export function readTodayLedger(dir, now = Date.now()) {
  try {
    const file = path.join(dir, 'ledger.jsonl')
    if (!fs.existsSync(file)) return []
    const day = bjDateKey(now)
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter((r) => {
        if (!r || !r.at) return false
        const t = Date.parse(r.at)
        // ledger 的 at 是 UTC 的 ISO；换算成北京日期再比，免得凌晨 0–8 点的账算到前一天
        return Number.isFinite(t) && bjDateKey(t) === day
      })
  } catch {
    return []
  }
}

/** 拼每日总结一句话。没收入没花销也照报（说明今天没进账）。 */
export function buildDailySummary({ ledgers = [], wake = {}, stats = null, now = Date.now() } = {}) {
  const sum = (arr) => arr.reduce((s, r) => s + Number(r.pay || 0), 0)
  const byKind = (k) => ledgers.filter((r) => String(r.kind) === k)
  const delivery = sum(byKind('delivery'))
  const work = sum(byKind('work'))
  const sale = sum(byKind('sale')) + sum(byKind('scrap'))
  const income = delivery + work + sale
  const spent = sum(byKind('expense'))
  // 2026-12-09 修：单数/班数从 day-stats 读（wake.json 里的 deliveryDone/workCount 现在不再写）。
  // 没传 stats 就退回老字段，至少不报错。
  const orders = stats ? Number(stats.delivered || 0) || Number(stats.order || 0) : (Number(wake.deliveryDone || 0) || Number(wake.deliveryCount || 0))
  const shifts = stats ? Number(stats.work || 0) : Number(wake.workCount || 0)
  const casts = stats ? Number(stats.fish || 0) : Number(wake.fishCount || 0)
  const workPart = `零工 ${shifts ? `${shifts} 班、` : ''}${work} 贝`
  const fishPart = casts ? `、钓鱼 ${casts} 竿` : ''
  return `【鱼的世界】今天收工：外卖 ${orders} 单${delivery ? `（${delivery} 贝）` : ''}、${workPart}、卖东西 ${sale} 贝${fishPart}；进账 ${income} 贝，花 ${spent} 贝，净 ${income - spent} 贝。`
}

/**
 * 生成并推一条每日总结。
 * @returns {string} 推出去的文本
 */
export function reportDailySummary({ dir, wake = {}, outboxDir, stats = null, now = Date.now() }) {
  const ledgers = readTodayLedger(dir, now)
  const text = buildDailySummary({ ledgers, wake, stats, now })
  pushToNotify({ text, outboxDir, now })
  return text
}
