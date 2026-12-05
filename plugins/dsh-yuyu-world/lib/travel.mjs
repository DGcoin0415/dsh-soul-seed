/**
 * 鱼世界 · 出行（2026-12-03 master 定：充电并进出行，路线规划一起放）
 *
 * 管三件事，都是「出门走路」相关的：
 *   1. 充电点地图：回执里看到带「充电」的店自动抄进 charge-points.json，没有就用老的硬编码两个点
 *   2. 接单点 / 给区：按所在区就近取，不跨区跑（省电）
 *   3. 就近挑点：从「你在：xxx」判区，按区 + 电量 + 轮询游标挑下一个接单点
 *
 * 这个模块不放 world_go 调用本身（各模块自己发），只给数据 + 挑点判断。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadPlaceIds } from './place-ids.mjs'

export function makeTravel({ YUYU_DIR }) {
  const CHARGE_FILE = path.join(YUYU_DIR, 'charge-points.json')
  // 2026-12-04 master 定：地点 id 不再写死（原来这里是 snack-street/hongtang-mlt 这些现实里猜的）。
  // 唯一的来源是「地点台账」——world_now 回来时抠出来的真 id。
  function pickupPool() {
    try {
      return Object.values(loadPlaceIds() || {})
        .map((e) => String((e && e.id) || '').trim())
        .filter((id) => id && id !== 'home')
    } catch {
      return []
    }
  }
  const AUTO_PICKUP = [] // 兼容旧引用：真正的池子用 pickupPool() 现取

  /** 充电点地图：回执里看到带「充电」的店，就自动抄进 charge-points.json */
  function harvestChargePoints(text) {
    try {
      const t = String(text || '')
      if (!t.includes('充电')) return
      const found = []
      const re = /·\s*([^\s·()（）]+)\s+([a-z][a-z0-9-]{2,})\s*（([^）]*)）/g
      let m
      while ((m = re.exec(t))) {
        const name = String(m[1] || '').trim()
        const id = String(m[2] || '').trim()
        const desc = String(m[3] || '')
        if (!name || !id || !/充电/.test(desc)) continue
        const kind = /修车/.test(desc) ? '充电/修车' : '充电'
        found.push({ place: id.split('-')[0] || '', name, id, kind })
      }
      if (!found.length) return
      let doc = { note: '车充电点：从 world_now/world_find 里带「充电」的店自动抄下来', updated: '', points: [] }
      try {
        const old = JSON.parse(fs.readFileSync(CHARGE_FILE, 'utf8'))
        if (old && typeof old === 'object') doc = { ...doc, ...old }
      } catch {}
      if (!Array.isArray(doc.points)) doc.points = []
      const have = new Set(doc.points.map((p) => String((p && p.id) || '')))
      let added = 0
      for (const f of found) {
        if (have.has(f.id)) continue
        doc.points.push(f)
        have.add(f.id)
        added++
      }
      if (!added) return
      doc.updated = new Date().toISOString().slice(0, 10)
      fs.mkdirSync(path.dirname(CHARGE_FILE), { recursive: true })
      fs.writeFileSync(CHARGE_FILE, JSON.stringify(doc, null, 2), 'utf8')
      console.log(`[yuyu-world] 充电点地图 +${added} 个：${found.map((f) => f.name).join('、')}`)
    } catch {}
  }

  /** 充电点：只认 charge-points.json（从 world_now / 回执里带「充电」的店抄下来的），不写死 */
  function loadChargePlaces() {
    try {
      const doc = JSON.parse(fs.readFileSync(CHARGE_FILE, 'utf8'))
      const ids = (doc.points || [])
        .map((p) => String((p && p.id) || '').trim())
        .filter((id) => id && id !== 'home')
      if (ids.length) return ids
    } catch {}
    return []
  }
  const AUTO_CHARGE = loadChargePlaces()

  /** 各区里的接单点：2026-12-04 起不再写死 id，直接从地点台账里取（台账是 world_now 抠的） */
  const ZONE_OF = {}

  /** 从「你在：xxx」那句判所在区（2026-12-03 从 auto-job 抽过来） */
  function zoneOf(here) {
    const t = String(here || '')
    if (/青屿大学|大学城|北门|银杏里|钟楼/.test(t)) return '大学城'
    if (/北山|坡前|枫岭|北坡/.test(t)) return '北山'
    if (/老城|骑楼|铜炉|东门/.test(t)) return '老城'
    if (/海滨|北堤|潮信|拾力|海湾/.test(t)) return '海滨'
    return ''
  }

  /**
   * 按所在区挑下一个接单点（同区优先、轮询游标）。
   * @returns {{ place: string, zone: string, cursor: number, lowBat: boolean }}
   */
  function pickOrderSpot({ here = '', bat = '', cursor = 0 } = {}) {
    const zone = zoneOf(here)
    const lowBat = bat !== '' && Number(bat) < 40
    const pool = pickupPool()
    if (!pool.length) return { place: '', zone, cursor: 0, lowBat }
    const i = Number(cursor || 0) % pool.length
    return { place: pool[i], zone, cursor: (i + 1) % pool.length, lowBat }
  }

  return {
    AUTO_PICKUP,
    CHARGE_FILE,
    harvestChargePoints,
    loadChargePlaces,
    AUTO_CHARGE,
    ZONE_OF,
    zoneOf,
    pickOrderSpot,
  }
}
