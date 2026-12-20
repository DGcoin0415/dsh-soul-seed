// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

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
import { makePlaceHours } from './place-hours.mjs'
import { inDeliveryWindow, inSpotWindow, takeUnregisteredSpots } from './delivery-window.mjs'

export function makeTravel({ YUYU_DIR }) {
  const CHARGE_FILE = path.join(YUYU_DIR, 'charge-points.json')
  // 2026-12-04 master 定：地点 id 不再写死（原来这里是 snack-street/hongtang-mlt 这些现实里猜的）。
  // 唯一的来源是「地点台账」——world_now 回来时抠出来的真 id。
  // 2026-12-09 修（08:41 被派去「海边站」看外卖单）：池子原来是全部地点（车站、园区全算接单点）。
  // 现在只留真贴单店：能力台账里标着「送外卖」的，或已知贴单店 id。
  const KNOWN_ORDER_IDS = new Set([
    'oldtown-noodles', 'seafood', 'street-coffee', 'wanli', 'yuhuo', 'milk-tea',
    'canteen', 'snack-street', 'zaochun-buns', 'beipo-buns', 'rongxia-rice',
  ])
  function pickupPool() {
    try {
      const ids = Object.values(loadPlaceIds() || {})
        .map((e) => String((e && e.id) || '').trim())
        .filter((id) => id && id !== 'home')
      let tagsOf = {}
      try {
        const db = JSON.parse(fs.readFileSync(path.join(YUYU_DIR, 'state', 'place-actions.json'), 'utf8'))
        tagsOf = db && db.nearby && typeof db.nearby === 'object' ? db.nearby : {}
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
      const real = ids.filter((id) => KNOWN_ORDER_IDS.has(id)
        || String((tagsOf[id] && tagsOf[id].tags ? tagsOf[id].tags.join('、') : '')).includes('送外卖'))
      return real.length ? real : ids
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
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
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
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
  }

  /** 充电点：只认 charge-points.json（从 world_now / 回执里带「充电」的店抄下来的），不写死 */
  function loadChargePlaces() {
    try {
      const doc = JSON.parse(fs.readFileSync(CHARGE_FILE, 'utf8'))
      const ids = (doc.points || [])
        .map((p) => String((p && p.id) || '').trim())
        .filter((id) => id && id !== 'home')
      if (ids.length) return ids
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
    return []
  }
  const AUTO_CHARGE = loadChargePlaces()

  /** 各区里的接单点：2026-12-04 起不再写死 id，直接从地点台账里取（台账是 world_now 抠的） */
  const ZONE_OF = {}

  /** 从「你在：xxx」那句判所在区（2026-12-03 从 auto-job 抽过来） */
  function zoneOf(here) {
    const t = String(here || '')
    // 2026-12-09 修：状态可能是「去枫岭米粉的路上（步行）」——里面含店名，会被判成北山区，
    // 然后专挑北山最远的店。路上不判区（返回空，按全池轮询）。
    if (/去[^\n]*的路上|准备出发/.test(t)) return ''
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
  function pickOrderSpot({ here = '', bat = '', cursor = 0, skip = [] } = {}) {
    // 2026-12-06 master 定：过了饭点窗口就不再专门跑接单点——窗口外只顺路看单，
    // 这里直接返回空，让上游按轨道去钓鱼/零工，别再把人往小吃街门口带。
    const bj = new Date(Date.now() + 8 * 3600e3)
    const hm = bj.getUTCHours() * 60 + bj.getUTCMinutes()
    // 2026-12-07 补早餐窗口（6:00–10:30，早春/北坡包子铺送外卖）
    // 2026-12-09 master 定：窗口统一到 lib/delivery-window.mjs——原来这里 17:00–20:00、
    // 轨道写 19:00–23:30，两处不一样，19:30 决策说去、轨道说不去，来回拉。
    const inMeal = inDeliveryWindow(hm)
    if (!inMeal) return { place: '', zone: zoneOf(here), cursor: 0, lowBat: false, skipped: 'out-of-window' }
    const zone = zoneOf(here)
    const lowBat = bat !== '' && Number(bat) < 40
    // 2026-12-06 master 定：就近要连电量一起算——电不够跑回来的「近」也是坑。
    // 不到 25% 直接不出去看单（先去充）；25–40% 只在同区挑，别跨区。
    const batNum = Number(bat)
    if (Number.isFinite(batNum) && batNum > 0 && batNum < 25) {
      return { place: '', zone, cursor: 0, lowBat: true, skipped: 'low-battery' }
    }
    const all0 = pickupPool()
    if (!all0.length) return { place: '', zone, cursor: 0, lowBat }
    // 2026-12-09 修：不再写死「早上只两家包子铺」——master 说早餐贴单的不止那两家。
    // 池子已经按「送外卖」能力筛过，这会儿开没开交给下面的营业时间台账判。
    const all = all0
    // 2026-12-06 master 定：今天刚去过的店短时间别再跑——skip 里是冷却中的 id，
    // 全都在冷却就退回轮询（不能因此不出门）。
    const skipSet = new Set((Array.isArray(skip) ? skip : []).map((x) => String(x)))
    const fresh = all.filter((id) => !skipSet.has(String(id)))
    let pool = fresh.length ? fresh : all
    // 2026-12-09 master 定：营业时间查台账（world_find/world_now 行尾记下来的）；
    // 台账明确写着这会儿没开的，直接踢出池子——不再靠写死窗口猜。
    try {
      const ph = makePlaceHours({ YUYU_DIR })
      const bjP = new Date(Date.now() + 8 * 3600e3)
      const nowP = bjP.getUTCHours() * 60 + bjP.getUTCMinutes()
      const openOnes = pool.filter((id) => ph.isOpen(id, nowP) !== false)
      if (openOnes.length) pool = openOnes
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
    // 2026-12-10 修（14:53 跑错到湾里人家）：只看了「全城窗口」没看「单店窗口」——
    // 湾里人家 14:53 不在它自己的贴单时段（11:00–13:30、17:00–20:30），挑中了也白跑。
    // 现在按单店窗口过滤；全在窗口外就返回空，让上游按轨道去干别的。
    try {
      const bjS = new Date(Date.now() + 8 * 3600e3)
      const nowS = bjS.getUTCHours() * 60 + bjS.getUTCMinutes()
      // 2026-12-11 master 定（13:13 估 8 分钟、实际 18 分钟、到那 13:31 已关窗）：
      // 没有距离表就按保守值估 + 留 5 分钟余量，宁可不跑也不白跑。同区 15 分钟、跨区 25 分钟。
      const estMin = (id) => (ZONE_OF[id] && zone && ZONE_OF[id] === zone ? 15 : 25) + 5
      const inSpot = pool.filter((id) => inSpotWindow(id, nowS) && inSpotWindow(id, nowS + estMin(id)))
      // 2026-12-16（改动单 1-11）：没登记贴单窗口的店不再静默放行——留一条痕，看到就 world_now 看牌子补表。
      try {
        const unk = takeUnregisteredSpots()
        if (unk.length) silent('travel.mjs', new Error(`贴单窗口未登记：${unk.slice(0, 6).join('、')}（先按放行处理；去之前 world_now 看牌子，回来补 SPOT_WINDOWS）`))
      } catch {}
      if (inSpot.length) pool = inSpot
      else return { place: '', zone, cursor: 0, lowBat, skipped: 'spot-out-of-window' }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/travel.mjs", e) }
    // 2026-12-08 master 定：同区优先——别为了看单跨区跑十几分钟；同区的店轮完才跨区。
    // （原来只有电 <40% 才收敛到同区，正常电量会全城轮询，刚在红汤记就轮到 16 分钟外的海鲜排档。）
    if (zone) {
      const sameZone = pool.filter((id) => ZONE_OF[id] === zone)
      if (sameZone.length) pool = sameZone
    }
    const i = Number(cursor || 0) % pool.length
    return { place: pool[i], zone, cursor: (i + 1) % pool.length, lowBat, cooling: all.length - fresh.length }
  }

  // 2026-12-07 master 定：买菜优先序——先菜市场，其次露水集，最后超市。
  const SHOP_PLACES = ['res-market', 'lushui-market', 'campus-mart']

  return {
    AUTO_PICKUP,
    CHARGE_FILE,
    harvestChargePoints,
    loadChargePlaces,
    AUTO_CHARGE,
    ZONE_OF,
    zoneOf,
    SHOP_PLACES,
    pickOrderSpot,
  }
}
