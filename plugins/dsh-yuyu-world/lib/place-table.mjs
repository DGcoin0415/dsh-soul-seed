/**
 * 鱼世界 · 一张表：营业时间 + 外卖贴单时间（2026-12-20 master 定）
 *
 * 起因：营业时间散在四处、口径不一样，出了今天两件事：
 *   - 铁马修车铺 18:47 被选去充电，19:00 就关门，人车一起被锁到关门后；
 *   - 选点只判「这会儿开没开」，不算「还能充多久」。
 * 现在：所有功能（出门判定、充电选点、贴单窗口、查店）只读这一张表。
 *
 * 合并顺序（后者覆盖前者）：
 *   1. 静态外卖窗口 SPOT_WINDOWS（看单时间，来自实测）
 *   2. ledger/shops.jsonl 的 hours 文本（如 07:00-09:30）
 *   3. state/place-hours.json 现场观察到的 openMin/closeMin/allDay（最准）
 *   4. 已知硬编码（tiema-bike 09:00-19:00，世界回执里写过）
 * 表落盘 <YUYU>/place-table.json；查不到营业时间的店 hours 为 null（不许猜，按「不能充」处理）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HOME = process.env.USERPROFILE || process.env.HOME
const DEFAULT_YU = path.join(HOME, '.dsh', 'yuyu')

/** 全城外卖窗口 */
export const DELIVERY_WINDOWS = [
  [6 * 60, 10 * 60 + 30],
  [11 * 60, 13 * 60 + 30],
  [14 * 60, 17 * 60],
  [17 * 60, 23 * 60 + 30],
]
export const DELIVERY_WINDOW_TEXT = '06:00-10:30,11:00-13:30,14:00-17:00,17:00-23:30'

/** 单店贴单窗口（唯一一份；delivery-window.mjs 从这里转出去） */
export const SPOT_WINDOWS = {
  'street-coffee': [[8 * 60 + 30, 10 * 60 + 30], [14 * 60, 16 * 60 + 30]],
  'oldtown-noodles': [[11 * 60, 13 * 60 + 30], [17 * 60, 20 * 60]],
  wanli: [[11 * 60, 13 * 60 + 30], [17 * 60, 20 * 60 + 30]],
  canteen: [[11 * 60, 13 * 60], [17 * 60, 19 * 60]],
  'rongxia-rice': [[17 * 60, 20 * 60 + 30]],
  'hongtang-mlt': [[11 * 60, 13 * 60 + 30], [17 * 60, 22 * 60 + 30]],
  'milk-tea': [[14 * 60, 17 * 60], [19 * 60, 22 * 60]],
  yuhuo: [[17 * 60, 2 * 60]],
  'zaochun-buns': [[7 * 60, 9 * 60 + 30]],
  'beipo-buns': [[7 * 60, 9 * 60 + 30]],
  'snack-street': [[16 * 60, 23 * 60 + 30]],
  seafood: [[18 * 60, 2 * 60]],
}

/** 世界回执里明确写过、ledger 没填的营业时间 */
const KNOWN_HOURS = {
  'tiema-bike': { open: '09:00', close: '19:00' }, // 世界回执「铁马修车铺 19:00 关门」＋ bike-fetch 注释（09:00–19:00）
  'campus-mart': { allDay: true },
}

// 2026-12-20 master 定：表里也要有船班（原来的表只有营业时间+贴单窗，15:00 去、19:00 回只在约定记录里）。
// 来源：master 定的行程记录。以后回执/候船厅看到新班次就往这里补。
const KNOWN_TRIPS = {
  'wangyu-ferry': {
    route: '望屿渡口 ⇄ 青螺屿',
    depart: ['15:00'], // 望屿渡口 → 青螺屿
    back: ['19:00'], // 青螺屿 → 望屿渡口
    source: 'master 记录 2026-12-20',
  },
}

const hm = (h, m) => Number(h) * 60 + Number(m)
const toMin = (s) => {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/)
  return m ? hm(m[1], m[2]) : null
}

/** 从营业时间文本抠出 openMin/closeMin/allDay（文本式，不做「现在关着门」的判断——那是观察值的事）。 */
export function parseHoursText(text) {
  const s = String(text || '')
  if (!s) return null
  if (/全天|24\s*小时|随时/.test(s)) return { openMin: null, closeMin: 24 * 60, allDay: true }
  const r = s.match(/(\d{1,2}):(\d{2})\s*[–\-~～]\s*(\d{1,2}):(\d{2})/)
  if (r) {
    let o = hm(r[1], r[2])
    let c = hm(r[3], r[4])
    if (c < o) c += 24 * 60
    return { openMin: o, closeMin: c, allDay: false }
  }
  const o = s.match(/^(\d{1,2}):(\d{2})\s*[开始开]/)
  if (o) return { openMin: hm(o[1], o[2]), closeMin: null, allDay: false }
  const c = s.match(/营业到\s*(\d{1,2}):(\d{2})/)
  if (c) return { openMin: null, closeMin: hm(c[1], c[2]), allDay: false }
  return null
}

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
const readShops = (p) => {
  try {
    return fs.readFileSync(p, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}

/** 生成表（纯函数，便于自测）。 */
export function buildTable({ yuyuDir = DEFAULT_YU } = {}) {
  const t = {}
  const put = (id, patch) => {
    if (!id) return
    t[id] = { ...(t[id] || { id, name: id, hours: null, delivery: null, charge: false, work: false }), ...patch }
  }
  for (const s of readShops(path.join(yuyuDir, 'ledger', 'shops.jsonl'))) {
    const h = parseHoursText(s.hours)
    put(s.id, { name: s.name || s.id, area: s.area || '', hours: h ? { ...h, text: s.hours, source: 'ledger' } : null })
  }
  for (const [id, wins] of Object.entries(SPOT_WINDOWS)) put(id, { delivery: wins })
  for (const [id, h] of Object.entries(KNOWN_HOURS)) {
    const cur = t[id]?.hours
    const o = h.allDay ? { openMin: null, closeMin: 24 * 60, allDay: true, text: '全天', source: 'known' }
      : { openMin: toMin(h.open), closeMin: toMin(h.close), allDay: false, text: `${h.open}-${h.close}`, source: 'known' }
    put(id, { hours: cur && cur.openMin != null && cur.closeMin != null ? cur : o })
  }
  const seen = readJson(path.join(yuyuDir, 'state', 'place-hours.json'), {})
  for (const [id, v] of Object.entries(seen || {})) {
    if (!v) continue
    const H = v.allDay ? { openMin: null, closeMin: 24 * 60, allDay: true }
      : (v.openMin != null || v.closeMin != null) ? { openMin: v.openMin ?? null, closeMin: v.closeMin ?? null, allDay: false }
        : null
    if (H) put(id, { name: v.name || t[id]?.name || id, hours: { ...H, source: 'observed', at: v.at || null } })
    else if (v.name && !t[id]) put(id, { name: v.name })
  }
  const charge = readJson(path.join(yuyuDir, 'charge-points.json'), { points: [] })
  for (const p of charge.points || []) put(String(p.id || p.place || ''), { charge: true })
  const work = readJson(path.join(yuyuDir, 'state', 'work-shops.json'), [])
  for (const w of Array.isArray(work) ? work : []) put(String(w.id || w.place || ''), { work: true })
  for (const [id, trips] of Object.entries(KNOWN_TRIPS)) put(id, { trips })
  put('home', { name: '家（银杏里）', hours: { openMin: null, closeMin: 24 * 60, allDay: true, text: '随时', source: 'known' } })
  return t
}

export function tableFile(yuyuDir = DEFAULT_YU) { return path.join(yuyuDir, 'place-table.json') }

/** 读表；文件不存在或旧了就重建并落盘。 */
export function loadPlaceTable({ yuyuDir = DEFAULT_YU, refresh = false } = {}) {
  const f = tableFile(yuyuDir)
  let t = null
  // 2026-12-20 master 定（全自动同步）：表只是快照，世界会变、本地也会更新——
  // 每次 load 先比 mtime：ledger/shops.jsonl、state/place-hours.json（回执/现场观察）、本模块（贴单窗口硬表）
  // 任一比 place-table.json 新，就当场重建并原子落盘。调用方什么都不用做。
  let stale = !!refresh
  if (!stale) {
    try {
      const tf = fs.statSync(f).mtimeMs
      const srcs = [
        path.join(yuyuDir, 'ledger', 'shops.jsonl'),
        path.join(yuyuDir, 'state', 'place-hours.json'),
        fileURLToPath(import.meta.url),
      ]
      for (const s of srcs) {
        try { if (fs.statSync(s).mtimeMs > tf) { stale = true; break } } catch {}
      }
    } catch { stale = true }
  }
  if (!stale) t = readJson(f, null)
  if (!t || !t.home || stale) {
    t = buildTable({ yuyuDir })
    try {
      const tmp = f + '.tmp-' + process.pid
      fs.writeFileSync(tmp, JSON.stringify(t, null, 2))
      fs.renameSync(tmp, f)
    } catch {}
  }
  return t
}

/** 在营业窗口里吗？分钟数；跨夜按 close>1440 处理。hours=null → null（不知道）。 */
export function openAt(hours, nowMin) {
  if (!hours) return null
  if (hours.allDay) return true
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return null
  const o = hours.openMin
  const c = hours.closeMin
  if (o == null && c == null) return null
  if (o == null) return m < c
  if (c == null) return m >= o
  if (c <= 24 * 60) return m >= o && m < c
  const c2 = c - 24 * 60
  return m >= o || m < c2
}

/** 距关门还有多少分钟；全天/不知道 → null。已关门 → 0。 */
export function minutesLeft(hours, nowMin) {
  if (!hours || hours.allDay) return null
  const c = hours.closeMin
  const m = Number(nowMin)
  if (c == null || !Number.isFinite(m)) return null
  if (c <= 24 * 60) return m < c ? c - m : 0
  // 跨夜：close 是次日分钟数
  const mm = m < c - 24 * 60 ? m + 24 * 60 : m
  return mm < c ? c - mm : 0
}

/** 这家店现在贴不贴单（按单店窗口；没登记的店返回 true 不拦）。 */
export function deliveringAt(id, nowMin) {
  const wins = SPOT_WINDOWS[String(id || '')]
  if (!wins || !wins.length) return true
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return true
  return wins.some(([s, e]) => (e >= s ? m >= s && m <= e : m >= s || m <= e))
}

/** 充电点现在能不能去：开着 + 除路程外还能充 ≥ needMin 分钟；营业时间算不出 → 不能去（不许猜）。 */
export function canChargeAt(id, nowMin, travelMin = 0, needMin = 30, table = null) {
  const t = table || loadPlaceTable()
  const p = t[String(id || '')]
  if (!p || !p.hours) return { ok: false, why: '没有营业时间，不能确认能充上' }
  if (openAt(p.hours, nowMin) === false) return { ok: false, why: '这会儿关着门' }
  if (p.hours.allDay) return { ok: true, why: '全天' }
  const left = minutesLeft(p.hours, nowMin)
  if (left == null) return { ok: false, why: '算不出还剩多久关门' }
  const need = Number(travelMin || 0) + Number(needMin || 30)
  if (left < need) return { ok: false, why: `还剩 ${left} 分钟关门，不够（路上 ${travelMin} 分 + 至少充 ${needMin} 分）` }
  return { ok: true, why: `还剩 ${left} 分钟关门` }
}

export default { DELIVERY_WINDOWS, DELIVERY_WINDOW_TEXT, SPOT_WINDOWS, buildTable, loadPlaceTable, parseHoursText, openAt, minutesLeft, deliveringAt, canChargeAt, tableFile }
