/**
 * 鱼世界 · 拼接可选轨道（2026-12-04 master 定）
 *
 * 规矩：**不固定路径，只固定地点**。每个 block 是「一站」——地点 id 固定，
 * 那站能干什么固定；可选（optional）/时段（window）/优先级（priority）都写在数据里。
 * 顺序不写死，用 compose 按当时的时间、已经做过的站、优先级拼出来；拼不进去就跳过。
 *
 * 数据：~/.dsh/yuyu/track-blocks.json（不存在就用内置默认，不报错）
 */
import fs from 'node:fs'
import { DELIVERY_WINDOW_TEXT } from './delivery-window.mjs'

const EAT_NEXT = ['work', 'delivery', 'fish', 'home']
export const DEFAULT_BLOCKS = [
  { id: 'eat-canteen', kind: 'eat', label: '食堂吃饭', place: '', action: '', window: '06:30-09:30,11:00-13:30,17:00-20:30', optional: false, priority: 4, note: '便宜、近，饭点首选', next: EAT_NEXT },
  { id: 'eat-snack', kind: 'eat', label: '小吃街吃', place: '', action: '', window: '10:30-22:00', optional: true, priority: 3, note: '选择多，顺路看单', next: EAT_NEXT },
  { id: 'eat-hongtang', kind: 'eat', label: '红汤记', place: '', action: '', window: '10:00-21:00', optional: true, priority: 3, note: '米粉，饭点窗口', next: EAT_NEXT },
  { id: 'eat-fengling', kind: 'eat', label: '榕下米粉', place: '', action: '', window: '06:30-21:00', optional: true, priority: 3, note: '早饭/午饭都行', next: EAT_NEXT },
  { id: 'eat-bbq', kind: 'eat', label: '渔火烧烤', place: '', action: '', window: '17:00-02:00', optional: true, priority: 2, note: '晚上开得晚', next: EAT_NEXT },
  { id: 'order-check', kind: 'order-check', label: '饭点看外卖单', place: '', action: '', window: '06:00-10:30,11:00-13:30,17:00-23:30', optional: false, priority: 5, note: '八家贴单店挨着看，有单就接；吃不吃看饿不饿', next: ['delivery', 'eat', 'work', 'fish'] },
  { id: 'garden', kind: 'garden', label: '菜地打理', place: '', action: '', window: '08:00-10:00', optional: true, priority: 3, note: '缺水浇水 / 有草除草 / 有虫捉虫 / 熟了收' },
  { id: 'recycle', kind: 'sell', label: '卖废品', place: '', action: '', window: '08:00-18:00', optional: true, priority: 2, note: '攒够废品顺路卖' },
  { id: 'seafood', kind: 'sell', label: '卖鱼', place: '', action: '', window: '11:00-21:30', optional: true, priority: 2, note: 'profile 里有鲜鱼才去（海排档 11:00 才开）' },
  { id: 'work', kind: 'work', label: '打工', place: '', action: '', window: '09:00-21:00', optional: true, priority: 2, note: '零工，按贝/小时挑店' },
  { id: 'delivery', kind: 'delivery', label: '送外卖', place: '', action: '', window: DELIVERY_WINDOW_TEXT, optional: true, priority: 3, note: '饭点窗口、没满 6 单先跑' },
  { id: 'fish', kind: 'fish', label: '钓鱼', place: '', action: '', window: '05:00-22:00', optional: true, priority: 1, note: '水边挂竿，一天最多 20 竿' },
  { id: 'lottery', kind: 'fun', label: '彩票站抄价', place: '', action: '', window: '10:00-21:00', optional: true, priority: 1, note: '路过抄价，买不买看心情' },
  { id: 'flea', kind: 'fun', label: '旧货市集', place: '', action: '', window: '18:00-23:00', optional: true, priority: 1, note: '逛旧货 / 租摊卖东西' },
  { id: 'cinema', kind: 'fun', label: '看电影', place: '', action: '', window: '12:00-22:00', optional: true, priority: 0, note: '有闲钱、心情好才去' },
  { id: 'home', kind: 'home', label: '回家', place: '', action: '', window: '21:30-23:59', optional: false, priority: 4, note: '22 点后必须回 / 洗澡睡觉' },
]

export function toMin(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

export function parseWindows(w) {
  const out = []
  for (const part of String(w || '').split(',')) {
    const m = part.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/)
    if (!m) continue
    const s = toMin(m[1])
    const e = toMin(m[2])
    if (s != null && e != null) out.push({ start: s, end: e })
  }
  return out
}

/** 兼容老名字：只认第一段时段。 */
export function parseWindow(w) {
  return parseWindows(w)[0] || null
}

export function inWindow(block, nowMin) {
  const wins = parseWindows(block && block.window)
  if (!wins.length) return true
  const n = Number(nowMin)
  if (!Number.isFinite(n)) return true
  return wins.some((w) => (w.end >= w.start ? n >= w.start && n <= w.end : n >= w.start || n <= w.end))
}

/** 读站点文件；文件不在/坏了就用内置默认，不抛。 */
export function loadBlocks(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(String(file || ''), 'utf8'))
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.blocks) ? raw.blocks : null)
    if (!list || !list.length) return DEFAULT_BLOCKS.map((b) => ({ ...b }))
    return list
      .filter((b) => b && b.id)
      .map((b) => ({
        id: String(b.id),
        kind: String(b.kind || b.id),
        label: String(b.label || b.id),
        place: String(b.place || ''),
        action: String(b.action || ''),
        window: String(b.window || ''),
        optional: b.optional !== false,
        priority: Number.isFinite(Number(b.priority)) ? Number(b.priority) : 0,
        note: String(b.note || ''),
        next: Array.isArray(b.next) ? b.next.map(String).filter(Boolean) : [],
      }))
  } catch {
    return DEFAULT_BLOCKS.map((b) => ({ ...b }))
  }
}

/**
 * 拼今天的站：只留时段内的、没做过的；顺序按 优先级高 → 窗口结束早 → 原顺序。
 * 返回的每项带 why，说明为什么排它。
 *
 * 2026-12-09 加 context：车况会改顺序——
 *   charging=true（车在充电/在修）时，fish 降到最后、work 提到前面。
 *   起因：13:31 车在修车铺充电，轨道却按写死的 priority 把钓鱼排第一，
 *   人饿着被拉到海堤站了一小时。priority 是数据，车况是现场，现场压过数据。
 */
export function composeBlocks(blocks, { nowMin, doneToday = [], context = null } = {}) {
  const ctx = context && typeof context === 'object' ? context : {}
  const charging = ctx.charging === true
  // 2026-12-09 加：这一趟去看过、确认没单 → 看单/外卖让位给零工（Y57 是「有单时优先」，不是全天优先）
  const noOrderNow = ctx.noOrderNow === true
  const done = new Set((Array.isArray(doneToday) ? doneToday : []).map(String))
  const list = (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && b.id && b.enabled !== false && !done.has(String(b.id)) && inWindow(b, nowMin))
    .map((b, i) => {
      const wins = parseWindows(b.window)
      const end = wins.length ? Math.max(...wins.map((w) => w.end)) : 24 * 60
      // 现场修正：车骑不了时，钓鱼（要车去海边）不占先，零工（就近）往上提
      let prio = Number(b.priority) || 0
      const kind = String(b.kind || b.id)
      if (charging) {
        if (kind === 'fish') prio = Math.min(prio, -1)
        else if (kind === 'work') prio = Math.max(prio, 5)
      }
      // 2026-12-09：确认没单时，看单/送单降到零工之下（否则零工永远排不上）
      if (noOrderNow && (kind === 'delivery' || kind === 'order-check')) prio = Math.min(prio, 1)
      return { ...b, priority: prio, _i: i, _end: end }
    })
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      if (a._end !== b._end) return a._end - b._end
      return a._i - b._i
    })
    .map((b) => {
      const { _i, _end, ...rest } = b
      return {
        ...rest,
        why: [
          b.window ? `时段 ${b.window}` : '不限时段',
          `优先级 ${b.priority}`,
          b.optional ? '可选' : '必去',
          charging && /fish|work/.test(String(b.kind || '')) ? '（车骑不了，按车况调过）' : '',
        ].filter(Boolean).join(' · '),
      }
    })
  // 2026-12-06 master 定：同一类只留一站——不然「食堂/小吃街/红汤记/榕下米粉」会排成三顿吃。
  const seenKind = new Set()
  const out = []
  for (const b of list) {
    const k = String(b.kind || b.id)
    if (seenKind.has(k)) continue
    seenKind.add(k)
    out.push(b)
  }
  return out
}

/**
 * 从「刚做完的一站」往下看有哪些可选下一站（2026-12-04 master 定：吃完饭可以打工，也可以送外卖）。
 */
export function nextChoices(blocks, { from, nowMin } = {}) {
  const list = Array.isArray(blocks) ? blocks : []
  const key = String(from || '')
  const cur = list.find((b) => b && (b.id === key || b.kind === key)) || null
  if (!cur) return { from: null, choices: [] }
  const want = Array.isArray(cur.next) ? cur.next.map(String) : []
  const choices = []
  for (const w of want) {
    const hit = list.find((b) => b && b.id !== cur.id && (b.id === w || b.kind === w) && inWindow(b, nowMin))
    if (hit && !choices.some((c) => c.id === hit.id)) choices.push(hit)
  }
  return { from: cur, choices }
}

export function formatNext(result) {
  const cur = result && result.from
  const choices = (result && result.choices) || []
  if (!cur) return '没有这一站（轨道里找不到这个 id/kind）。'
  if (!choices.length) return `从「${cur.label}」往下，现在没有可接的站（可能不在时段）。`
  const lines = [`「${cur.label}」做完可以接（顺序随意，挑一个）：`]
  choices.forEach((b, i) => lines.push(`${i + 1}. ${b.label} → ${b.place || '（到店再定）'}` + (b.note ? `｜${b.note}` : '')))
  return lines.join('\n')
}

/**
 * 同一个 kind 的多个可选站（master 2026-12-04：去哪吃也是多选）。
 * 返回结果按优先级排，只留地点有填、且现在在时段内的。
 */
export function pickKind(blocks, { kind, nowMin } = {}) {
  const k = String(kind || '')
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && (b.kind === k || b.id === k) && b.place && inWindow(b, nowMin))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0))
}

export function formatPick(list, { kind } = {}) {
  const arr = Array.isArray(list) ? list : []
  const label = kind === 'eat' ? '吃饭的地方' : `「${kind || ''}」的站`
  if (!arr.length) return `现在没有可去的${label}（可能不在营业时段）。`
  const lines = [`${label}（多选，顺序随意）：`]
  arr.forEach((b, i) => lines.push(`${i + 1}. ${b.label} → ${b.place}` + (b.note ? `｜${b.note}` : '')))
  return lines.join('\n')
}

export function formatBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : []
  if (!list.length) return '轨道里还没有站。'
  const lines = ['鱼世界·可选轨道（只固定地点，顺序现场拼）：']
  for (const b of list) {
    lines.push(
      `- ${b.label}（${b.id}）：地点 ${b.place}` +
        (b.window ? `｜时段 ${b.window}` : '') +
        (b.priority != null ? `｜优先级 ${b.priority}` : '') +
        (b.optional ? '｜可选' : '｜必去') +
        (b.note ? `｜${b.note}` : ''),
    )
  }
  return lines.join('\n')
}

export function formatComposed(composed, { nowMin } = {}) {
  const list = Array.isArray(composed) ? composed : []
  const hh = Number.isFinite(Number(nowMin)) ? `${String(Math.floor(nowMin / 60)).padStart(2, '0')}:${String(nowMin % 60).padStart(2, '0')}` : '现在'
  if (!list.length) return `${hh} 没有可拼的站（要么不在时段，要么都做过了）。`
  const lines = [`${hh} 可以按这个顺序拼（顺序可改，地点不动）：`]
  list.forEach((b, i) => {
    lines.push(`${i + 1}. ${b.label} → ${b.place}` + (b.why ? `（${b.why}）` : ''))
  })
  lines.push('说明：只固定地点；先走哪站按当时的电量/时间/心情换顺序，不想去的直接跳过。')
  return lines.join('\n')
}
