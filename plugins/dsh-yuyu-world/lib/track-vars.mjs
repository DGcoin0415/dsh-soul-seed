// 鱼世界 · 轨道变量表 + 次日预排（2026-12-13 master 定）
//
// master 说的机制：
//   ① 前一晚先把明天的轨道预排好，每条都带「假设」（店开着、有电、没下雨）；
//   ② 第二天按预排边走边铺；
//   ③ 出现变量（没单、电不够、店没开门、有人找、身体报警、额度用完、到点），
//      按条件当场拐到「不是原方向」的另一条轨道；
//   ④ 拐过去以后，把这个方向后面的几站也排出来（replanFrom）。
//
// 变量表是从历史日志统计出来的（最近三天 boot.log）：
//   换下一家 151 / 没单 40 / 电只剩 34 / 没开门 13 / 有人找 158 / 门铃 24 / 好友 13
//   身体 1563 / 饿 1437 / 额度 1398 / 限速 109 / 改道 41
// 只挑「真的会改变方向」的进表，别的（重试、失败、排队）由队列自己处理，不占轨道。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildDayPlan } from './day-plan.mjs'
import { CATALOG, srcOk } from './track-catalog.mjs'

/** 变量冷却：同一个变量 30 分钟内不重复提醒（不然每拍都刷）。 */
export const VAR_COOLDOWN_MS = 30 * 60_000

/** 变量表：id / 说法 / 触发条件 / 改道 / 办完是否回原轨道。 */
export const VAR_TABLE = [
  {
    id: 'no-order',
    label: '没单',
    when: /没有单|没单|没有外卖单|没看到单/,
    branch: '换**离当前位置最近**的下一家贴单店；同区 2 家都没单才转零工',
    resume: 'return',
  },
  {
    id: 'closed',
    label: '店没开门',
    when: /(店|铺|馆|场|行)[^\n]{0,6}(没开|没开门)|打烊/,
    branch: '记 10 分钟冷却、换下一站，别在原地等；别再骑去同样时段开窗的下一家',
    resume: 'return',
  },
  {
    id: 'social',
    label: '有人找',
    when: /有人找|门铃|好友申请|有人搭话|私聊|找你/,
    branch: '先应人：一句话问清什么事；赶时间就直说「我赶时间，回头聊」；办完回原轨道',
    resume: 'return',
  },
  {
    id: 'body',
    label: '身体报警',
    when: /很饿|饿得|饿了|很累|困得|生病|受伤|不舒服/,
    branch: '身体优先：就近吃口热的 / 歇一下 / 买药；办完回原轨道。不许硬撑',
    resume: 'return',
  },
  {
    id: 'quota',
    label: '额度用完/限速',
    when: /E_QUOTA|限速|太频繁|额度过|次数用完/,
    branch: '这一类命令停发，换别的类：外卖→零工→钓鱼→菜园，别硬试',
    resume: 'drop',
  },
]

/** 电量低于这个数就是变量（和日程口径一致：<25% 不跑远）。 */
export const LOW_BATTERY_PCT = 25

/** 从 world_now 文本里读电量（读不到返回 null，别当 0）。 */
export function batteryOf(nowText) {
  const m = String(nowText || '').match(/电(?:还有|只剩|量)?\s*(\d+)\s*%/g)
  if (!m || !m.length) return null
  const last = m[m.length - 1].match(/(\d+)/)
  return last ? Number(last[1]) : null
}

/** 现在是不是 22 点以后（该收工回家）。 */
export function isLate(nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + 8 * 3600e3)
  return d.getUTCHours() >= 22
}

/**
 * 从一份 world_now 文本里读出所有变量（纯函数，可自测）。
 * 返回 [{ id, label, branch, resume, line }]，按表顺序；电量/时间两个是算出来的。
 */
export function detectVariables(nowText, nowMs = Date.now()) {
  const text = String(nowText || '')
  const out = []
  const bat = batteryOf(text)
  if (bat !== null && bat < LOW_BATTERY_PCT) {
    out.push({
      id: 'low-battery',
      label: `电不够（${bat}%）`,
      branch: `就近找充电点插上（家里/车行/包子铺），插着这段时间就近上零工；电回到 40% 再跑外卖，别跑远`,
      resume: 'drop',
    })
  }
  for (const v of VAR_TABLE) {
    if (!v.when.test(text)) continue
    out.push({ id: v.id, label: v.label, branch: v.branch, resume: v.resume })
  }
  if (isLate(nowMs) && !out.some((v) => v.id === 'late')) {
    out.push({ id: 'late', label: '到 22 点了', branch: '收工回家：菜园浇水/收东西顺路办完，22:00 前到家插电，今天的活不接了', resume: 'drop' })
  }
  return out.map((v) => ({ ...v, line: branchLine(v) }))
}

/** 一行注入文案：变量 → 改道 → 办完怎么办。 */
export function branchLine(v) {
  if (!v) return ''
  const after = v.resume === 'return' ? '办完回原轨道' : '按新方向接着排'
  return `【变量】${v.label} → 改道：${v.branch}（${after}）`
}

/** 次日预排的假设：每类块靠什么条件成立。 */
const ASSUME = {
  morning: '假设：没下雨、店里开着、车有电',
  order: '假设：这几家店按时贴单、车有电、没下雨',
  work: '假设：附近有招零工的店、外卖没单',
  home: '假设：22 点前收工、路上不堵',
  sleep: '假设：没别的事',
}
/** 假设不成立时走哪条变量轨道。 */
const FALLBACK = {
  morning: 'closed',
  order: 'no-order',
  work: 'no-order',
  home: 'late',
  sleep: 'body',
}

// 2026-12-13 master 定（A1）：预排的每一步都得能变成命令，不许只写一句文字。
// 2026-12-14 晚 master「你看下怎么优化」：以前按 kind 从 catalog 里挑固定 3 个、按 prio 排序，
// 跟那一段的文字对不上（文字写吃早饭/插电/收竿/睡觉，steps 却是泡茶/伸展/看菜单这种凑数的）。
// 现在改成「每段一份顺序配方」：顺序照那段文字走，不再按 prio 重排、不再卡 3 步。
// `@地点` 是字面 go 步骤（不查 catalog）。
const KIND_ACTIONS = {
  // 早上：菜园 → 顺路看单（早饭留在文字里，没有可发的命令）
  morning: ['garden', 'order-check'],
  // 中午：看单跑单
  noon: ['order-check'],
  // 下午：骑车去海边 → 那边找班/钓鱼
  afternoon: ['@beach-n', 'work-find', 'fish'],
  // 晚上：晚段单 → 再钓一会儿 → 收工回家 → 洗澡 → 睡觉（atHome 按 true 算）
  evening: ['order-check', 'fish', '@home', 'bath', 'sleep'],
  order: ['order-check'],
  work: ['work-find', 'work-shift', 'task'],
  fish: ['fish', 'sea-watch'],
  garden: ['garden'],
  home: ['bath', 'clean', 'stretch'],
  sleep: ['sleep', 'bath'],
}

/** make() 要看的上下文：预排时只有「哪类块」这一层信息，别的状态一概不知道，按 false 给。 */
const PLAN_CTX = {
  hour: 12, bat: null, atHome: false, atWork: false, atWater: false,
  hasRod: false, hasWorkHere: false, gardenNeedsWater: false, orderWindow: false,
  orderLeft: null, workLeft: null, homePlace: 'home',
  hungry: false, tired: false, cold: false, sleepy: false, wet: false, dirty: false,
  hasDirtyClothes: false, hasBook: false, bookId: '', hasScrap: false, fishId: '',
  atShop: false, atMarket: false, canBin: false,
  // 2026-12-14 master 抓：菜地几天没去看。预排时不知道当天缺不缺水，先排「去菜地看看」，到场再按提示浇/收。
  gardenVisit: true,
}

/**
 * 按时间块的 kind 从「顺序配方」生成步骤：照那段文字的顺序走，不按 prio 重排、不卡 3 步。
 * 铁规：catalog 条目只用 src 在的；挑不出就跳过；绝不自造 id。
 */
export function stepsForKind(kind) {
  const ids = KIND_ACTIONS[kind]
  if (!Array.isArray(ids) || !ids.length) return []
  // 晚上那一段默认人已经回到家（收工回家→洗澡→睡觉）；其他段按不在家算。
  const ctx = { ...PLAN_CTX, atHome: kind === 'evening' || kind === 'home' || kind === 'sleep' }
  const out = []
  const seen = new Set()
  for (const key of ids) {
    let s = null
    if (String(key).startsWith('@')) {
      const place = String(key).slice(1)
      const label = { 'beach-n': '骑车去海边·北堤', home: '收工回家' }[place] || `去${place}`
      s = { text: label, action: 'go', place }
    } else {
      const it = CATALOG.find((x) => x.id === key)
      // 没出处的（home/charge 这类只给导航的）不进预排，免得写出一句空话。
      if (!it || !srcOk(it)) continue
      let step = null
      try { step = it.make(ctx) } catch { step = null }
      if (!step) continue
      s = { text: String(step.text || it.label || ''), action: step.action }
      if (key === 'sleep') s.text = '到点睡觉'
      if (step.action === 'go') s.place = step.place
      else s.id = step.id
    }
    if (!validStep(s)) continue
    const dupKey = s.action === 'go' ? `go:${s.place}` : `do:${s.id}`
    if (seen.has(dupKey)) continue
    seen.add(dupKey)
    out.push({ i: out.length + 1, ...s })
  }
  return out
}

/** 明天零点起算的一份预排轨道（带假设 + 假设不成立时的兜底变量）。 */
export function buildNextDayPlan(nowMs = Date.now()) {
  const tomorrow = Number(nowMs) + 24 * 3600e3
  const base = buildDayPlan(tomorrow)
  const blocks = base.blocks.map((b) => ({
    ...b,
    assume: ASSUME[b.kind] || '照常',
    fallback: FALLBACK[b.kind] || '',
    // 2026-12-13 master 定（A1）：以前 steps 永远是空的，预排写了就扔；现在按 kind 填实。
    steps: stepsForKind(b.kind),
  }))
  return {
    version: 1,
    date: base.date,
    generatedAt: Number(nowMs),
    orderTarget: base.orderTarget,
    workTarget: base.workTarget,
    blocks,
    vars: VAR_TABLE.map((v) => ({ id: v.id, label: v.label })),
  }
}

export function nextPlanFile(yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(yuyuDir, 'plan-tomorrow.json')
}

// 2026-12-13 master 定（硬约束）：预排里的每一步必须能变成命令——go 要有 place，do 要有 id。
// 只有文字的步骤（老 bug：「在海鲜排档打零工」没 id）以前会写进轨道，执行器发不出去、整条卡死。
// 现在写盘前先过这一道，不合格的直接丢掉，并在 plan.dropped 里留数，别静默。
export function validStep(step) {
  if (!step || typeof step !== 'object') return false
  if (step.action === 'go') return !!String(step.place || '').trim()
  if (step.action === 'do') return !!String(step.id || '').trim() && !/^<.+>$/.test(String(step.id))
  return false
}

/** 把预排里的块过滤一遍：没命令的步骤丢掉，记到 dropped。 */
export function sanitizePlan(plan) {
  if (!plan || !Array.isArray(plan.blocks)) return { plan, dropped: [] }
  const dropped = []
  const blocks = plan.blocks.map((b) => {
    const steps = Array.isArray(b.steps) ? b.steps.filter((s) => {
      const ok = validStep(s)
      if (!ok) dropped.push({ block: b.label || b.id || '', step: s })
      return ok
    }) : []
    return { ...b, steps }
  })
  return { plan: { ...plan, blocks, dropped: dropped.length }, dropped }
}

/** 写次日预排（同一天只写一次；用 memory 里的 date 判重）。 */
export function writeNextDayPlan(nowMs = Date.now(), yuyuDir) {
  try {
    const file = nextPlanFile(yuyuDir)
    const raw = buildNextDayPlan(nowMs)
    const { plan } = sanitizePlan(raw)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(plan, null, 2), 'utf8')
    return plan
  } catch {
    return null
  }
}

/** 读预排；不是明天的就返回 null。 */
export function readNextDayPlan(nowMs = Date.now(), yuyuDir) {
  try {
    const j = JSON.parse(fs.readFileSync(nextPlanFile(yuyuDir), 'utf8'))
    const want = new Date(Number(nowMs) + 24 * 3600e3 + 8 * 3600e3).toISOString().slice(0, 10)
    if (!j || j.date !== want) return null
    return j
  } catch {
    return null
  }
}

/**
 * 读预排：只认 date 等于今天或明天的那份（昨晚 22 点写的明天，过了零点就是今天）。
 * 文件不在、JSON 坏了、日期对不上，一律返回 null，不抛。
 */
export function readTomorrowPlan(nowMs = Date.now(), yuyuDir) {
  try {
    const j = JSON.parse(fs.readFileSync(nextPlanFile(yuyuDir), 'utf8'))
    if (!j || !Array.isArray(j.blocks)) return null
    const today = new Date(Number(nowMs) + 8 * 3600e3).toISOString().slice(0, 10)
    const tomorrow = new Date(Number(nowMs) + 32 * 3600e3).toISOString().slice(0, 10)
    if (j.date === today || j.date === tomorrow) return j
    return null
  } catch {
    return null
  }
}

/**
 * 把预排转成 wake.track 步骤数组（A2）：
 * 只取「还没过」的块（to 在当前时刻之后），按 from 顺序；steps 为空的块直接跳过；
 * 每步带 i / text / action / place|id / blockKind；没命令的步骤丢掉（不硬塞）。
 */
export function planToTrack(plan, nowMs = Date.now()) {
  if (!plan || !Array.isArray(plan.blocks)) return []
  const d = new Date(Number(nowMs) + 8 * 3600e3)
  const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes()
  const blocks = [...plan.blocks].sort((a, b) => Number((a && a.from) || 0) - Number((b && b.from) || 0))
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`
  const out = []
  // 2026-12-14 master 定：预排不写死时长，铺轨时看当下钟点，给每步写上具体时间。
  // 每步先按 10 分钟估，实际以回执为准；到点发现不对再按变量改道。
  let cursor = nowMin
  for (const b of blocks) {
    if (!b || !Number.isFinite(Number(b.to)) || !Number.isFinite(Number(b.from))) continue
    // 2026-12-14 master 定：只铺「现在所在的那一段」——到点了才排这一节，
    // 不把下午、晚上的段提前排出来（那时候还不知道要花多久、状态也变了）。
    if (nowMin < Number(b.from) || nowMin >= Number(b.to)) continue
    if (!Array.isArray(b.steps) || !b.steps.length) continue // 没排出命令的块跳过
    for (const s of b.steps) {
      if (!validStep(s)) continue
      const at = hhmm(Math.max(cursor, nowMin))
      const step = {
        i: out.length + 1,
        at,
        text: `${at} ${String(s.text || b.text || '')}`,
        action: s.action,
        blockKind: b.kind || '',
      }
      if (s.action === 'go') step.place = s.place
      else step.id = s.id
      out.push(step)
      cursor += 10
    }
  }
  return out
}

/**
 * 2026-12-15 修：当天第一次铺预排时，旧轨道怎么处理（纯函数，可自测）。
 * 旧 track 里还有没结束的步（state 不是 done/failed）就不覆盖，等它跑完下一拍再来；
 * 已经全部结束（done/failed）的旧轨道要先清掉再铺——否则昨天的残余会把今天的预排永远挡在外面，
 * 而 planPulledDate 还会被写上，一天都不再重试。
 */
export function planPullDecision(oldTrack, steps) {
  const old = Array.isArray(oldTrack) ? oldTrack : []
  // 2026-12-17 修：handoff（已转交会话、轨道不再取它）也算结束——track-run 早把它当结束跳过，
  // 这里以前只认 done/failed，昨天的 handoff 残步把今天的预排永远挡在门外（wake.json 12-16 两格 handoff → 12-17 整天没铺）。
  const live = old.filter((s) => s && s.state !== 'done' && s.state !== 'failed' && s.state !== 'handoff')
  if (!Array.isArray(steps) || !steps.length) return { pull: false, track: old, why: 'no-steps' }
  if (live.length) return { pull: false, track: old, why: 'track-live' }
  return { pull: true, track: steps, why: 'pulled' }
}

/**
 * 变量改了道，往新方向重排后面几站（纯函数，可自测）。
 * 只给「从现在起要做的 2–3 站」，不重排一整天——原轨道没作废，回得来。
 */
export function replanFrom(varId, nowMs = Date.now()) {
  const at = Number(nowMs)
  const mk = (min, text) => ({ from: min, text })
  const base = isLate(at) ? 22 * 60 : null
  const startMin = base !== null ? base : 0
  const plan = {
    'low-battery': [
      mk(0, '就近找充电点插电'), mk(10, '插着电就近上零工 / 办近处的事'), mk(60, '电回到 40% 再跑外卖'),
    ],
    'no-order': [
      mk(0, '换离当前位置最近的下一家贴单店'), mk(15, '这两家再没单 → 转零工（按工钱挑）'), mk(40, '回原轨道等下一个窗口'),
    ],
    closed: [mk(0, '记 10 分钟冷却，换下一站'), mk(10, '回原轨道（别回头，过 10 分钟可再看）')],
    social: [mk(0, '应人：问清什么事'), mk(3, '回原轨道接着干')],
    body: [mk(0, '就近吃 / 歇 / 买药'), mk(20, '办完回原轨道')],
    quota: [mk(0, '这类命令停发'), mk(5, '换别的类：外卖→零工→钓鱼')],
    late: [mk(0, '收工回家（顺路浇水/收东西）'), mk(40, '到家插电、洗澡、准备睡')],
  }[varId] || [mk(0, '按原轨道继续')]
  return { varId, at, startMin, steps: plan }
}
