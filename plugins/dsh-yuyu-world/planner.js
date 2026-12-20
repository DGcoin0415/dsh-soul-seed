// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-yuyu-world / planner.js — 当日自动排日程（纯本地，不调模型）
 *
 * 流程：读 ~/.dsh/yuyu/tasks.json（米萨每天写的清单，找不到就用 任务.md 兜底）
 *      → world_find 查地点营业时间 / 路程 → 从「现在」往后排 → 写 today-plan.json + plan.json
 *
 * 设计要点：
 * - 不写死任何钟点：开始时间一律从当前时刻往后推；只有睡觉点（sleepAt）是配置的硬边界。
 * - 只排、只提醒；绝不执行 world_go / world_do / world_say，动作由会话里的米萨做。
 * - 全包 try/catch，失败只记日志，不影响插件其它部分。
 * - 纯函数（解析 / 抽营业时间 / 排程 / 裁边界 / 幂等 key）全部导出，selftest.mjs 可离线跑。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

const BJ_OFFSET = 8 * 3600_000
const pad2 = (n) => String(n).padStart(2, '0')

// ------------------------------------------------------------------ 时间工具
export function bjParts(ms) {
  const t = new Date(Number(ms) + BJ_OFFSET)
  return {
    y: t.getUTCFullYear(),
    mo: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
  }
}

export function bjDateKey(ms) {
  const p = bjParts(ms)
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`
}

export function clockMinutes(ms) {
  const p = bjParts(ms)
  return p.h * 60 + p.mi
}

/** "16:40" / "9:5" → 分钟数；认不出返回 null。 */
export function parseHHMM(text) {
  const m = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/.exec(String(text == null ? '' : text).trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/** 分钟数 → "HH:MM"（跨 24 小时按天回绕）。 */
export function minToClock(min) {
  const n = Number(min)
  if (!Number.isFinite(n)) return '--:--'
  const t = ((Math.round(n) % 1440) + 1440) % 1440
  return `${pad2(Math.floor(t / 60))}:${pad2(t % 60)}`
}

const positive = (v, fallback) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

// ------------------------------------------------------------------ 配置
export const DEFAULT_PLANNER_CONFIG = {
  enabled: true,
  // 睡觉硬边界：任何条目结束时间都不能晚于 sleepAt - homeBufferMin
  sleepAt: '23:00',
  // 早上起床就能推（社交事件推送用；排程本身从「现在」算）
  dayStart: '08:30',
  // 到店缓冲：截止 = 关门 - 路程 - bufferMin
  bufferMin: 10,
  // 收尾回家缓冲：最晚结束 = sleepAt - homeBufferMin
  homeBufferMin: 20,
  maxItems: 3,
  minGapMin: 15,
  estimateMin: 30,
  // 到点提醒提前量
  remindAheadMin: 0,
  // 查不到路程时按步行 10 分钟估
  defaultTravelMin: 10,
  // 空档填「跑外卖 / 打零工」的上限
  maxFillers: 3,
  fillers: [
    // windows：只有落在这个时段里才排（分钟）。
    // 2026-12-09 master 定：零工排最后，空档只填外卖（原来这里还塞「打零工」，把零工排到外卖前面了）。
    // 窗口照实际贴单时间：早餐店 06:00–10:30、午饭 11:00–13:30、晚饭到夜宵 17:00–23:30（渔火 19:00–23:30）。
    { id: 'delivery', text: '跑外卖', durationMin: 50, prefer: '', windows: [[360, 630], [660, 810], [1020, 1410]] },
  ],
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const d = DEFAULT_PLANNER_CONFIG
  const fillers = Array.isArray(src.fillers)
    ? src.fillers
        .filter((x) => x && typeof x === 'object')
        .map((x, i) => ({
          id: String(x.id || `filler${i + 1}`).trim() || `filler${i + 1}`,
          text: String(x.text || '跑零活').trim(),
          durationMin: positive(x.durationMin, 50),
          prefer: String(x.prefer || '').trim(),
          maxPerDay: positive(x.maxPerDay, 2),
          // 允许时段：[[startMin, endMin], ...]；空数组 = 不限时
          windows: Array.isArray(x.windows)
            ? x.windows
                .filter((w) => Array.isArray(w) && w.length === 2 && Number.isFinite(Number(w[0])) && Number.isFinite(Number(w[1])))
                .map((w) => [Number(w[0]), Number(w[1])])
            : [],
        }))
    : d.fillers.map((x) => ({ ...x, maxPerDay: 2, windows: x.windows || [] }))
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : d.enabled,
    sleepAt: parseHHMM(src.sleepAt) == null ? d.sleepAt : String(src.sleepAt).trim(),
    dayStart: parseHHMM(src.dayStart) == null ? d.dayStart : String(src.dayStart).trim(),
    bufferMin: positive(src.bufferMin, d.bufferMin),
    homeBufferMin: positive(src.homeBufferMin, d.homeBufferMin),
    maxItems: positive(src.maxItems, d.maxItems),
    minGapMin: positive(src.minGapMin, d.minGapMin),
    estimateMin: positive(src.estimateMin, d.estimateMin),
    remindAheadMin: positive(src.remindAheadMin, d.remindAheadMin),
    defaultTravelMin: positive(src.defaultTravelMin, d.defaultTravelMin),
    maxFillers: Math.max(0, Number.isFinite(Number(src.maxFillers)) ? Number(src.maxFillers) : d.maxFillers),
    fillers,
    // 社交：只备忘、不排时间（2026-11-29 master 定稿）
    socialPushMaxPerDay: positive(src.socialPushMaxPerDay, 40),
  }
}

// ------------------------------------------------------------------ 路径（都能用环境变量覆盖）
export function plannerPaths(env = process.env) {
  const home = os.homedir()
  const dirOverride = String(env.DSH_YUYU_HOME || '').trim()
  const dir = dirOverride ? path.resolve(dirOverride) : path.join(home, '.dsh', 'yuyu')
  const wsOverride = String(env.DSH_YUYU_WORKSPACE || '').trim()
  const workspace = wsOverride ? path.resolve(wsOverride) : path.join(home, '.dsh', 'im')
  const tasksJsonOverride = String(env.DSH_YUYU_TASKS_FILE || '').trim()
  const tasksMdOverride = String(env.DSH_YUYU_TASKS || '').trim()
  return {
    dir,
    config: path.join(dir, 'planner.json'),
    plan: path.join(dir, 'plan.json'),
    todayPlan: path.join(dir, 'today-plan.json'),
    tasksJson: tasksJsonOverride ? path.resolve(tasksJsonOverride) : path.join(dir, 'tasks.json'),
    tasksMd: tasksMdOverride ? path.resolve(tasksMdOverride) : path.join(workspace, '任务.md'),
  }
}

// ------------------------------------------------------------------ 任务解析
/** 从文本里猜区名（大学城 / 老城区 / 码头区 …）。 */
export function guessArea(text) {
  const s = String(text || '')
  const paren = /[（(]([^）)]{1,8})[）)]/.exec(s)
  if (paren && /(区|城|街|镇|村|岛|园)$/.test(paren[1].trim())) return paren[1].trim()
  const m = /([\u4e00-\u9fa5]{2,5}(?:大学城|老城区|新城区|码头区|商业区|住宅区|工业区|景区|渔村))/.exec(s)
  if (m) return m[1]
  const m2 = /([\u4e00-\u9fa5]{2,4}(?:区|城|镇|村|岛|街|园))/.exec(s)
  return m2 ? m2[1] : ''
}

/** 一条 tasks.json 条目 → 标准形状；缺字段补默认；不合法返回 null。 */
export function normalizeTask(raw, index = 0, cfg = DEFAULT_PLANNER_CONFIG) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = String(raw.text == null ? raw.title == null ? '' : raw.title : raw.text).replace(/\s+/g, ' ').trim()
  if (!text) return null
  // 2026-12-09 修：tasks.json 里的开发/规则条目也不排（跟 任务.md 同一套判据）
  if (isDevTask(text)) return null
  const place = String(raw.place == null ? '' : raw.place).trim()
  const area = String(raw.area == null ? '' : raw.area).trim() || guessArea(`${place} ${text}`)
  return {
    id: String(raw.id == null ? '' : raw.id).trim() || `t${index + 1}`,
    kind: String(raw.kind == null ? 'task' : raw.kind).trim() || 'task',
    text,
    place,
    area,
    priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 5,
    // 没给就用配置里的 estimateMin（排程时再取）
    estimateMin: Number.isFinite(Number(raw.estimateMin)) && Number(raw.estimateMin) > 0 ? Number(raw.estimateMin) : null,
    travelMin: Number.isFinite(Number(raw.travelMin)) && Number(raw.travelMin) > 0 ? Number(raw.travelMin) : null,
    dueAt: raw.dueAt == null || String(raw.dueAt).trim() === '' ? null : String(raw.dueAt).trim(),
    note: String(raw.note == null ? '' : raw.note).trim(),
    date: String(raw.date == null ? '' : raw.date).trim(),
  }
}

/**
 * 解析 tasks.json（米萨每天写的那份）。
 * 只认 date 等于今天（或没写 date）的条目；坏输入降级为空计划 + 记 error。
 */
export function parseTasksDocument(raw, todayKey, cfg = DEFAULT_PLANNER_CONFIG) {
  const out = { date: '', items: [], error: '', ok: true, source: 'tasks.json' }
  try {
    if (raw == null) return { ...out, ok: false, error: 'tasks.json 是空的' }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...out, ok: false, error: 'tasks.json 顶层不是对象' }
    }
    const date = String(raw.date == null ? '' : raw.date).trim().slice(0, 10)
    out.date = date
    if (date && date !== todayKey) {
      return { ...out, ok: true, items: [], error: `tasks.json 是 ${date} 的，不是今天` }
    }
    const list = Array.isArray(raw.items) ? raw.items : []
    const items = []
    list.forEach((x, i) => {
      const t = normalizeTask(x, i, cfg)
      if (!t) return
      // 单条自带日期：只留今天 / 逾期（空日期也留）
      if (t.date) {
        const d = t.date.slice(0, 10)
        if (d > todayKey) return
      }
      items.push(t)
    })
    out.items = items
    if (!Array.isArray(raw.items)) out.error = 'items 不是数组，按空计划处理'
    return out
  } catch (e) {
    return { ...out, ok: false, items: [], error: `tasks.json 解析失败：${e?.message || e}` }
  }
}

const MD_DATE = /\[?\b(20\d{2})-(\d{1,2})-(\d{1,2})\b\]?/
const MD_SHORT_DATE = /(?<![\d-])\b(\d{1,2})-(\d{1,2})\b(?![\d-])/

/**
 * 任务.md 兜底解析：`- ` / `- [ ]` / `* ` / `1. ` 开头的待办。
 * 带「今天」的必收，带更早日期（逾期）的收，带「明天」/未来日期的跳过，没日期也收。
 */
export function parseTaskMarkdown(md, todayKey, cfg = DEFAULT_PLANNER_CONFIG) {
  const out = { date: todayKey, items: [], error: '', ok: true, source: '任务.md' }
  try {
    const text = String(md == null ? '' : md)
    if (!text.trim()) return out
    const [ty, tmo, td] = String(todayKey).split('-').map((x) => Number(x))
    const todayUtc = Date.UTC(ty, tmo - 1, td)
    const lines = text.split(/\r?\n/)
    let n = 0
    let inPausedSection = false // 2026-12-09 修：## 暂停 下面的条目不排（MC 米萨城这种「先不管」的也在里面）
    for (const line of lines) {
      const head = /^\s*#{2,3}\s*(.+)$/.exec(line)
      if (head) {
        inPausedSection = /暂停/.test(head[1])
        continue
      }
      if (inPausedSection) continue
      const m = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line)
      if (!m) continue
      let body = m[1].trim()
      if (!body) continue
      // 已勾掉的、划掉的跳过
      if (/^\[[xX✓]\]/.test(body)) continue
      body = body.replace(/^\[[ xX✓]?\]\s*/, '').trim()
      if (!body) continue
      // 状态词跳过
      if (/^(已办|已完成|作废|取消)/.test(body)) continue
      let dayKind = 'none'
      let tagDate = ''
      const dm = MD_DATE.exec(body)
      if (dm) {
        tagDate = `${dm[1]}-${pad2(Number(dm[2]))}-${pad2(Number(dm[3]))}`
      } else {
        const sm = MD_SHORT_DATE.exec(body)
        if (sm && ty) tagDate = `${ty}-${pad2(Number(sm[1]))}-${pad2(Number(sm[2]))}`
      }
      if (tagDate) {
        const [y, mo, d] = tagDate.split('-').map((x) => Number(x))
        const ts = Date.UTC(y, mo - 1, d)
        if (ts > todayUtc) continue // 明天及以后
        dayKind = ts < todayUtc ? 'overdue' : 'today'
      } else if (/明天|明早|明晚|后天/.test(body)) {
        continue
      } else if (/今天|今晚|今日/.test(body)) {
        dayKind = 'today'
      } else if (/昨天|前天|逾期|过期/.test(body)) {
        dayKind = 'overdue'
      }
      // 2026-12-09 修：撤掉/作废/不用了的条目不排
      if (/撤掉|撤了|作废|取消了|不用管|别管了/.test(body)) {
        out.skipped = out.skipped || []
        out.skipped.push({ text: body.slice(0, 60), reason: '已撤/作废，不排' })
        continue
      }
      // 2026-12-09 修：暂停区的条目不排（〔暂停〕/暂停/暂且不动）
      if (/^〔?暂停|^暂停[:：]|先不动|暂不排/.test(body)) {
        out.skipped = out.skipped || []
        out.skipped.push({ text: body.slice(0, 60), reason: '暂停条目，不排' })
        continue
      }
      // 2026-12-09 修：开发/规则类条目不进游戏日程（它们不是「去哪做什么」的活）
      if (isDevTask(body)) {
        out.skipped = out.skipped || []
        out.skipped.push({ text: body.slice(0, 60), reason: '开发/规则条目，不按游戏活排' })
        continue
      }
      const place = extractPlace(body)
      const area = guessArea(`${place} ${body}`)
      const priority = dayKind === 'overdue' ? 1 : dayKind === 'today' ? 2 : 3
      out.items.push({
        id: `md${++n}`,
        kind: 'task',
        text: body.replace(/^[（(][^）)]{1,10}[）)]\s*/, '').trim(),
        place,
        area,
        priority,
        estimateMin: null,
        travelMin: null,
        dueAt: null,
        note: '',
        date: '',
        sourceLine: line.trim(),
      })
    }
    return out
  } catch (e) {
    return { ...out, ok: false, items: [], error: `任务.md 解析失败：${e?.message || e}` }
  }
}

/** 尽量从一句话里抽出地点名。 */
// 2026-12-09 修（假地名）：只认台账里真有的地点名。开发条目的正文里出现「医院/理发/网吧」
// 这种词，以前会被当成地名排进日程（12-08 排出「去医院」，今天 09:22 又提醒「打车 7 分钟 30 贝」）。
let __knownPlaces = null
function knownPlaces() {
  if (__knownPlaces) return __knownPlaces
  const s = new Set()
  const add = (v) => { if (v && v.name) s.add(String(v.name)) }
  try { for (const v of Object.values(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'place-ids.json'), 'utf8')) || {})) add(v) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/planner.js", e) }
  try {
    const db = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'place-actions.json'), 'utf8'))
    for (const v of Object.values((db && db.nearby) || {})) add(v)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/planner.js", e) }
  __knownPlaces = s
  return s
}
function isKnownPlace(name) {
  const known = knownPlaces()
  const n = String(name || '').trim()
  if (!n) return false
  if (!known.size) return true // 台账还没有，别一刀切
  // 2026-12-09 修（窄判据）：原来用双向子串匹配，搜「北坡」会同时命中
  // 「北坡菜园」和「北坡包子铺」，派活可能落错地方。改成先精确、再唯一前缀。
  for (const k of known) if (k === n) return true
  const prefixed = [...known].filter((k) => k.startsWith(n) || n.startsWith(k))
  return prefixed.length === 1
}
export function extractPlace(text) {
  const s = String(text || '')
  const at = /@([^\s，,。；;、]{2,20})/.exec(s)
  if (at && isKnownPlace(at[1])) return at[1]
  const verb = /(?:去|到|在|往)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,12}?)(?=[问看买吃拿找办取送学做练逛聊剪修换寄交报]|$|，|,|。|；|;|、)/.exec(s)
  if (verb) {
    // 「去北坡菜园浇水」这种，把尾巴上的动作词剥掉再认（2026-12-09）
    const cand = verb[1].replace(/(浇水|除草|捉虫|施肥|收菜|卖菜|吃饭|买菜|上班|打工|钓鱼|看书|挑水|播种|盖膜)$/u, '').trim()
    if (cand && isKnownPlace(cand)) return cand
  }
  const named = /(?:车行|修车铺|图书馆|菜地|超市|商场|夜市|食堂|码头|海边|公园|健身房|理发店|药房|银行|邮局|公司|网吧|电影院|咖啡|饭店|小卖部)/.exec(s)
  if (named && isKnownPlace(named[0])) return named[0]
  return ''
}

/** 开发/规则类条目：不按游戏里的活排（2026-12-09 修）。 */
export function isDevTask(text) {
  const s = String(text || '')
  return /插件|代码|执行器|接口|自测|重构|规则|任务\.md|任务表|\.mjs\b|\.js\b|\.md\b|lib[\\/]|grep|因果|注入|轨道|planner|wake-|world_|判据|字段|脚本|sql|api|mock|dsh-|根页|细则|接续|审批|配置|部署|编译/u.test(s)
}

// ------------------------------------------------------------------ 营业时间 / 路程抽取
const TRAVEL_MODES = [
  ['步行', /步行\s*(\d{1,3})\s*分钟/],
  ['公交', /公交\s*(\d{1,3})\s*分钟/],
  ['地铁', /地铁\s*(\d{1,3})\s*分钟/],
  ['打车', /打车\s*(\d{1,3})\s*分钟/],
  ['骑车', /骑车\s*(\d{1,3})\s*分钟/],
]

/**
 * 把 world_find 的文本解析成 { closesMin, allDay, closed, travelMin, travelText, fare, shiftsLeft }。
 * 抽不到就返回空（排程时当不限时、路程按 defaultTravelMin 估）。
 */
export function parseBusinessText(text) {
  const s = String(text == null ? '' : text)
  const out = {
    raw: s,
    closed: false,
    allDay: false,
    closesMin: null,
    opensMin: null,
    travel: {},
    travelMin: null,
    travelMode: '',
    travelText: '',
    fare: null,
    shiftsLeft: null,
  }
  try {
    if (!s.trim()) return out
    if (/现在关着|已经关门|已关门|打烊了|歇业|关门了|不营业/.test(s)) out.closed = true
    if (/全天开放|24\s*小时|全天营业|通宵/.test(s)) out.allDay = true
    const closePatterns = [
      /营业(?:到|至|时间[^0-9]{0,6})\s*([01]?\d|2[0-3])[:：]([0-5]\d)/,
      /([01]?\d|2[0-3])[:：]([0-5]\d)\s*(?:关门|打烊|结束营业|收摊)/,
      /(?:关门|打烊|收摊)(?:时间)?[^0-9]{0,6}([01]?\d|2[0-3])[:：]([0-5]\d)/,
    ]
    for (const re of closePatterns) {
      const m = re.exec(s)
      if (m) {
        out.closesMin = Number(m[1]) * 60 + Number(m[2])
        break
      }
    }
    const openM = /(?:营业时间|开门|开门时间)[^0-9]{0,6}([01]?\d|2[0-3])[:：]([0-5]\d)/.exec(s)
    if (openM) out.opensMin = Number(openM[1]) * 60 + Number(openM[2])
    let best = null
    for (const [mode, re] of TRAVEL_MODES) {
      const m = re.exec(s)
      if (!m) continue
      const min = Number(m[1])
      out.travel[mode] = min
      if (!best || min < best.min) best = { mode, min }
    }
    if (best) {
      out.travelMin = best.min
      out.travelMode = best.mode
      const fareM = /(\d{1,4})\s*贝/.exec(s)
      out.fare = fareM ? Number(fareM[1]) : null
      out.travelText = `${best.mode} ${best.min} 分钟${best.mode === '打车' && out.fare != null ? ` ${out.fare} 贝` : ''}`
    }
    const shiftM = /(?:还能上|还剩|还能接)\s*(\d{1,2})\s*班/.exec(s)
    if (shiftM) out.shiftsLeft = Number(shiftM[1])
    return out
  } catch {
    return out
  }
}

function lookupBusiness(business, task) {
  const map = business && typeof business === 'object' ? business : {}
  const keys = [task.place, task.area].filter(Boolean)
  for (const k of keys) if (map[k]) return map[k]
  return null
}

// ------------------------------------------------------------------ 排程（核心纯函数）
function scheduleSort(a, b) {
  return a.deadline - b.deadline || a.task.priority - b.task.priority || String(a.task.id).localeCompare(String(b.task.id))
}

/**
 * computePlan：从 nowMs 往后排。
 * @returns {{dateKey, nowMin, sleepMin, hardEnd, items, dropped, socialMemo, planText, config}}
 */
export function computePlan({ nowMs = Date.now(), tasks = [], business = {}, config = DEFAULT_PLANNER_CONFIG } = {}) {
  const cfg = normalizeConfig(config)
  const dateKey = bjDateKey(nowMs)
  const nowMin = clockMinutes(nowMs)
  const sleepMin = parseHHMM(cfg.sleepAt) == null ? 23 * 60 : parseHHMM(cfg.sleepAt)
  const dayStartMin = parseHHMM(cfg.dayStart) == null ? 7 * 60 : parseHHMM(cfg.dayStart)
  // 排程锚点：凌晨生成也不往夜里排活，最早从 dayStart 起（2026-11-30 master 定）
  const anchorMin = Math.max(nowMin, dayStartMin)
  const hardEnd = sleepMin - cfg.homeBufferMin
  const dropped = []
  const socialMemo = []
  const pending = []

  for (const rawTask of Array.isArray(tasks) ? tasks : []) {
    const t = normalizeTask(rawTask, pending.length, cfg)
    if (!t) continue
    // 社交条目只当备忘，不排时间（2026-11-29 定稿）
    if (t.kind === 'social') {
      socialMemo.push(t)
      continue
    }
    const b = lookupBusiness(business, t)
    const travelMin = Number.isFinite(t.travelMin) ? t.travelMin : b && Number.isFinite(b.travelMin) ? b.travelMin : cfg.defaultTravelMin
    const estimateMin = Number.isFinite(t.estimateMin) ? t.estimateMin : cfg.estimateMin
    if (b && b.closed) {
      dropped.push({ ...t, reason: '现在关着，改天再办' })
      continue
    }
    const closesMin = b && Number.isFinite(b.closesMin) ? b.closesMin : null
    const deadline = closesMin == null ? Infinity : closesMin - travelMin - cfg.bufferMin
    pending.push({ task: t, travelMin, estimateMin, closesMin, deadline })
  }

  pending.sort(scheduleSort)

  const items = []
  let cursor = anchorMin

  for (const p of pending) {
    const t = p.task
    if (items.length >= cfg.maxItems) {
      dropped.push({ ...t, reason: `超过单日上限 ${cfg.maxItems} 件，留明天` })
      continue
    }
    // 现在出发都赶不上关门前到店 → 直接裁掉
    if (p.closesMin != null && anchorMin + p.travelMin + cfg.bufferMin > p.closesMin) {
      dropped.push({ ...t, reason: `今天来不及，留明天（${minToClock(p.closesMin)} 关门）` })
      continue
    }
    const startMin = Math.max(cursor, anchorMin)
    const arriveMin = startMin + p.travelMin
    // 关门时间截断：干活时间不超过关门点
    let estimateMin = p.estimateMin
    let truncated = false
    if (p.closesMin != null && arriveMin + estimateMin > p.closesMin) {
      const shrunk = p.closesMin - arriveMin
      if (shrunk < 5) {
        dropped.push({ ...t, reason: `排到会赶不上关门（${minToClock(p.closesMin)}），留明天` })
        continue
      }
      estimateMin = shrunk
      truncated = true
    }
    const endMin = arriveMin + estimateMin
    // 睡觉硬边界：结束必须 ≤ sleepAt - homeBufferMin
    if (endMin > hardEnd) {
      dropped.push({ ...t, reason: `今天来不及，留明天（${minToClock(sleepMin)} 前要回家睡觉）` })
      continue
    }
    items.push({
      id: t.id,
      kind: 'task',
      text: t.text,
      place: t.place,
      area: t.area,
      priority: t.priority,
      startMin,
      endMin,
      departMin: startMin,
      arriveMin,
      remindMin: Math.max(0, startMin - cfg.remindAheadMin),
      travelMin: p.travelMin,
      travelText: (business && lookupBusiness(business, t)?.travelText) || `约 ${p.travelMin} 分钟`,
      estimateMin,
      closesMin: p.closesMin,
      truncated,
      status: 'pending',
      source: t.sourceLine ? '任务.md' : 'tasks.json',
    })
    cursor = endMin + cfg.minGapMin
  }

  items.sort((a, b) => a.startMin - b.startMin)

  // ---- 空档填 filler（跑外卖 / 打零工）
  const fillerItems = fillGaps({ items, nowMin: anchorMin, hardEnd, cfg, business })
  const all = items.concat(fillerItems).sort((a, b) => a.startMin - b.startMin)

  const plan = {
    version: 1,
    date: dateKey,
    nowMin,
    anchorMin,
    sleepMin,
    hardEnd,
    items: all,
    dropped,
    socialMemo,
    config: cfg,
    generatedAt: Number(nowMs),
  }
  plan.planText = buildPlanText(plan)
  return plan
}

/** 在固定条目的空隙里塞 filler：不重叠、不越睡觉边界、不占收尾回家那段。 */
export function fillGaps({ items = [], nowMin, hardEnd, cfg, business = {} }) {
  const out = []
  const bounds = []
  let prevEnd = nowMin
  for (const it of items) {
    if (it.startMin > prevEnd) bounds.push({ start: prevEnd, end: it.startMin, after: it.area || '' })
    prevEnd = Math.max(prevEnd, it.endMin)
  }
  if (hardEnd > prevEnd) bounds.push({ start: prevEnd, end: hardEnd, after: items.length ? items[items.length - 1].area || '' : '' })

  const used = new Map()
  let total = 0
  for (const gap of bounds) {
    if (total >= cfg.maxFillers) break
    let cursor = gap.start
    // 同区顺路优先
    const order = cfg.fillers
      .map((f, i) => ({ f, i, same: gap.after && f.prefer && String(f.prefer).includes(gap.after) ? 0 : 1 }))
      .sort((a, b) => a.same - b.same || a.i - b.i)
    let placed = true
    while (placed && total < cfg.maxFillers) {
      placed = false
      for (const cand of order) {
        const f = cand.f
        if (total >= cfg.maxFillers) break
        const cnt = used.get(f.id) || 0
        if (cnt >= f.maxPerDay) continue
        const b = lookupBusiness(business, { place: f.prefer, area: gap.after })
        if (b && b.closed) continue
        if (b && Number.isFinite(b.shiftsLeft) && b.shiftsLeft <= 0) continue
        const travel = b && Number.isFinite(b.travelMin) ? b.travelMin : cfg.defaultTravelMin
        const start = cursor
        // 有时段限制的（比如外卖只在饭点贴单），整个动作必须落在窗口里
        const arr = start + travel
        const fin = arr + f.durationMin
        if (Array.isArray(f.windows) && f.windows.length) {
          const inWin = f.windows.some(([ws, we]) => arr >= ws && fin <= we)
          if (!inWin) continue
        }
        const end = start + travel + f.durationMin
        if (end > hardEnd) continue
        if (b && Number.isFinite(b.closesMin) && start + travel + cfg.bufferMin > b.closesMin) continue
        if (end > gap.end) continue
        out.push({
          id: `filler-${f.id}-${out.length + 1}`,
          kind: 'filler',
          text: f.text,
          place: f.prefer,
          area: gap.after || guessArea(f.prefer),
          priority: 9,
          startMin: start,
          endMin: end,
          departMin: start,
          arriveMin: start + travel,
          remindMin: Math.max(0, start - cfg.remindAheadMin),
          travelMin: travel,
          travelText: (b && b.travelText) || `约 ${travel} 分钟`,
          estimateMin: f.durationMin,
          closesMin: b && Number.isFinite(b.closesMin) ? b.closesMin : null,
          truncated: false,
          status: 'pending',
          source: 'filler',
        })
        used.set(f.id, cnt + 1)
        total += 1
        cursor = end + cfg.minGapMin
        placed = true
        break
      }
    }
  }
  return out.sort((a, b) => a.startMin - b.startMin)
}

/** 一条条目的提醒文案（计划文本里的那一行）。 */
export function itemLine(it, cfg = DEFAULT_PLANNER_CONFIG) {
  const c = normalizeConfig(cfg)
  const head = it.kind === 'filler' ? `[填空]${it.text}` : it.text
  const where = it.place ? `｜${it.place}${it.area ? `（${it.area}）` : ''}` : it.area ? `｜${it.area}` : ''
  const travel = it.travelText ? `｜${it.travelText}` : ''
  const close = Number.isFinite(it.closesMin) ? `｜${minToClock(it.closesMin)} 关门${it.truncated ? '（时间已截断）' : ''}` : ''
  return `${minToClock(it.startMin)}–${minToClock(it.endMin)} ${head}${where}${travel}${close}｜提前 ${c.remindAheadMin} 分钟提醒`
}

export function buildPlanText(plan) {
  const cfg = normalizeConfig(plan && plan.config)
  const p = plan || {}
  const items = Array.isArray(p.items) ? p.items : []
  const dropped = Array.isArray(p.dropped) ? p.dropped : []
  const lines = []
  lines.push(`【鱼的世界·今日日程 ${p.date || ''}】现在 ${minToClock(p.nowMin)}；从 ${minToClock(p.anchorMin ?? p.nowMin)} 起排；${minToClock(p.sleepMin)} 睡觉（硬边界），最晚 ${minToClock(p.hardEnd)} 收工回家`)
  if (!items.length) lines.push('- 今天没有排到能办的条目')
  for (const it of items) lines.push(`- ${itemLine(it, cfg)}`)
  if (dropped.length) {
    lines.push(`- 今天来不及，留明天：${dropped.map((d) => `${d.text}（${d.reason}）`).join('；')}`)
  }
  lines.push(`- ${minToClock(p.hardEnd)} 收工回家｜${minToClock(p.sleepMin)} 睡觉（置底，不动）`)
  return lines.join('\n')
}

/** 幂等 key：日期 + 任务文件 mtime + 原文 + 配置。 */
export function makePlanKey({ dateKey = '', tasksMtimeMs = 0, tasksText = '', config = {} } = {}) {
  const h = crypto.createHash('sha1')
  h.update(String(dateKey))
  h.update('|')
  h.update(String(tasksMtimeMs || 0))
  h.update('|')
  h.update(String(tasksText || ''))
  h.update('|')
  h.update(JSON.stringify(normalizeConfig(config)))
  return h.digest('hex').slice(0, 16)
}

/** 一条计划条目到点该说的那句话。 */
export function itemReminderText(it, cfg = DEFAULT_PLANNER_CONFIG) {
  const c = normalizeConfig(cfg)
  const head = it.kind === 'filler' ? `空档可以${it.text}` : it.text
  const where = it.place ? `（${it.place}${it.area ? `，${it.area}` : ''}` : it.area ? `（${it.area}` : ''
  const travel = it.travelText ? `，${it.travelText}` : ''
  const close = Number.isFinite(it.closesMin) ? `，${minToClock(it.closesMin)} 关门` : ''
  const tail = where ? '）' : ''
  return `【鱼的世界·日程】${minToClock(it.startMin)} ${head}${where}${travel}${close}${tail}${it.note ? `，${it.note}` : ''}（提前 ${c.remindAheadMin} 分钟提醒，去不去你自己定）`
}

/** 计划 → 动态 wakeAt 条目（只加提醒，不改 sleepAt）。 */
export function planWakeEntries(plan) {
  const cfg = normalizeConfig(plan && plan.config)
  const sleepMin = parseHHMM(cfg.sleepAt) == null ? 23 * 60 : parseHHMM(cfg.sleepAt)
  const out = []
  for (const it of Array.isArray(plan?.items) ? plan.items : []) {
    if (!Number.isFinite(it.startMin)) continue
    if (it.status && it.status !== 'pending') continue
    // 与睡觉点冲突的一律丢弃
    if (it.startMin >= sleepMin || it.endMin > sleepMin - cfg.homeBufferMin + 0.01) continue
    out.push({ at: minToClock(it.remindMin), text: itemReminderText(it, cfg), planId: it.id })
  }
  return out
}

/**
 * 合并 wakeAt：计划条目 + 原配置条目；睡觉条目必须存在、置底、时间不被改。
 * @param {Array} wakeAt 原 wakeAt（{at,text}）
 * @param {object} plan 当天计划
 * @param {string} sleepAt 睡觉点
 */
export function mergePlanWakeAt(wakeAt = [], plan = null, sleepAt = '23:00') {
  const sleepMin = parseHHMM(sleepAt) == null ? 23 * 60 : parseHHMM(sleepAt)
  const sleepAtText = minToClock(sleepMin)
  const base = Array.isArray(wakeAt) ? wakeAt.filter((x) => x && parseHHMM(x.at) != null) : []
  const sleepOriginal = base.find((x) => x.at === sleepAtText) || null
  const others = base.filter((x) => x.at !== sleepAtText)
  const planEntries = planWakeEntries(plan).filter((x) => parseHHMM(x.at) != null && parseHHMM(x.at) < sleepMin)
  const seen = new Set()
  const merged = []
  for (const x of others.concat(planEntries)) {
    const key = `${x.at}|${x.text}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(x)
  }
  merged.sort((a, b) => parseHHMM(a.at) - parseHHMM(b.at))
  merged.push(sleepOriginal || { at: sleepAtText, text: '该回家睡觉了，回去睡觉' })
  return merged
}

// ------------------------------------------------------------------ 读 / 写（薄壳，带兜底）
export function readJsonSafe(file, fallback = null) {
  try {
    if (!file || !fs.existsSync(file)) return fallback
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : fallback
  } catch {
    return fallback
  }
}

export function loadPlannerConfig(paths, { log = () => {} } = {}) {
  try {
    const raw = readJsonSafe(paths.config, null)
    const cfg = normalizeConfig(raw)
    if (raw == null) {
      // 缺配置就写一份缺省的，方便 master 后续改
      try {
        atomicWrite(paths.config, cfg)
      } catch (e) {
        log(`planner：写缺省配置失败（${e?.message || e}）`)
      }
    }
    return cfg
  } catch (e) {
    log(`planner：读配置失败，用缺省（${e?.message || e}）`)
    return normalizeConfig({})
  }
}

export function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = JSON.stringify(value, null, 2)
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, file)
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/planner.js", e) }
  }
}

function readTasksFile(paths, todayKey, cfg, log) {
  // 1) tasks.json 优先
  try {
    if (fs.existsSync(paths.tasksJson)) {
      const text = fs.readFileSync(paths.tasksJson, 'utf8')
      const stat = fs.statSync(paths.tasksJson)
      let raw = null
      let parseError = ''
      try {
        raw = JSON.parse(text)
      } catch (e) {
        parseError = `tasks.json 不是合法 JSON：${e?.message || e}`
      }
      const doc = parseTasksDocument(raw, todayKey, cfg)
      if (parseError) doc.error = parseError
      if (!doc.ok) log(`planner：${doc.error}`)
      else if (doc.error) log(`planner：${doc.error}`)
      if (doc.items.length) {
        return { items: doc.items, source: 'tasks.json', mtimeMs: stat.mtimeMs, text, note: doc.error }
      }
      // 2026-12-19 master 定：今日日程只认鱼世界的轨道+目标，不再拿 任务.md 兜底——
      // 任务.md 是米萨自己的工作待办（owner 离线回落、上下文清理…），混进来就会被排成「她的日程」。
      log('planner：tasks.json 当天没条目，任务.md 不再兜底（只按轨道+目标排）')
      return { items: [], source: 'none', mtimeMs: stat.mtimeMs, text, note: doc.error || 'tasks.json 当天没条目（不用任务.md 兜底）' }
    }
  } catch (e) {
    log(`planner：读 tasks.json 失败（${e?.message || e}），不再用 任务.md 兜底`)
  }
  return { items: [], source: 'none', mtimeMs: 0, text: '', note: 'tasks.json 读不到（不用任务.md 兜底）' }
}

function readTasksMarkdown(paths, todayKey, cfg, log) {
  try {
    if (!fs.existsSync(paths.tasksMd)) {
      log('planner：tasks.json 和 任务.md 都不在，今天空计划')
      return { items: [], source: 'none', mtimeMs: 0, text: '', note: '' }
    }
    const text = fs.readFileSync(paths.tasksMd, 'utf8')
    const stat = fs.statSync(paths.tasksMd)
    const doc = parseTaskMarkdown(text, todayKey, cfg)
    if (!doc.ok) log(`planner：${doc.error}`)
    return { items: doc.items, source: '任务.md', mtimeMs: stat.mtimeMs, text, note: doc.error }
  } catch (e) {
    log(`planner：读 任务.md 失败（${e?.message || e}）`)
    return { items: [], source: 'none', mtimeMs: 0, text: '', note: String(e?.message || e) }
  }
}

/**
 * 排一次今天的计划（薄壳）。
 * @param {object} opts
 * @param {(tool: string, args: object) => Promise<string>} opts.callTool 调 MCP 的函数（world_find）
 * @param {number} [opts.nowMs]
 * @param {boolean} [opts.force] 跳过幂等检查
 * @param {Function} [opts.log]
 * @param {object} [opts.env]
 */
export async function planToday({ callTool = null, nowMs = Date.now(), force = false, log = () => {}, env = process.env } = {}) {
  const paths = plannerPaths(env)
  const cfg = loadPlannerConfig(paths, { log })
  const todayKey = bjDateKey(nowMs)
  if (!cfg.enabled) return { ok: true, skipped: 'disabled', plan: null, planText: '' }

  const loaded = readTasksFile(paths, todayKey, cfg, log)
  const key = makePlanKey({ dateKey: todayKey, tasksMtimeMs: loaded.mtimeMs, tasksText: `${loaded.source}:${loaded.text}`, config: cfg })

  const existing = readJsonSafe(paths.todayPlan, null)
  // 2026-12-10 master 定（排程闸）：计划归会话——插件只读，不覆盖会话锁定的当天计划。
  // 会话在 plan.json 里写 "locked": true 表示「这天按我定的跑」；插件想改只能往 wake.news 写建议，
  // 由会话下一拍拍板。硬点闹钟（起床/睡觉）、班活、限时急事不在此列，仍可直接触发。
  // 1-9（12-16 改动单）：锁要看两份——todayPlan 和 plan.json 任一 `locked:true` 就算锁住。
  // 原来只认 todayPlan：会话在 plan.json 里手写 locked 不生效，插件照样重排覆盖。
  let lockedOther = false
  try {
    const planOther = readJsonSafe(paths.plan, null)
    lockedOther = Boolean(planOther && planOther.date === todayKey && planOther.locked === true)
  } catch (e) { log(`planner：读 plan.json 的 locked 失败（${e?.message || e}）`) }
  const lockedNow = Boolean(existing && existing.date === todayKey && existing.locked === true) || lockedOther
  if (!force && lockedNow) {
    try {
      const wakeFile = path.join(paths.dir, 'wake.json')
      const wake = readJsonSafe(wakeFile, {})
      if (!Array.isArray(wake.news)) wake.news = []
      const advice = '建议：任务表变了，今天的计划要不要重排？（计划是会话定的，插件不覆盖）'
      if (!wake.news.some((x) => String(x || '').includes('计划要不要重排'))) wake.news.push(advice)
      atomicWrite(wakeFile, wake)
    } catch (e) { log(`planner：写建议失败（${e?.message || e}）`) }
    log('planner：今天的计划是会话定的（locked），插件不覆盖，只记建议')
    return { ok: true, skipped: 'locked-by-session', plan: existing, planText: existing.planText || buildPlanText(existing), key }
  }
  if (!force && existing && existing.date === todayKey && existing.key === key && Array.isArray(existing.items)) {
    return { ok: true, cached: true, plan: existing, planText: existing.planText || buildPlanText(existing), key }
  }

  // 查地点：world_find 一次，失败当不限时、按默认路程估
  const business = {}
  const places = []
  for (const t of loaded.items) {
    if (t.kind === 'social') continue
    if (t.place) places.push(t.place)
    else if (t.area) places.push(t.area)
  }
  for (const f of cfg.fillers) if (f.prefer) places.push(f.prefer)
  const uniq = [...new Set(places)].slice(0, 10)
  for (const q of uniq) {
    try {
      if (typeof callTool !== 'function') break
      const text = await callTool('world_find', { query: q })
      business[q] = parseBusinessText(text)
    } catch (e) {
      business[q] = { ...parseBusinessText(''), error: String(e?.message || e), travelMin: null, closesMin: null }
      log(`planner：查「${q}」失败（${e?.message || e}），当不限时`)
    }
  }

  const plan = computePlan({ nowMs, tasks: loaded.items, business, config: cfg })
  plan.key = key
  plan.source = loaded.source
  plan.note = loaded.note || ''
  plan.planText = buildPlanText(plan)
  const record = {
    date: todayKey,
    key,
    generatedAt: Number(nowMs),
    source: loaded.source,
    note: loaded.note || '',
    sleepAt: cfg.sleepAt,
    hardEnd: minToClock(plan.hardEnd),
    planText: plan.planText,
    items: plan.items,
    dropped: plan.dropped,
    socialMemo: plan.socialMemo,
  }
  try {
    atomicWrite(paths.todayPlan, record)
    // 1-9（12-16 改动单）：plan.json 不再被整份覆盖写——它是会话手写锁定/只读镜像，
    // 插件覆盖会把会话的 locked 冲掉（两份文件字节完全相同的老问题也是这么来的）。
    try {
      const oldPlanFile = readJsonSafe(paths.plan, null)
      if (!oldPlanFile || oldPlanFile.locked !== true) atomicWrite(paths.plan, record)
    } catch (e) { log(`planner：镜像 plan.json 失败（${e?.message || e}）`) }
  } catch (e) {
    log(`planner：写计划失败（${e?.message || e}）`)
  }
  log(`planner：排好 ${plan.items.length} 条（${loaded.source}），裁掉 ${plan.dropped.length} 条`)
  return { ok: true, cached: false, plan: record, planText: plan.planText, key }
}

/** 读当天计划（给唤醒/状态用）；不是今天的返回 null。 */
export function readTodayPlan(nowMs = Date.now(), env = process.env) {
  const paths = plannerPaths(env)
  const record = readJsonSafe(paths.todayPlan, null) || readJsonSafe(paths.plan, null)
  if (!record || record.date !== bjDateKey(nowMs)) return null
  return record
}

/** 自检：配置能不能读、今天的计划在不在、是不是今天排的。 */
export function plannerHealth({ nowMs = Date.now(), env = process.env, log = () => {} } = {}) {
  try {
    const paths = plannerPaths(env)
    const cfg = loadPlannerConfig(paths, { log })
    if (!cfg.enabled) return { ok: true, detail: 'planner 已关闭（planner.json enabled=false）' }
    const record = readTodayPlan(nowMs, env)
    if (!record) return { ok: false, detail: '今天还没有计划（tasks.json 缺失或还没到排程时机）' }
    if (record.key == null) return { ok: false, detail: '今天的计划缺幂等 key，建议重排' }
    return {
      ok: true,
      detail: `${record.date} 计划 ${Array.isArray(record.items) ? record.items.length : 0} 条，${minToClock(parseHHMM(cfg.sleepAt) == null ? 23 * 60 : parseHHMM(cfg.sleepAt))} 睡觉边界`,
    }
  } catch (e) {
    return { ok: false, detail: `planner 自检异常：${e?.message || e}` }
  }
}

/** 给 yuyu_auto list 的一行摘要。 */
export function plannerStatusLine({ nowMs = Date.now(), env = process.env } = {}) {
  try {
    const record = readTodayPlan(nowMs, env)
    if (!record) return `planner：今天还没排（读 ${plannerPaths(env).tasksJson}）`
    return `planner：${record.date} 已排 ${Array.isArray(record.items) ? record.items.length : 0} 条，生成于 ${minToClock(clockMinutes(record.generatedAt || nowMs))}`
  } catch {
    return 'planner：状态读不出来'
  }
}
