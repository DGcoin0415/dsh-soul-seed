/**
 * 鱼世界 · 营业时间台账（2026-12-09 master 定）
 *
 * 起因：master 问「开店的时间表没有吗？」——有，但没存下来。说明书没有总表，
 * 营业时间只写在每次 world_find / world_now 的那行尾巴：
 *   「营业到 10:30」「全天开放」「04:00–11:00」「现在关着门」「到的时候关着门」
 * 以前找单/卖鱼靠写死的窗口猜，猜错就把人往关门的店带（今早海排档）。
 * 现在把每次看到的时间抠下来存 <YUYU_DIR>/state/place-hours.json，用之前先查这里。
 *
 * 纯本地读写；查不到就说没查到，别猜。
 */
import fs from 'node:fs'
import path from 'node:path'

const readJson = (p, dflt) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(v, null, 2))
}

const hm = (h, m) => Number(h) * 60 + Number(m)

/** 从一行里抠营业时间：a–b / 营业到 hh:mm / 全天 / 现在关着。 */
export function parseLineHours(line) {
  const s = String(line || '')
  // 2026-12-10 修：world_find 写的是「到的时候关着门（05:30–20:00）」——那是**预计到达时**关门，
  // 不是现在关门，不能记成 closed（今晚就是这句把渔具店锁死，地点闸一直不让人去）。
  // 关着门/打烊 这些词照算，但整句带「到的时候 / 到了…关着门」的就当预计，不算当下。
  const hasClosedWord = /现在关着|关着门|还没开门|已打烊|现在休息/.test(s)
  const predictedClosed = /到的时候[^。；;]*关着门|到了[^。；;]*关着门/.test(s)
  const closed = hasClosedWord && !predictedClosed
  const allDay = /全天|24\s*小时|24:00/.test(s)
  let openMin = null
  let closeMin = null
  const range = s.match(/(\d{1,2}):(\d{2})\s*[–\-~～]\s*(\d{1,2}):(\d{2})/)
  if (range) {
    openMin = hm(range[1], range[2])
    closeMin = hm(range[3], range[4])
    if (closeMin < openMin) closeMin += 24 * 60 // 过零点 11:00–02:00
  } else {
    const closeOnly = s.match(/营业到\s*(\d{1,2}):(\d{2})/)
    if (closeOnly) closeMin = hm(closeOnly[1], closeOnly[2])
  }
  if (allDay) closeMin = 24 * 60
  if (!closed && openMin == null && closeMin == null && !allDay) return null
  return { openMin, closeMin, allDay, closed }
}

/** 从 world_find / world_now 原文里抠「名称 id（…）…时间」。 */
export function parseHours(text) {
  const out = {}
  const t = String(text || '')
  const pick = (name, id, tail) => {
    const n = String(name || '').trim().replace(/^这一带[^：]*：/, '')
    const h = parseLineHours(tail)
    if (!n || !h) return
    if (/这一带|别的区|你在/.test(n)) return
    out[id] = { name: n, id, ...h, at: Date.now() }
  }
  for (const line of t.split(/\r?\n/)) {
    // ① 列表行「· 名称 id（能力…）…营业到 10:30」；一行里可能挤好几个（这一带）
    const reList = /·\s*([^（·\n]+?)\s+([a-z][a-z0-9-]{2,})（([^）]*)）([\s\S]*?)(?=\s·\s|$)/g
    let m
    while ((m = reList.exec(line))) pick(m[1].replace(/^·\s*/, ''), m[2], `${m[3]} ${m[4]}`)
    // ② 地点头「名称（id）· 区 · 04:00–11:00 · 有垃圾桶」（world_now 第一行）
    const hd = line.match(/^\s*([^（·\n]+?)（([a-z][a-z0-9-]{2,})）([\s\S]*)$/)
    if (hd) pick(hd[1].replace(/^·\s*/, ''), hd[2], hd[3])
  }
  return out
}

export function makePlaceHours({ YUYU_DIR, log = () => {} } = {}) {
  const file = () => path.join(YUYU_DIR, 'state', 'place-hours.json')
  return {
    /** 看到 world_find / world_now 就往这里记；只补不删。 */
    record(text) {
      try {
        const found = parseHours(text)
        const ids = Object.keys(found)
        if (!ids.length) return 0
        const db = readJson(file(), {})
        for (const id of ids) db[id] = { ...(db[id] || {}), ...found[id] }
        writeJson(file(), db)
        return ids.length
      } catch (e) {
        log(`营业时间台账记录失败：${e?.message || e}`)
        return 0
      }
    },
    /** 查一个点的营业时间；没记录返回 null（不许猜）。 */
    get(id) {
      try {
        const db = readJson(file(), {})
        const v = db[String(id || '')]
        return v && typeof v === 'object' ? v : null
      } catch { return null }
    },
    /**
     * 现在开没开：没记录 → null（调用方自己决定要不要去）；有记录 → true/false。
     * 过零点的店（11:00–02:00）按「>=open 或 <close-24h」算。
     */
    isOpen(id, nowMin) {
      const v = this.get(id)
      if (!v) return null
      // 2026-12-11 修（二食堂被锁死）：某次非营业时段看到「还没开门」就记成 closed:true，
      // 从此永久判关门，11 点窗口开着也去不了。现在 closed 只在当天有效（记的时间跨天就作废）。
      if (v.closed) {
        const at = Number(v.at || 0)
        // 2026-12-12 master 定（治「二食堂中午又被锁死」）：closed 只在记下后 30 分钟内有效——
        // 之前按「当天有效」，早上看到没开门就锁一整天，11 点窗口开着也去不了。
        if (at && Date.now() - at < 30 * 60e3) return false
      }
      if (v.allDay) return true
      const m = Number(nowMin)
      if (!Number.isFinite(m)) return null
      const o = v.openMin
      const c = v.closeMin
      if (o == null && c == null) return null
      if (o == null) return m < c
      if (c == null) return m >= o
      if (c <= 24 * 60) return m >= o && m < c
      const c2 = c - 24 * 60
      return m >= o || m < c2
    },
  }
}
