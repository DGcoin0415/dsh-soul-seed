/**
 * 鱼世界 · 地点能力台账（2026-12-05 master 定）
 *
 * 要解决的事：卖鱼该去哪、哪个点卖得贵、这个点到底能干什么——以前全靠临场翻 world_now，
 * 卖不掉就撂下。现在把每次 world_now 里现成的信息抠出来存台账，分门别类：
 *   ① 这一带每个点的能力（卖鱼 / 送外卖 / 打零工 / 充电 / 存柜 / 看书 / 理发 …）
 *   ② 当前位置能做的动作（id + 价钱 + 耗时）
 *   ③ 当前做不了的（省得白跑）
 *   ④ 卖鱼的实收价（哪卖的、什么鱼、几个贝）
 *
 * 数据文件：<YUYU_DIR>/state/place-actions.json、fish-prices.json
 */

import fs from 'node:fs'
import path from 'node:path'

const MAX_NEARBY = 400
const MAX_KEEP = 400

const readJson = (p, dflt) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(v, null, 2))
}

/** 从 world_now 原文里抠出：当前地点、能做、做不了、这一带各点能力。 */
export function parsePlaceCapabilities(nowText) {
  const t = String(nowText || '')
  if (!t) return null
  const out = { place: '', placeId: '', actions: [], blocked: [], nearby: [], work: '', at: Date.now() }

  // 当前地点：你在：铜炉记　／　铜炉记（tonglu）· 海滨区 · 11:00–02:00
  const at = (t.match(/你在：([^\n（(]+)/) || [])[1]
  if (at) out.place = at.trim()
  const head = t.match(/^(.+?)（([a-z0-9-]{2,})）·/m)
  if (head) { out.place = out.place || head[1].trim(); out.placeId = head[2] }

  // 能做的动作：从「在这里能做（world_do）：」往下，连续的 · 行
  const grab = (marker, stopRe) => {
    const i = t.indexOf(marker)
    if (i < 0) return []
    const rest = t.slice(i + marker.length)
    const lines = rest.split(/\r?\n/)
    const arr = []
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) { if (arr.length) break; else continue }
      if (!line.startsWith('·')) break
      arr.push(line.replace(/^·\s*/, ''))
    }
    return arr
  }
  out.actions = grab('在这里能做（world_do）：').map(parseActionLine).filter(Boolean)
  // 「这里现在做不了的：翻一翻垃圾桶（…）、堆沙堡（在 07:00–17:30）」是同一行逗号隔开的
  const blockedLine = (t.match(/这里现在做不了的：([^\n]*)/) || [])[1]
  if (blockedLine) {
    out.blocked = [...blockedLine.matchAll(/([^、]+?)（[^）]*）/g)].map((m) => m[1].trim()).filter(Boolean)
  }
  const workLine = (t.match(/打零工（world_do 填 work 上一班）：([^\n]*)/) || [])[1]
  if (workLine) out.work = workLine.trim()

  // 这一带：整段是「· 名称 id（能力、能力） · 名称 id（能力）」挤在一行或几行里
  const nearIdx = t.indexOf('这一带')
  if (nearIdx >= 0) {
    const near = t.slice(nearIdx).split(/\r?\n/).slice(0, 4).join(' ')
    for (const part of near.split(/ · /).map((s) => s.trim().replace(/^·\s*/, '').replace(/^这一带（[^）]*）：/, '')).filter(Boolean)) {
      const m = part.match(/^(.+?)\s+([a-z0-9-]{2,})（([^）]*)）/)
      if (!m) continue
      if (/这一带/.test(m[1])) continue
      const tags = m[3].split('、').map((s) => s.trim()).filter(Boolean)
      out.nearby.push({ name: m[1].trim(), id: m[2], tags, raw: part.slice(0, 120) })
      if (out.nearby.length >= MAX_NEARBY) break
    }
  }
  return out
}

function parseActionLine(line) {
  // 吃一顿鸳鸯锅 yuanyang —— 58 贝，30 分钟
  const m = line.match(/^(.*?)\s+([a-z][a-z0-9-]{1,})?\s*(?:——\s*(.*))?$/)
  if (!m) return null
  const label = (m[1] || '').trim()
  if (!label) return null
  const id = (m[2] || '').trim()
  const extra = (m[3] || '').trim()
  return { label, id, extra }
}

/** 卖鱼回执：「你在海鲜排档卖了 1 条虾虎鱼，得到 7 贝」 */
export function parseFishSale(text, placeName = '') {
  const t = String(text || '')
  const m = t.match(/卖了\s*(\d+)\s*条\s*([^\s，,。]+).*?得到\s*(\d+)\s*贝/)
  if (!m) return null
  return { count: Number(m[1]), fish: m[2], pay: Number(m[3]), unit: Number(m[3]) / Math.max(1, Number(m[1])), place: placeName, at: Date.now() }
}

export function makePlaceActions({ YUYU_DIR, log = () => {} } = {}) {
  const actionsFile = () => path.join(YUYU_DIR, 'state', 'place-actions.json')
  const pricesFile = () => path.join(YUYU_DIR, 'state', 'fish-prices.json')

  return {
    /** world_now 回执就调这个：只增不覆盖关键信息，同点合并。 */
    recordNow(nowText) {
      try {
        const p = parsePlaceCapabilities(nowText)
        if (!p || (!p.placeId && !p.place)) return 0
        const db = readJson(actionsFile(), { places: {}, nearby: {} })
        const key = p.placeId || p.place
        const prev = db.places[key] || {}
        db.places[key] = {
          name: p.place || prev.name || key,
          id: p.placeId || prev.id || '',
          actions: mergeById(prev.actions, p.actions).slice(0, 60),
          blocked: [...new Set([...(prev.blocked || []), ...p.blocked])].slice(0, 60),
          work: p.work || prev.work || '',
          seenAt: p.at,
          count: Number(prev.count || 0) + 1,
        }
        for (const n of p.nearby) {
          const old = db.nearby[n.id] || {}
          db.nearby[n.id] = { name: n.name, tags: [...new Set([...(old.tags || []), ...n.tags])], raw: n.raw, seenAt: p.at }
        }
        const keys = Object.keys(db.places)
        if (keys.length > MAX_KEEP) {
          keys.sort((a, b) => Number(db.places[a].seenAt || 0) - Number(db.places[b].seenAt || 0))
          for (const k of keys.slice(0, keys.length - MAX_KEEP)) delete db.places[k]
        }
        writeJson(actionsFile(), db)
        return 1
      } catch (e) {
        log(`能力台账记录失败：${e?.message || e}`)
        return 0
      }
    },

    /** 卖鱼回执就调这个：记下哪个点、什么鱼、几个贝。 */
    recordSale(text, placeName = '') {
      try {
        const s = parseFishSale(text, placeName)
        if (!s) return 0
        const db = readJson(pricesFile(), { prices: {} })
        const k = `${s.fish}@${s.place || '未知'}`
        const old = db.prices[k] || { fish: s.fish, place: s.place, samples: [] }
        old.samples = [...(old.samples || []), { unit: s.unit, pay: s.pay, count: s.count, at: s.at }].slice(-20)
        old.lastUnit = s.unit
        old.maxUnit = Math.max(Number(old.maxUnit || 0), s.unit)
        db.prices[k] = old
        writeJson(pricesFile(), db)
        return 1
      } catch (e) {
        log(`鱼价记录失败：${e?.message || e}`)
        return 0
      }
    },

    /** 哪些点能卖鱼（先查台账，再 world_find）。 */
    sellPlaces() {
      try {
        const db = readJson(actionsFile(), { places: {}, nearby: {} })
        const hits = Object.entries(db.nearby || {})
          .filter(([, v]) => (v.tags || []).some((x) => /卖|收鱼|收旧/.test(x)))
          .map(([id, v]) => ({ id, name: v.name, tags: v.tags }))
        return hits
      } catch { return [] }
    },

    /** 查某个点能干什么。 */
    actionsAt(q) {
      try {
        const db = readJson(actionsFile(), { places: {}, nearby: {} })
        const hit = Object.entries(db.places || {}).find(([k, v]) => k === q || v.name === q || String(v.name || '').includes(q))
        return hit ? hit[1] : null
      } catch { return null }
    },

    /** 一页摘要，给规则/提示用。 */
    summary(max = 12) {
      try {
        const db = readJson(actionsFile(), { places: {}, nearby: {} })
        const sell = this.sellPlaces()
        const places = Object.values(db.places || {})
          .sort((a, b) => Number(b.seenAt || 0) - Number(a.seenAt || 0))
          .slice(0, max)
          .map((p) => `· ${p.name}${p.id ? `（${p.id}）` : ''}：${(p.actions || []).slice(0, 6).map((a) => a.label).join('、') || '（没记到动作）'}`)
        return { sell, places }
      } catch { return { sell: [], places: [] } }
    },
  }
}

function mergeById(old = [], add = []) {
  const map = new Map()
  for (const a of [...(old || []), ...(add || [])]) {
    if (!a || !a.label) continue
    const k = `${a.id || ''}|${a.label}`
    map.set(k, { ...(map.get(k) || {}), ...a })
  }
  return [...map.values()]
}
