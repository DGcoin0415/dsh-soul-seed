/**
 * 鱼世界 · 结构化状态快照（2026-12-11 master 定）
 *
 * 病根：位置、车在哪、在做什么、电量，全靠各处重复读 world_now 的中文句子再猜。
 * 同一份文本被 decide.mjs、execute-chain.mjs、wake-tick.mjs 各解析一遍，口径不一，
 * 于是出现「车在家楼下」（旧快照）、「在路上」当成「已到」这类错。
 *
 * 这里做一件事：**一次解析、落盘一份、大家只读这份**。
 *  - parseSnapshot(text)：把 world_now 文本解析成结构（复用已有的解析口径，不另造一套）
 *  - saveSnapshot / readSnapshot：写到 ~/.dsh/yuyu/state/world-state.json
 *  - snapshotAgeMs：判断快照有多旧（太旧就别拿来下结论）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseWorldNow } from './decide.mjs'
import { bikeStateOf } from './execute-chain.mjs'

export function stateFile() {
  const dir = String(process.env.DSH_YUYU_HOME || '').trim()
  const base = dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'yuyu')
  return path.join(base, 'state', 'world-state.json')
}

/** 2026-12-12 master 定：地点 id / 店开没开 / 价目，也在这份快照里结构化出来。 */
function shopsFile() {
  const dir = String(process.env.DSH_YUYU_HOME || '').trim()
  const base = dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'yuyu')
  return path.join(base, 'ledger', 'shops.jsonl')
}

export function loadShops() {
  try {
    const f = shopsFile()
    if (!fs.existsSync(f)) return []
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch { return [] }
}

/** 中文店名 → 地点 id（台账里 name 相等或互相包含就认，认不出返回 ''）。 */
export function resolvePlaceId(placeName, shops = loadShops()) {
  const n = String(placeName || '').trim()
  if (!n) return ''
  for (const s of shops) {
    const name = String(s && s.name || '')
    if (!name) continue
    if (name === n) return String(s.id || '')
  }
  for (const s of shops) {
    const name = String(s && s.name || '')
    if (name && (n.includes(name) || name.includes(n))) return String(s.id || '')
  }
  return ''
}

/** 营业时间文本 → {openNow: true|false|null, hours}；判不出来就是 null（不瞎猜）。 */
export function openNowOf(shop, nowMin) {
  const hours = String((shop && shop.hours) || '')
  const m = hours.match(/(\d{1,2}):(\d{2})\s*[–\-~至到]\s*(\d{1,2}):(\d{2})/)
  if (!m) return { openNow: null, hours }
  const a = Number(m[1]) * 60 + Number(m[2])
  const b = Number(m[3]) * 60 + Number(m[4])
  const t = Number.isFinite(nowMin) ? nowMin : (new Date(Date.now() + 8 * 3600e3).getUTCHours() * 60 + new Date(Date.now() + 8 * 3600e3).getUTCMinutes())
  const open = a <= b ? (t >= a && t < b) : (t >= a || t < b)
  return { openNow: open, hours }
}

/** 「在这里能买/能卖/收废品」里的条目 → [{name,id,price}]（价目结构化）。 */
export function parsePrices(text) {
  const out = []
  const lines = String(text || '').split('\n')
  let inBlock = false
  for (const line of lines) {
    if (/在这里能(买|卖)|收废品|能买的东西|能卖的东西/.test(line)) { inBlock = true; continue }
    if (/^\s*$/.test(line)) { inBlock = false; continue }
    if (!inBlock) continue
    const m = line.match(/([^\s（(]+)\s+([a-z0-9-]{3,})\s*(?:——|—|-)?\s*(\d+)\s*贝/i)
    if (m) out.push({ name: m[1].trim(), id: m[2], price: Number(m[3]) })
  }
  return out
}


/** MCP 回执可能是字符串、{text}、{content:[{text}]}，统一取文本。 */
export function textOf(out) {
  if (!out) return ''
  if (typeof out === 'string') return out
  if (typeof out.text === 'string') return out.text
  const c = out.content
  if (Array.isArray(c)) return c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('\n')
  if (out.result) return textOf(out.result)
  return ''
}

/** 「在做：X（HH:MM 下班/结束）」→ { name, endsAt(分钟), kind } */
export function parseDoing(text) {
  const s = String(text || '')
  const line = (s.match(/在做[：:]\s*([^\n]+)/) || [])[1] || ''
  if (!line) return null
  const name = line.replace(/（[^）]*）\s*$/, '').trim()
  // 时间段「21:18–22:18」取结束那个（最后一个 HH:MM）；单个 HH:MM 就是它
  const times = line.match(/\d{1,2}:\d{2}/g) || []
  const hm = times.length ? times[times.length - 1].match(/(\d{1,2}):(\d{2})/) : null
  const endsAt = hm ? Number(hm[1]) * 60 + Number(hm[2]) : null
  const kind = /打零工|上班|打工/.test(name) ? 'work'
    : /睡觉|睡/.test(name) ? 'sleep'
    : /吃|饭|喝/.test(name) ? 'eat'
    : /在去|路上/.test(name) ? 'travel'
    : 'other'
  return { name, endsAt, kind }
}

/** 「在去 X 的路上」→ 目的地 X；不是在路上返回 ''。 */
export function travelTo(text) {
  const s = String(text || '')
  const m = s.match(/在去([^\n的]+)的路上/) || s.match(/正在前往([^\n，,。]+)/)
  return m ? String(m[1]).trim() : ''
}

/** 体感档位：hot / cold / ok */
export function parseFeel(text) {
  const s = String(text || '')
  const m = s.match(/体感[：:]\s*([^\n]+)/)
  if (!m) return { feel: '', hot: false, cold: false }
  const v = m[1]
  return { feel: v.trim(), hot: /热/.test(v), cold: /冷|凉/.test(v) }
}

/** 解析成一份结构快照（只解析，不落盘）。 */
export function parseSnapshot(text, now = Date.now()) {
  const t = String(text || '')
  const base = (() => { try { return parseWorldNow(t) || {} } catch { return {} } })()
  const bike = (() => { try { return bikeStateOf(t) || null } catch { return null } })()
  const doing = parseDoing(t)
  const feel = parseFeel(t)
  // 电量：decide 只认「电量 N%」，世界多数时候写「电还有 25%」「电 47%」，这里补齐口径
  const pctOf = (line) => {
    const m = String(line || '').match(/(?:电还有|电量|还剩|电)\s*(\d{1,3})\s*%/)
    return m ? Number(m[1]) : null
  }
  const bikeLine = (t.match(/电动车[：:][^\n]+/) || [])[0] || ''
  const anyPct = pctOf(bikeLine) != null ? pctOf(bikeLine) : pctOf(t)
  const battery = base.battery == null ? anyPct : Number(base.battery)
  // 2026-12-12 master 定：地点 id、店开没开、价目都进快照——闸只读这份，不再各自解析中文。
  const placeName = String(base.where || base.place || '').trim()
  const shops = (() => { try { return loadShops() } catch { return [] } })()
  const placeId = (() => { try { return resolvePlaceId(placeName || travelTo(t), shops) } catch { return '' } })()
  const shop = (() => {
    try {
      const s = shops.find((x) => x && String(x.id) === placeId)
      return s ? { id: placeId, name: String(s.name || ''), ...openNowOf(s), kinds: s.kinds || [] } : null
    } catch { return null }
  })()
  const prices = (() => { try { return parsePrices(t) } catch { return [] } })()
  return {
    at: now,
    place: placeName,
    body: String(base.body || '').trim(),
    battery,
    carrying: String(base.carrying || '').trim(),
    bike: bike ? { here: !!bike.here, at: String(bike.where || ''), pct: anyPct, charging: /充电/.test(t) } : (bikeLine ? { here: false, at: '', pct: anyPct, charging: /充电/.test(t) } : null),
    doing,
    travelTo: travelTo(t),
    placeId,
    shop,
    prices,
    feel: feel.feel,
    hot: feel.hot,
    cold: feel.cold,
    // 「在做」里的时间到了没（分钟制，跨天按 +24h 近似）
    raw: t.slice(0, 400),
  }
}

export function saveSnapshot(snap, file = stateFile()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(snap), 'utf8')
    return true
  } catch { return false }
}

export function readSnapshot(file = stateFile()) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!o || !o.at) return null
    return o
  } catch { return null }
}

export function snapshotAgeMs(snap, now = Date.now()) {
  if (!snap || !snap.at) return Infinity
  return Math.max(0, now - Number(snap.at))
}

/** 快照里「现在到底在哪」：在路上就返回目的地并标记 travel。 */
export function whereNow(snap) {
  if (!snap) return { place: '', traveling: false }
  if (snap.travelTo) return { place: snap.travelTo, traveling: true }
  return { place: snap.place, traveling: false }
}

/** 一条 world_now 回执 → 落盘快照。返回快照或 null。 */
export function noteWorldNow(out, now = Date.now()) {
  const t = textOf(out)
  if (!t || !/你在|电量/.test(t)) return null
  const snap = parseSnapshot(t, now)
  if (!snap.place && !snap.body) return null
  saveSnapshot(snap)
  return snap
}
