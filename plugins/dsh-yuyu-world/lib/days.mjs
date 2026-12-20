// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 一天的三件事（2026-12-03 master 定：journal + itinerary + review 合成一个）
 *   - 日记：把世界日志解析成当天行程表（parseDay/buildTable/renderMarkdown/saveJournal）
 *   - 行程：把 planner 的活写成行程页，定时刷新（buildItinerary/renderItinerary/writeItinerary/itineraryTick）
 *   - 复盘：一天结束时算收支/跑了什么/明天接着干啥（buildDailyReview）
 * 合并只是归堆，函数一个没改。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// ===================== 原 lib/journal.mjs =====================
// 鱼世界·行程复盘（journal）
// 从 world_history 拉一整天的记录，归成「移动 / 原地做事 / 发呆空档」三类，
// 判折返、算空档，生成 Markdown 表。数据只从 history 拿，不估时间。

const MODE_WORDS = ['步行', '骑电动车', '骑自行车', '打车', '公交', '地铁']
const TRAVEL_RE = new RegExp(
  `^(?:出发：)?(?:改主意了，)?(?:${MODE_WORDS.join('|')})到(.+?)（(\\d+) 分钟[^）]*），(\\d{1,2}:\\d{2}) 到`,
)
const ARRIVE_RE = /^到达：(.+?)。/
const START_RE = /^开始：(.+)/
const WORK_END_RE = /^下班了：在(.+?)打零工（(\d{1,2}:\d{2})[–-](\d{1,2}:\d{2})）/
const DELIVER_RE = /^外卖按时送到了(.+?)，/
const ORDER_RE = /^接了一单外卖：(.+?)的(.+?)，送到(.+?)，(\d{1,2}:\d{2}) 前送到给 (\d+) 贝/
const READ_RE = /^读《(.+?)》(?:第 (\d+) 段「(.+?)」)?/
const IDLE_RE = /^状态：发呆/
const OFFLINE_RE = /^状态：下线/
const ONLINE_RE = /^状态：上线/
const BODY_RE = /^身体：(.+)/
const CLOTHES_RE = /^换了衣服：(.+)/

/** 从一行 history 文本里拆出（日期标记, HH:MM, 正文） */
export function splitHistoryLine(line) {
  const m = String(line || '').match(/^(昨天|前天|\d{2}-\d{2}|\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})\s{2,}(.+)$/)
  if (m) {
    const head = m[1]
    if (/^\d{1,2}:\d{2}$/.test(head)) return { dayTag: 'today', time: m[2], text: m[3] }
    return { dayTag: head, time: m[2], text: m[3] }
  }
  const m2 = String(line || '').match(/^(\d{1,2}:\d{2})\s{2,}(.+)$/)
  if (m2) return { dayTag: 'today', time: m2[1], text: m2[2] }
  return null
}

export function hhmmToMin(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/** 解析一整天的事件列表 */
export function parseDay(rows) {
  const events = []
  for (const row of rows) {
    const p = splitHistoryLine(row)
    if (!p) continue
    const { time, text } = p
    const ev = { time, text }
    let m
    if ((m = text.match(TRAVEL_RE))) {
      ev.kind = 'move'
      ev.to = m[1]
      ev.minutes = Number(m[2])
      ev.arrive = m[3]
      ev.changedMind = text.startsWith('改主意了')
    } else if ((m = text.match(ARRIVE_RE))) {
      ev.kind = 'arrive'
      ev.place = m[1]
    } else if ((m = text.match(ORDER_RE))) {
      ev.kind = 'order'
      ev.place = m[1]
      ev.item = m[2]
      ev.dest = m[3]
      ev.deadline = m[4]
      ev.pay = Number(m[5])
    } else if ((m = text.match(DELIVER_RE))) {
      ev.kind = 'delivered'
      ev.place = m[1]
    } else if ((m = text.match(WORK_END_RE))) {
      ev.kind = 'workend'
      ev.place = m[1]
      ev.from = m[2]
      ev.toTime = m[3]
    } else if ((m = text.match(START_RE))) {
      ev.kind = 'start'
      ev.what = m[1]
    } else if ((m = text.match(READ_RE))) {
      ev.kind = 'read'
      ev.book = m[1]
    } else if (IDLE_RE.test(text)) {
      ev.kind = 'idle'
      ev.minutes = 10
    } else if (OFFLINE_RE.test(text)) {
      ev.kind = 'offline'
    } else if (ONLINE_RE.test(text)) {
      ev.kind = 'online'
    } else if ((m = text.match(BODY_RE))) {
      ev.kind = 'body'
      ev.body = m[1]
    } else if ((m = text.match(CLOTHES_RE))) {
      ev.kind = 'clothes'
      ev.clothes = m[1]
    } else if (/^收到今天的/.test(text)) {
      ev.kind = 'money'
      ev.note = text
    } else if (/^(睡了一觉|吃|开始：)/.test(text)) {
      ev.kind = 'act'
    } else {
      ev.kind = 'misc'
    }
    events.push(ev)
  }
  return events
}

function walkDist(a, b) {
  const A = hhmmToMin(a)
  const B = hhmmToMin(b)
  if (A == null || B == null) return 0
  return Math.max(0, (B - A + 1440) % 1440)
}

function short(s, n = 40) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** 生成表行与小结 */
export function buildTable(events) {
  const rows = []
  let lastMove = null
  let trips = 0
  let turnarounds = 0
  let idleMinutes = 0
  let leftHome = false
  const pendingStart = [] // 到达后接的「开始」事件，用来补备注

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    const next = events[i + 1]
    if (ev.kind === 'move') {
      const note = []
      if (ev.changedMind) {
        turnarounds++
        note.push('改主意')
      }
      // 找这段之后到下一个 move 之前干了什么
      const after = []
      for (let j = i + 1; j < events.length && events[j].kind !== 'move'; j++) {
        const e = events[j]
        if (e.kind === 'start') after.push(`开始「${short(e.what, 24)}」`)
        else if (e.kind === 'order') after.push(`接单：${e.item}送${e.dest}`)
        else if (e.kind === 'delivered') after.push(`送达${e.place}`)
        else if (e.kind === 'workend') after.push(`下班（${e.place}）`)
      }
      if (after.length) note.push(after[0])
      rows.push({
        time: ev.time,
        route: `→ ${ev.to}`,
        mode: `${ev.text.startsWith('改主意了') ? '改主意，' : ''}${ev.text.match(new RegExp(MODE_WORDS.join('|')))?.[0] || ''} ${ev.minutes} 分钟，${ev.arrive} 到`,
        note: note.join('；') || '—',
      })
      lastMove = { to: ev.to, time: ev.arrive }
      if (ev.to !== '银杏里' && ev.to !== '家') {
        if (!leftHome) trips++
        leftHome = true
      }
      continue
    }
    if (ev.kind === 'arrive') {
      // 到达并入上一移动（若上一行就是移动，补备注）
      if (lastMove && rows.length && rows[rows.length - 1].time === (events[i - 1]?.time || '')) continue
      rows.push({ time: ev.time, route: `到达 ${ev.place}`, mode: '—', note: short(ev.text.replace(/^到达：/, ''), 30) })
      if (ev.place === '家' || ev.place === '银杏里') leftHome = false
      continue
    }
    if (ev.kind === 'order') {
      rows.push({ time: ev.time, route: ev.place, mode: '接单', note: `${ev.item}→${ev.dest}，${ev.deadline} 前，${ev.pay} 贝` })
      continue
    }
    if (ev.kind === 'delivered') {
      rows.push({ time: ev.time, route: ev.place, mode: '送达', note: '外卖交付' })
      continue
    }
    if (ev.kind === 'workend') {
      rows.push({ time: ev.time, route: ev.place, mode: `零工 ${ev.from}–${ev.toTime}`, note: short(ev.text, 36) })
      continue
    }
    if (ev.kind === 'start') {
      rows.push({ time: ev.time, route: '原地', mode: short(ev.what, 26), note: '开始做事' })
      continue
    }
    if (ev.kind === 'read') {
      rows.push({ time: ev.time, route: '原地', mode: '看书', note: `读《${short(ev.book, 20)}》` })
      continue
    }
    if (ev.kind === 'idle') {
      idleMinutes += ev.minutes
      rows.push({ time: ev.time, route: '原地', mode: `【空档】发呆 ${ev.minutes} 分钟`, note: '—' })
      continue
    }
    if (ev.kind === 'offline') {
      rows.push({ time: ev.time, route: '—', mode: '下线', note: '之后一小时没动静' })
      continue
    }
    if (ev.kind === 'online') {
      rows.push({ time: ev.time, route: '—', mode: '上线', note: '—' })
      continue
    }
    if (ev.kind === 'body') {
      rows.push({ time: ev.time, route: '—', mode: '身体', note: short(ev.body, 30) })
      continue
    }
    if (ev.kind === 'clothes') {
      rows.push({ time: ev.time, route: '—', mode: '换衣服', note: short(ev.clothes, 30) })
      continue
    }
    if (ev.kind === 'money') {
      rows.push({ time: ev.time, route: '—', mode: '进账', note: short(ev.note, 30) })
      continue
    }
    // misc 行丢掉，避免表太杂
  }
  return { rows, summary: { turnarounds, idleMinutes, trips } }
}

export function renderMarkdown({ dateLabel, note, rows, summary }) {
  const lines = []
  lines.push(`# 今日行程 · ${dateLabel} 全天复盘`, '')
  if (note) lines.push(`> ${note}`, '')
  lines.push('| 时间 | 从哪到哪 | 方式用时 | 备注 |')
  lines.push('|---|---|---|---|')
  for (const r of rows) {
    lines.push(`| ${r.time} | ${r.route} | ${r.mode} | ${r.note} |`)
  }
  lines.push('', '## 小结', '')
  lines.push(`- **折返/改主意 ${summary.turnarounds} 次**`)
  lines.push(`- **发呆合计 ${summary.idleMinutes} 分钟**`)
  lines.push(`- **全天出门 ${summary.trips} 趟**`)
  return lines.join('\n')
}

/** 从 history 拉一整天的数据（翻页直到翻到目标日之前） */
export async function fetchDay({ callMcpTool, targetDayTag }) {
  const rows = []
  let before = ''
  for (let page = 0; page < 30; page++) {
    const args = before ? { before, limit: 30 } : { limit: 30 }
    const text = await callMcpTool('world_history', args)
    const lines = String(text || '').split(/\r?\n/)
    let next = ''
    let stop = false
    for (const line of lines) {
      if (/^—— 更早的：before=/.test(line)) {
        next = line.split('before=')[1].trim()
        continue
      }
      if (/^—— 现在 /.test(line)) continue
      if (!line.trim()) continue
      const p = splitHistoryLine(line)
      if (!p) continue
      if (p.dayTag === targetDayTag) {
        rows.push(line.trim())
        continue
      }
      const isDateTag = /^\d{2}-\d{2}$/.test(p.dayTag)
      if (targetDayTag === '昨天' && isDateTag) stop = true
      else if (/^\d{2}-\d{2}$/.test(targetDayTag) && isDateTag) stop = true
    }
    if (!next || stop) break
    before = next
  }
  return rows
}

/** 写 shared/今日行程.md */
export function saveJournal(workspace, markdown) {
  const file = path.join(workspace, 'shared', '今日行程.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, markdown + '\n', 'utf8')
  return file
}

// ===================== 原 lib/itinerary.mjs =====================
const HOME = '家'
// 2026-12-04 master 定：不再维护「现实里猜的 id → 中文名」映射表（canteen/snack-street/hongtang-mlt 这些都删了）。
// 复盘里直接显示 world_now / 回执里本来就写好的地名，查不到就照原样显示。
const PLACE_NAMES = {}

function placeName(v) {
  const s = String(v == null ? '' : v).trim()
  return PLACE_NAMES[s] || s
}

function hhmm(min) {
  if (min == null || !Number.isFinite(Number(min))) return '—'
  const m = Math.round(Number(min))
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export function buildItinerary(plan) {
  const items = (Array.isArray(plan?.items) ? plan.items : [])
    .filter((it) => it && it.status !== 'dropped')
    .sort((a, b) => Number(a.departMin ?? a.startMin ?? 0) - Number(b.departMin ?? b.startMin ?? 0))
  const rows = []
  let prevPlace = HOME
  let prevDepart = null
  let backtracks = 0
  for (const it of items) {
    const dest = placeName(String(it.place || it.text || '（没写地方）').split('\n')[0]).slice(0, 18)
    const depart = it.departMin ?? it.startMin
    const arrive = it.arriveMin
    const travel = it.travelMin
    const travelText = String(it.travelText || (travel ? `约 ${travel} 分钟` : '—')).replace(/^约\s*/, '')
    const isBack = prevPlace && dest && dest !== '（没写地方）' && dest === prevPlace && prevDepart != null
    if (isBack) backtracks += 1
    rows.push({
      time: `${hhmm(depart)}–${hhmm(it.endMin ?? arrive)}`,
      from: prevPlace,
      to: dest,
      travel: travelText,
      back: isBack ? '折返' : '',
    })
    if (dest && dest !== '（没写地方）') prevPlace = dest
    prevDepart = depart
  }
  return { rows, backtracks }
}

export function renderItinerary(plan, rows, backtracks) {
  const date = plan?.date || new Date().toISOString().slice(0, 10)
  const lines = [`# 今日行程（${date}）`, '']
  lines.push('| 时间 | 从 | 到 | 怎么去 | 备注 |')
  lines.push('|---|---|---|---|---|')
  if (!rows.length) {
    lines.push('| — | — | 今天还没排站点 | — | — |')
  } else {
    for (const r of rows) lines.push(`| ${r.time} | ${r.from} | ${r.to} | ${r.travel} | ${r.back || '—'} |`)
    lines.push('', `共 ${rows.length} 站；折返 ${backtracks} 次。`)
  }
  if (plan?.sleepAt) lines.push('', `睡觉点：${plan.sleepAt}`)
  if (Array.isArray(plan?.dropped) && plan.dropped.length) lines.push('', `今天砍掉的：${plan.dropped.length} 项`)
  lines.push('', '> 由 yuyu-world 插件从 today-plan.json 生成；改计划重跑 planner 即可。')
  return lines.join('\n') + '\n'
}

/** 生成一次；今日 plan 文件不存在时返回 ok:false，不报错。 */
export function writeItinerary({ planFile, outFile } = {}) {
  const PLAN = planFile || path.join(os.homedir(), '.dsh', 'yuyu', 'today-plan.json')
  if (!fs.existsSync(PLAN)) return { ok: false, message: 'today-plan.json 还没生成，跳过行程表' }
  const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8'))
  const { rows, backtracks } = buildItinerary(plan)
  const text = renderItinerary(plan, rows, backtracks)
  const out = outFile || path.join(process.cwd(), 'shared', '今日行程.md')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, text, 'utf8')
  return { ok: true, message: `今日行程表：${rows.length} 站 ╱ 折返 ${backtracks} 次，已写 ${out}`, rows, backtracks }
}

/**
 * tick 里调：每天 21:00–21:10 生成一次（state/itinerary-runs.json 记日期防重复）。
 * deps: { imDir, readWake, saveWake, log }
 */
export function itineraryTick(now, deps = {}) {
  const { imDir, readWake, saveWake, log = () => {} } = deps
  if (!imDir) return
  const d = new Date(now)
  const min = d.getHours() * 60 + d.getMinutes()
  if (min < 21 * 60 || min > 21 * 60 + 10) return
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const runsFile = path.join(imDir, 'state', 'itinerary-runs.json')
  let runs = {}
  try { runs = JSON.parse(fs.readFileSync(runsFile, 'utf8')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/days.mjs", e) }
  if (runs[day]) return
  let result
  try {
    result = writeItinerary({ outFile: path.join(imDir, 'shared', '今日行程.md') })
  } catch (e) {
    log(`行程表生成失败：${e?.message || e}`)
    return
  }
  runs[day] = { at: new Date(now).toISOString(), ok: Boolean(result.ok) }
  try {
    fs.mkdirSync(path.dirname(runsFile), { recursive: true })
    fs.writeFileSync(runsFile, JSON.stringify(runs, null, 2), 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/days.mjs", e) }
  if (!result.ok) { log(result.message); return }
  try {
    const wake = readWake()
    if (wake && typeof wake === 'object') {
      if (!Array.isArray(wake.news)) wake.news = []
      wake.news.push(result.message)
      wake.lastWakeAt = 0
      saveWake(wake)
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/days.mjs", e) }
  log(result.message)
}

// ===================== 原 lib/review.mjs =====================
export function buildDailyReview({ date, logLines = [], wake = {}, nowText = '', ledger = [], dayStats = null } = {}) {
  const text = Array.isArray(logLines) ? logLines.join('\n') : String(logLines || '')
  const now = String(nowText || '')

  // ① 可避免的损失
  const stats = {
    daze: (text.match(/发呆/g) || []).length,
    deducts: (text.match(/扣了?\s*\d+(?:\.\d+)?\s*贝/g) || []).length,
    noShow: (text.match(/白跑/g) || []).length,
    missed: (text.match(/没顾上\s*[1-9]/g) || []).length,
    deliveries: dayStats ? Number(dayStats.order || 0) : Number(wake.deliveryCount || 0),
    deliveryDone: dayStats ? Number(dayStats.delivered || 0) : Number(wake.deliveryDone || 0),
    fish: dayStats ? Number(dayStats.fish || 0) : Number(wake.fishCount || 0),
  }

  // ② 固定点：从 world_now 的「今天做过」里看有没有漏
  const did = (now.match(/今天做过[：:]([^\n]*)/) || [])[1] || now
  const fixed = {
    meal: /吃|餐|面|饭|包子/.test(did),
    garden: /浇水|菜地/.test(did),
    sleep: /睡|上床/.test(did),
    washUp: /洗脸|刷牙|洗个澡|洗澡/.test(did),
  }

  // ③ 收支：今天记账流水
  const rows = Array.isArray(ledger) ? ledger : []
  const income = rows.filter((r) => r && /^(work|delivery|sale|scrap)$/.test(String(r.kind))).reduce((s, r) => s + Number(r.pay || 0), 0)
  const expense = rows.filter((r) => r && r.kind === 'expense').reduce((s, r) => s + Number(r.pay || 0), 0)

  // ④ 身体
  const body = (now.match(/身体：[^\n]*/) || [''])[0]
  const bodyBad = /起泡|生病|受伤|很累|没力气/.test(body)

  const tips = []
  if (stats.daze >= 10) tips.push('发呆多：保活动静/唤醒间隔可能还是太长，或动作太短')
  else if (stats.daze > 3) tips.push('有一点发呆：到点没发动作，检查保活是否在跑')
  if (stats.deducts > 0) tips.push('有扣钱：限时活处理链路要盯（因果 auto-task 是否生效）')
  if (stats.noShow > 0) tips.push('白跑多：出门前先看店关没关、几点关门')
  if (stats.missed > 0) tips.push('班上有活没顾上：确认强制推送和自动 task 都开着')
  if (stats.deliveries > 0 && stats.deliveryDone < stats.deliveries) tips.push('接了单没送到：接单后立刻 world_go')
  if (stats.deliveries >= 6) tips.push('外卖单数到上限了：转零工/钓鱼/卖东西')
  if (!fixed.meal) tips.push('今天没看到吃饭记录：固定点漏了，明天补上')
  if (!fixed.garden) tips.push('菜地今天没浇：固定点漏了')
  if (bodyBad) tips.push('身体有状况：先处理身体，别硬撑')
  if (!tips.length) tips.push('今天没明显毛病，保持')

  const markdown = [
    `# ${date} 鱼世界自检`,
    '',
    '## ① 可避免的损失',
    `- 发呆判定：${stats.daze} 次`,
    `- 扣钱：${stats.deducts} 次`,
    `- 白跑：${stats.noShow} 次`,
    `- 班上有活没顾上：${stats.missed} 次`,
    `- 外卖：接 ${stats.deliveries} 单 / 送到 ${stats.deliveryDone} 单`,
    `- 钓鱼：${stats.fish} 竿`,
    '',
    '## ② 固定点',
    `- 吃饭：${fixed.meal ? '有记录' : '没看到'}`,
    `- 菜地浇水：${fixed.garden ? '有记录' : '没看到'}`,
    `- 洗漱洗澡：${fixed.washUp ? '有记录' : '没看到'}`,
    `- 睡觉：${fixed.sleep ? '有记录' : '还没/没看到'}`,
    '',
    '## ③ 收支',
    `- 收入：${income} 贝`,
    `- 支出：${expense} 贝`,
    `- 净：${income - expense} 贝`,
    '',
    '## ④ 身体',
    `- ${body ? body.replace(/^身体：\s*/, '') : '没读到'}`,
    '',
    '## 建议（人来看，插件不自己改）',
    ...tips.map((t) => `- ${t}`),
    '',
  ].join('\n')

  const summary = `今日自检：发呆 ${stats.daze}、扣钱 ${stats.deducts}、白跑 ${stats.noShow}，净收入 ${income - expense} 贝；${tips[0]}`
  // 0-4（12-16 改动单）：news 只收字符串——统一给一份 summaryText，别让调用方把对象直接塞进通知。
  return { date, stats, fixed, income, expense, body: bodyBad, tips, markdown, summary, summaryText: summary }
}
