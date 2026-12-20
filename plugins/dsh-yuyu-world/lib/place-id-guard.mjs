/**
 * 鱼世界 · 地点 id 闸（2026-12-16 master 定）
 *
 * 病根：猜地名 id——把「湾里人家」猜成 wanli 就发 world_go，世界回 E_UNKNOWN 才发现。
 * 口径：发 world_go 之前拿 place-ids.json 台账核一遍，所有链路（会话/自动/队列）都过这一道：
 *   ① 台账里的真 id（含 name/key 别名映射、别名表里指向已知 id 的）放行；
 *   ② 不在表里的直接拦下（E_RULE），提示先用 world_find 查准 id，不真发；
 *   ③ 空表 / 读不到 → 跳过不拦（别误伤）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { PLACE_ALIAS } from './place-alias.mjs'

/** 回家 id；台账里未必收，但 world_go 一直合法。 */
export const BUILTIN_PLACE_IDS = ['home']

/**
 * 读 place-ids.json 建「已知地点表」。
 * @returns {{ids:Set<string>, nameToId:Map<string,string>, empty:boolean}}
 */
export function buildPlaceTable(raw, { alias = PLACE_ALIAS, builtin = BUILTIN_PLACE_IDS } = {}) {
  const ids = new Set()
  const nameToId = new Map()
  const addId = (v) => { const s = String(v || '').trim(); if (s) ids.add(s) }
  const addName = (n, id) => {
    const k = String(n || '').trim()
    const v = String(id || '').trim()
    if (k && v) nameToId.set(k, v)
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === 'object') {
        const id = String(v.id || '').trim()
        if (!id) continue
        addId(id)
        // 台账的 key 有的是分类词（snack/market…，真 id 其实是 snack-street/campus-mart），
        // 只当中文店名或与 id 同名的 key 才算别名，别把分类词也放行成合法 id。
        if (/[\u4e00-\u9fa5]/.test(k) || k === id) addName(k, id)
        if (v.name) addName(v.name, id)
      } else if (typeof v === 'string' && v.trim()) {
        // 兼容 { 名称: "id" } 的旧写法
        const id = v.trim()
        addId(id)
        if (/[\u4e00-\u9fa5]/.test(k) || k === id) addName(k, id)
      }
    }
  }
  // 台账里有几条真 id 才算有表；没有就跳过不拦（别误伤）
  const empty = ids.size === 0
  // 别名表只认指向已知 id 的；指向表外（比如旧写法 wanli）的不认，照样拦
  for (const [k, v] of Object.entries(alias || {})) {
    const to = String(v || '').trim()
    if (!to) continue
    if (ids.has(to) || builtin.includes(to)) addName(k, to)
  }
  for (const b of builtin) addId(b)
  return { ids, nameToId, empty }
}

export function loadPlaceTable(yuyuDir) {
  const dir = yuyuDir || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'yuyu')
  let raw = null
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'place-ids.json'), 'utf8'))
  } catch {
    raw = null
  }
  return buildPlaceTable(raw)
}

/**
 * 2026-12-20 补（地点表靠人教）：world_find 认出来的真 id 自动补进 place-ids.json。
 * 写之前先备份旧文件（.bak-learn-<ts>）；已知 id 不重复写；写失败静默不拦业务。
 * @returns {boolean} 是否新增了条目
 */
export function learnPlace(yuyuDir, id, name) {
  const dir = yuyuDir || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'yuyu')
  const pid = String(id || '').trim().toLowerCase()
  const pname = String(name || '').trim()
  if (!pid || !/^[a-z][a-z0-9-]{1,}$/.test(pid)) return false
  const file = path.join(dir, 'place-ids.json')
  let raw = {}
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { raw = {} }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    // 已经有人记过这个 id（任意 key 指向它）就不再写
    for (const v of Object.values(raw)) {
      const vid = v && typeof v === 'object' ? String(v.id || '') : String(v || '')
      if (vid.trim().toLowerCase() === pid) return false
    }
    const key = pname || pid
    raw[key] = { id: pid, name: pname || pid, seenAt: new Date().toISOString() }
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak-learn')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8')
      return true
    } catch { return false }
  }
  return false
}

function normPlace(x) {
  return String(x || '').trim().replace(/[\s_]+/g, '-').toLowerCase()
}

/**
 * 校验一个地名/地点 id 是否在已知地点表里。
 * @returns {{ok:boolean, skipped?:boolean, id?:string, why?:string, message?:string}}
 */
export function checkPlaceId(place, table) {
  const raw = String(place == null ? '' : place).trim()
  if (!raw) return { ok: true, skipped: true, why: '空地点' }
  if (!table || table.empty) return { ok: true, skipped: true, why: '地点表为空或读不到' }
  for (const cand of [raw, normPlace(raw)]) {
    if (table.ids.has(cand)) return { ok: true, id: cand, why: '已知 id' }
    const mapped = table.nameToId.get(cand)
    if (mapped && table.ids.has(mapped)) return { ok: true, id: mapped, why: '别名' }
  }
  return {
    ok: false,
    place: raw,
    message: `[E_RULE] 地点 id「${raw}」不在已知地点表里（别猜 id）——先用 world_find 查准 id 再发 world_go`,
  }
}

/**
 * 2026-12-18：猜错地点名时，从台账里按「名字/拼音前缀/字词重合」挑出像的真地点，
 * 直接塞进拦截提示让模型照抄（别只回一句「world_find 查准」让它再猜一轮）。
 * @returns {{id:string, name:string, score:number}[]}
 */
export function suggestPlaces(place, table, limit = 5) {
  const raw = String(place == null ? '' : place).trim()
  if (!raw || !table || table.empty) return []
  const low = raw.toLowerCase().replace(/[\s_]+/g, '-')
  const tokens = low.split(/[^a-z0-9\u4e00-\u9fa5]+/).filter((t) => t.length >= 2)
  const bigrams = (s) => {
    const out = new Set()
    for (const t of String(s).toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/)) {
      if (/^[a-z0-9]+$/.test(t)) continue // ascii 词按前缀算，别拿字母二元组凑分
      for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
    }
    return out
  }
  const qBig = bigrams(raw)
  const cands = new Map()
  const note = (id, name) => {
    const key = id || name
    if (!key) return
    const prev = cands.get(key) || { id: id || name, name }
    if (name && (!prev.name || name.length > prev.name.length)) prev.name = name
    cands.set(key, prev)
  }
  for (const id of table.ids || []) note(id, '')
  for (const [n, id] of table.nameToId || []) note(id, n)
  const out = []
  for (const c of cands.values()) {
    let score = 0
    const cid = String(c.id || '').toLowerCase()
    const cname = String(c.name || '')
    // 拼音前缀：tiema-repair 里的 tiema 命中 tiema-bike
    for (const t of tokens) {
      if (t.length >= 3 && cid.startsWith(t)) score += 3
      else if (t.length >= 4 && cid.split('-').includes(t)) score += 3
    }
    // 中文名/名的二元组重合
    const cb = bigrams(cname)
    for (const g of qBig) if (cb.has(g)) score += 1
    // 名或 id 直接包含
    if (cname && raw.length >= 2 && (cname.includes(raw) || raw.includes(cname))) score += 3
    if (raw.length >= 2 && cid.includes(low) && low.length >= 3) score += 2
    if (score > 0) out.push({ id: c.id, name: c.name, score })
  }
  out.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)))
  return out.slice(0, limit)
}

export default { buildPlaceTable, loadPlaceTable, checkPlaceId, suggestPlaces, BUILTIN_PLACE_IDS }
