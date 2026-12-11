// 2026-12-11 master 定：每天一个大致日程，优先级写死——
//   ① 外卖 6 单（按各店贴单窗口，早/午/晚三段）
//   ② 零工 4 班（插在外卖窗口外的空档）
//   ③ 剩下随便（钓鱼、菜园、家务、娱乐）
// 目的：不用每轮重新想「今天干什么」，插件和会话都读同一份。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const ORDER_TARGET = 6
export const WORK_TARGET = 4
// 2026-12-11：日程口径一改就升版本号——当天缓存的是旧版（空档只写「零工/自由」），
// 不升版本会一直用旧的，改了代码也看不见。
export const DAY_PLAN_VERSION = 5

// 贴单窗口（世界里的事实，来自外卖贴单时间台账）：早 08:30–10:30、午 11:00–13:30、晚 17:00–20:30
// 贴单窗口（按店实际贴的，来自 shared/资料/外卖贴单时间.md）：
// 早：北坡包子铺 07:00–09:30、街角咖啡 08:30–10:30
// 午：老街面馆 11:00–13:30、湾里人家 11:00–13:30、二食堂 11:00–13:00
// 晚：老街面馆 17:00–20:00、湾里人家 17:00–20:30、榕下米粉 17:00–20:30、二食堂 17:00–19:00
const ORDER_WINDOWS = [
  { from: 8 * 60, to: 10 * 60 + 30, label: '早段', stores: '北坡包子铺（到 09:30）、街角咖啡（08:30–10:30）' },
  { from: 11 * 60, to: 13 * 60 + 30, label: '午段', stores: '二食堂（11–13）、老街面馆、湾里人家（到 13:30）' },
  { from: 17 * 60, to: 20 * 60 + 30, label: '晚段', stores: '二食堂（17–19）、老街面馆（到 20:00）、榕下米粉、湾里人家（到 20:30）' },
]

export function dayPlanFile(yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(yuyuDir, 'day-plan.json')
}

function bjDateKey(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600e3).toISOString().slice(0, 10)
}

function minToClock(m) {
  const h = Math.floor(m / 60)
  const mi = Math.round(m % 60)
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`
}

/** 按固定口径生成今天的块：外卖三段 + 空档零工 + 其余自由。 */
export function buildDayPlan(nowMs = Date.now()) {
  const blocks = []
  blocks.push({ from: 7 * 60 + 30, to: ORDER_WINDOWS[0].from, kind: 'morning', text: '起床、洗漱、吃早饭（边吃边看附近贴单店——包子铺 07:00 就有单，有就记下来），顺路买报纸' })
  let cursor = ORDER_WINDOWS[0].from
  for (const w of ORDER_WINDOWS) {
    if (w.from > cursor) {
      // 2026-12-11 master 定：空档不是「做不做」，是「排什么时间做」——菜园近、钓鱼远，按电量分。
      // 2026-12-11 master 定：空档不是「什么都能做」——这个时段没有贴单店，才去干别的。
      const label = w.label === '午段'
        ? `空档：这会儿没有贴单店（早段刚过、午段还没开）——外卖没满 ${ORDER_TARGET} 单也接不到，就近上零工/办事/翻桶；菜园就在北坡，5 分钟能到就去看一眼`
        : `空档：这会儿没有贴单店——就近零工/菜园/办事（电量 ≥40% 才去水边），外卖等下一个窗口`
      blocks.push({ from: cursor, to: w.from, kind: 'work', text: label })
    }
    blocks.push({ from: w.from, to: w.to, kind: 'order', text: `跑外卖（${w.label} ${minToClock(w.from)}–${minToClock(w.to)}）：开窗的店——${w.stores}；目标一天 ${ORDER_TARGET} 单` })
    cursor = w.to
  }
  if (cursor < 20 * 60 + 30) cursor = 20 * 60 + 30
  blocks.push({ from: cursor, to: 22 * 60, kind: 'work', text: `收尾块 ${minToClock(cursor)}–22:00：贴单店已关（最晚 20:30）——菜园浇水/钓鱼，按电量排（≥40% 去海边钓鱼，骑车 11–13 分钟；<40% 就近菜园或先充），22:00 前收竿回家` })
  blocks.push({ from: 22 * 60, to: 22 * 60 + 40, kind: 'home', text: '收工回家' })
  blocks.push({ from: 22 * 60 + 40, to: 23 * 60, kind: 'sleep', text: '洗漱、歇着、准备睡' })
  return {
    date: bjDateKey(nowMs),
    version: DAY_PLAN_VERSION,
    generatedAt: Number(nowMs),
    orderTarget: ORDER_TARGET,
    workTarget: WORK_TARGET,
    blocks: blocks.map((b) => ({ ...b, fromText: minToClock(b.from), toText: minToClock(b.to) })),
  }
}

export function readDayPlan(nowMs = Date.now(), yuyuDir) {
  try {
    const j = JSON.parse(fs.readFileSync(dayPlanFile(yuyuDir), 'utf8'))
    if (!j || j.date !== bjDateKey(nowMs)) return null
    // 版本对不上就当没有，让 ensureDayPlan 用新口径重生成
    if (Number(j.version || 0) !== DAY_PLAN_VERSION) return null
    return j
  } catch {
    return null
  }
}

export function ensureDayPlan(nowMs = Date.now(), yuyuDir) {
  const have = readDayPlan(nowMs, yuyuDir)
  if (have) return have
  const plan = buildDayPlan(nowMs)
  try {
    const f = dayPlanFile(yuyuDir)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify(plan, null, 2), 'utf8')
  } catch {
    // 写不了就只返回内存版，不拦主流程
  }
  return plan
}

export function nowMinBJ(nowMs = Date.now()) {
  const d = new Date(nowMs + 8 * 3600e3)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

/** 现在落在哪一块。 */
export function currentBlock(plan, nowMs = Date.now()) {
  if (!plan || !Array.isArray(plan.blocks)) return null
  const m = nowMinBJ(nowMs)
  return plan.blocks.find((b) => m >= b.from && m < b.to) || null
}

/** 下一块（当前块之后最近的一块）。 */
export function nextBlock(plan, nowMs = Date.now()) {
  if (!plan || !Array.isArray(plan.blocks)) return null
  const m = nowMinBJ(nowMs)
  return plan.blocks.find((b) => b.from > m) || null
}

/**
 * 注入/提醒用的一行：今天的目标 + 现在该干什么 + 下一件。
 * 只报事实（目标数、时间块），不编完成数——完成数由 day-stats 提供。
 */
export function dayPlanLine(plan, nowMs = Date.now(), stats = null, battery = null) {
  if (!plan) return ''
  const cur = currentBlock(plan, nowMs)
  const nxt = nextBlock(plan, nowMs)
  const parts = [`今日日程：外卖目标 ${plan.orderTarget} 单、零工 ${plan.workTarget} 班，剩下钓鱼和菜园按电量和潮汐排时间`]
  if (stats) {
    const oDone = Math.max(0, Number(plan.orderTarget) - Number(stats.orderLeft ?? plan.orderTarget))
    const wDone = Math.max(0, Number(plan.workTarget) - Number(stats.workLeft ?? plan.workTarget))
    parts.push(`进度：外卖 ${oDone}/${plan.orderTarget}、零工 ${wDone}/${plan.workTarget}`)
  }
  // 2026-12-11 master 定：自由时段不是「做不做」，是「排什么时间做」，电量要算进去
  const b = Number(battery)
  if (Number.isFinite(b)) {
    if (b >= 40) parts.push(`电量 ${b}%：够去海边钓鱼（骑车 11–13 分钟）`)
    else if (b >= 25) parts.push(`电量 ${b}%：不到四成，先充或只去北坡菜园（别跑海边）`)
    else parts.push(`电量 ${b}%：太低，先就近插上充，别出远门`)
  }
  if (cur) parts.push(`现在（${cur.fromText}–${cur.toText}）：${cur.text}`)
  if (nxt) parts.push(`下一块 ${nxt.fromText}：${nxt.text}`)
  return parts.join('；')
}
