// 2026-12-11 master 定：每天一个大致日程，优先级写死——
//   ① 外卖 6 单（按各店贴单窗口，早/午/下午/晚四段）
//   ② 零工 4 班（插在外卖窗口外的空档）
//   ③ 剩下随便（钓鱼、菜园、家务、娱乐）
// 目的：不用每轮重新想「今天干什么」，插件和会话都读同一份。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const ORDER_TARGET = 6
export const WORK_TARGET = 4
// 2026-12-11：日程口径一改就升版本号——当天缓存的是旧版，不升版本会一直用旧的。
// 2026-12-12 v6：补下午段（街角咖啡 14:00–16:30、浅滩奶茶 14:00–17:00）。
// v7（2026-12-14 master 定）：日程改成早上/中午/下午/晚上四段，不再把每件事的时长定死。
// v8（2026-12-16 master 定）：没电先就近插电、就近打工，尽可能充满再跑远；不到六成别去海边
export const DAY_PLAN_VERSION = 10

// 贴单窗口（按店实际贴的，来自 shared/资料/外卖贴单时间.md）：
// 早：北坡包子铺 07:00–09:30、街角咖啡 08:30–10:30
// 午：老街面馆 11:00–13:30、湾里人家 11:00–13:30、二食堂 11:00–13:00
// 下午：街角咖啡 14:00–16:30、浅滩奶茶 14:00–17:00
// 晚：老街面馆 17:00–20:00、湾里人家 17:00–20:30、榕下米粉 17:00–20:30、二食堂 17:00–19:00
const ORDER_WINDOWS = [
  { from: 8 * 60, to: 10 * 60 + 30, label: '早段', stores: '北坡包子铺（到 09:30）、街角咖啡 08:30-10:30' },
  { from: 11 * 60, to: 13 * 60 + 30, label: '午段', stores: '二食堂 11-13、老街面馆、湾里人家（到 13:30）' },
  { from: 14 * 60, to: 17 * 60, label: '下午段', stores: '街角咖啡 14:00-16:30、浅滩奶茶 14:00-17:00' },
  { from: 17 * 60, to: 20 * 60 + 30, label: '晚段', stores: '二食堂 17-19、老街面馆（到 20:00）、榕下米粉、湾里人家（到 20:30）' },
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

// 2026-12-14 master 定：每件事要花多久现在不知道，别把时长定死。
// 预排只分四段——早上 / 中午 / 下午 / 晚上，每段写「这段要做什么」，不写几点到几点做完。
// 真正铺轨时看当时钟点，再按实际时间排一节具体轨道（写具体时间在轨道上）。
const SEGMENTS = [
  {
    kind: 'morning', name: '早上', from: 7 * 60 + 30, to: 11 * 60,
    text: '早上（早餐贴单 06:00–10:30：北坡/早春包子铺、街角咖啡）：先去北坡菜园看看，回来吃早饭；在早餐贴单时段内去贴单店看单、有单就送；10:30 一过没单，别再去贴单店，回菜园/充电/就近打工，等 11:00 午饭贴单',
  },
  {
    kind: 'noon', name: '中午', from: 11 * 60, to: 14 * 60,
    // 2026-12-14 master 定：去海边前尽量把 6 单外卖跑满——早段 2 小时 + 午段 2.5 小时够跑；跑不完的留给海边晚段补。
    text: '中午（午饭贴单 11:00–13:30：二食堂、老街面馆、红汤记、榕下米粉、湾里人家）：先吃午饭，再在午市窗口里贴着贴单店看单、有单就送；13:30 一过没单，别再去贴单店，空档充电/就近零工/钓鱼，等 14:00 下午贴单',
  },
  {
    kind: 'afternoon', name: '下午', from: 14 * 60, to: 18 * 60,
    // 2026-12-14 master 定：一趟海边办完；班有就上、招满就钓，钓满一班的时间（1 小时）再回来看，不等。
    text: '下午（下午贴单 14:00–17:00：街角咖啡 14:00–16:30、浅滩奶茶 14:00–17:00（海边）、北门小吃街 16:00 起）：优先去下午贴单的店看单、有单就送；下午贴单店在海边（浅滩奶茶）就送三四单去钓鱼，空档吃饭/充电/办事，17:00 晚饭窗一开就回贴单店看单（别让打工占掉贴单窗）；17:00 一过下午单没了。电不到六成先就近插电、就近打工，尽可能充满再跑远（送外卖/骑车时充不了电，必须车停在充电点才充；别刚插上就拔电去看单/冲单）',
  },
  {
    kind: 'evening', name: '晚上', from: 18 * 60, to: 23 * 60,
    // 2026-12-14 master 定：18:00 海鲜排档贴单，晚段就在海边跑单，跑完钓一会儿收竿回家。
    text: '晚上（晚饭贴单 17:00–20:30：二食堂到 19:00、老街面馆到 20:00、榕下米粉/湾里人家到 20:30、红汤记/海鲜排档/渔火烧烤；夜宵到 23:30：浅滩奶茶、渔火烧烤、北门小吃街）：先去晚上贴单的店看单、有单就送；20:30 后晚饭店陆续收摊就看夜宵店；收摊后再钓鱼或回家，22:00 前收工，23:00 前睡',
  },
]

// 2026-12-19 master 定：贴单时段一过就没单，别再去贴单店白跑——只在时段内去，空档充电/吃饭/打工/钓鱼/菜园。
const DELIVERY_SLOTS = [
  // 2026-12-19 master 定（「截止了就不会有单了，不要再去了」）：饭点收窗以 world_now 店上原文为准——
  // 午市 11:00–13:00、晚市 17:00–19:00 一过就没有单，别再去贴单店；下午 14:00–17:00、夜宵 19:00 后按实测店窗口。
  { from: 6 * 60, to: 10 * 60 + 30, name: '早餐', shops: '早春/北坡包子铺（到 09:30）、街角咖啡（到 10:30）' },
  { from: 11 * 60, to: 13 * 60, name: '午饭', shops: '二食堂、老街面馆、红汤记、湾里人家（13:00 截止）' },
  { from: 14 * 60, to: 17 * 60, name: '下午', shops: '街角咖啡（到 16:30）、浅滩奶茶（海边，到 17:00）、北门小吃街（16:00 起）' },
  { from: 17 * 60, to: 19 * 60, name: '晚饭', shops: '二食堂、老街面馆、湾里人家、榕下米粉、红汤记、海鲜排档（18:00 起）、渔火烧烤、北门小吃街（19:00 截止）' },
  { from: 19 * 60, to: 23 * 60 + 30, name: '夜宵', shops: '红汤记（到 22:30）、浅滩奶茶（到 22:00）、渔火烧烤、海鲜排档、北门小吃街（到 23:30）' },
]

/** 2026-12-19 master 定：现在这个钟点在不在贴单时段、该不该去贴单店。纯函数。 */
export function deliveryNow(nowMs = Date.now()) {
  const m = nowMinBJ(nowMs)
  const open = DELIVERY_SLOTS.filter((s) => m >= s.from && m < s.to)
  if (open.length) {
    const main = open[0]
    const until = Math.max(...open.map((s) => s.to))
    const names = [...new Set(open.map((s) => s.name))].join('/')
    const shops = [...new Set(open.map((s) => s.shops))].join('；')
    // 2026-12-19 master 定：时段之间要衔接、顺路——快收窗时挑顺路去下一段的单，顺路把吃饭/充电/办事一起做了，别空跑
    const left = until - m
    const bridge = left <= 30
      ? '；快收窗了：接单优先挑顺路去下一段要去的地方的单（例：午市尾单送到海边/下午贴单店附近），送完直接进下一段，别空车跑回原点'
      : '；接单顺路为原则：目的地跟下一段要去的方向一致/同区再接，别专程空跑；顺路的吃饭、充电、办事一并做了'
    // 2026-12-19 master 定（浅滩奶茶 0 单后跑北门小吃街、到那儿还关门的教训）：没单不是必须换店跑——
    // 就地看有没有零工/吃饭/充电/钓鱼，就地干活比空跑快；只有「顺路/同区、步行很近」才换店，且换之前先确认那家已在贴单时段开着。
    const noOrder = '没单就地充电/吃饭/办事（零工只在没电充电、窗外或单已满时才打，别拿零工占掉贴单窗），别为了换贴单店空跑；真要换店只换顺路/同区的，先确认那家此时开着且在贴单'
    return { inWindow: true, name: names, until: minToClock(until), text: `现在 ${minToClock(m)} 在${names}贴单时段（到 ${minToClock(until)}）：去该时段贴单的店看单（${shops}），有单就送单，${noOrder}${bridge}` }
  }
  const next = DELIVERY_SLOTS.filter((s) => s.from > m).sort((a, b) => a.from - b.from)[0] || DELIVERY_SLOTS[0]
  const nextText = next.from > m ? `下一段 ${next.name}贴单 ${minToClock(next.from)}–${minToClock(next.to)}` : `下一段 ${next.name}贴单 ${minToClock(next.from)}–${minToClock(next.to)}（明天）`
  return { inWindow: false, name: '', until: '', text: `现在 ${minToClock(m)} 不在贴单时段：没单，别去贴单店白跑；${nextText}（${next.shops}），这段空档用来吃饭/充电/打工/钓鱼/菜园` }
}

/** 按「早上/中午/下午/晚上」四段生成今天的大致日程（不定每件事的时长）。 */
export function buildDayPlan(nowMs = Date.now()) {
  const blocks = SEGMENTS.map((s) => ({ ...s }))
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
    // 写不了就只返回内存版，不挡主流程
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
  // 2026-12-12 修（曾一直显示电量 0%）：Number(null)=0 被当成真 0，没读到就别显示。
  const b = battery === null || battery === undefined || battery === '' ? NaN : Number(battery)
  if (Number.isFinite(b)) {
    if (b >= 60) parts.push(`电量 ${b}%：够去海边钓鱼（骑车 11-13 分钟）`)
    else if (b >= 25) parts.push(`电量 ${b}%：不到六成，先就近插电 + 就近打工/办事，尽可能充满（别跑海边）`)
    else parts.push(`电量 ${b}%：太低，先就近插上充，别出远门`)
  }
  // 2026-12-19 master 定：把「现在这个钟点在不在贴单时段」摆在最前，过了截止点就别去贴单店
  parts.push(deliveryNow(nowMs).text)
  if (cur) parts.push(`${cur.name}（${cur.fromText}-${cur.toText}）：${cur.text}`)
  if (nxt) parts.push(`下一块 ${nxt.fromText}：${nxt.text}`)
  return parts.join('；')
}
