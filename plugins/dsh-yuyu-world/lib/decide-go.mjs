// 出门决策（2026-12-13 master 定：把 world_go 路上那堆各拦各的闸收成一个判定）
// 铁律：状态只在这里解析一次；别处只读它给出的结果，不许再各自 match 文本。
// 返回：{ ok, reason, state }  —— ok=false 时 reason 直接就是给用户的那一句
import fs from 'node:fs'
import path from 'node:path'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
import { inDeliveryWindow } from './delivery-window.mjs'
import { loadPlaceTable, openAt, minutesLeft } from './place-table.mjs'

const HOME = process.env.USERPROFILE || process.env.HOME
const YU = path.join(HOME, '.dsh', 'yuyu')

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback }
}

// 充电点 / 招工点：一律来自台账，不手写
export function loadSpots() {
  const charge = readJson(path.join(YU, 'charge-points.json'), { points: [] })
  const chargeIds = new Set((charge.points || []).map((p) => String(p.id || p.place || '')).filter(Boolean))
  // 2026-12-20 master 定：营业时间改读统一表（place-table），每次重读时重建落盘
  const table = loadPlaceTable({ refresh: true })
  const workshops = readJson(path.join(YU, 'state', 'work-shops.json'), [])
  const workIds = new Set((Array.isArray(workshops) ? workshops : []).map((s) => String(s.id || s.place || '')).filter(Boolean))
  return { chargeIds, workIds, table }
}

// 2026-12-20 master 定：能充 = 开着 且 剩余营业 ≥ 到店路程 + 至少 30 分钟；营业时间算不出 → 不能充（不许猜）。
// 数据来自统一表 place-table（营业时间 + 贴单时间一张表）。
export const CHARGE_TRAVEL_MIN = 10
export const CHARGE_NEED_MIN = 30
export function chargePointOpen(id, nowMin, _chargeHours = {}, travelMin = CHARGE_TRAVEL_MIN, table = null) {
  const t = table || loadPlaceTable()
  const p = t[String(id || '')]
  if (!p || !p.hours) return false
  if (openAt(p.hours, nowMin) === false) return false
  if (p.hours.allDay) return true
  const left = minutesLeft(p.hours, nowMin)
  if (left == null) return false
  return left >= Number(travelMin || 0) + CHARGE_NEED_MIN
}

// 世界状态：唯一允许从 world_now 文本里解析的地方
export function readWorldState(nowText) {
  const t = String(nowText || '')
  const here = ((t.match(/你在：([^·\n(（]+)/) || [])[1] || '').replace(/[（(].*$/, '').trim()
  const bikeAt = ((t.match(/电动车：停在([^（(\n]+)/) || [])[1] || '').replace(/[（(].*$/, '').trim()
  const bikePct = Number(((t.match(/电还有\s*(\d+)\s*%/) || t.match(/电\s*(\d+)\s*%/) || [])[1]))
  const bikeCharging = /在充电|充电中/.test(((t.match(/电动车：([^\n]*)/) || [])[1] || ''))
  const riding = /你在：.*路上/.test(t) || /坐车|骑车|步行/.test((t.match(/你在：([^\n]+)/) || [])[1] || '')
  const bikeHere = Boolean(bikeAt) && Boolean(here) && (bikeAt === here || here.startsWith(bikeAt) || bikeAt.startsWith(here))
  return {
    here,
    bikeAt,
    battery: Number.isFinite(bikePct) ? bikePct : null,
    bikeHere,
    bikeCharging,
    riding,
  }
}

export { inDeliveryWindow }

/**
 * 出门判定：只回答「现在能不能去这个地方」，不回答「该不该去」。
 * @returns {{ok:boolean, reason:string|null, state:object, kind:string}}
 */
export function decideGo({ nowText, place, nowMin, delivered = 0, orderTarget = 6, lastSpotMissedAt = 0, spots = null, by = '' } = {}) {
  const st = readWorldState(nowText)
  const { chargeIds, workIds, table = loadPlaceTable() } = spots || loadSpots()
  const target = String(place || '')
  const base = { state: st, kind: 'normal' }

  if (!target) return { ...base, ok: false, reason: '没填去哪' }

  // ① 充电点：电不够去充是前置条件，任何窗口都放行——但关门的充电点充不了，得看营业时间
  if (chargeIds.has(target)) {
    if (!chargePointOpen(target, nowMin, {}, CHARGE_TRAVEL_MIN, table)) {
      const openOnes = [...chargeIds].filter((id) => chargePointOpen(id, nowMin, {}, CHARGE_TRAVEL_MIN, table))
      return { ...base, ok: false, reason: `「${target}」这会儿关着门，充不了电${openOnes.length ? `；这会儿能充的：${openOnes.join(' / ')}` : '；这会儿没有充电点开着，先回家充'}` }
    }
    return { ...base, ok: true, reason: null, kind: 'charge' }
  }

  // ② 车不在身边还按「骑车」去，直接说清楚
  // 2026-12-13 修：只有真要骑电动车才拦——打车/走路/公交不看电量，不然连打车都被拒（今天 16:03 踩的）。
  const wantsBike = /ebike|bike/i.test(String(by || ''))
  if (wantsBike && st.battery !== null && st.battery < BAT.MIN_ORDER && !st.bikeHere && !chargeIds.has(target)) {
    // 2026-12-19 修：车不在身边时叫去“充电点插上”是空话——充电点得车在那儿才有用。说清车停在哪、这会儿哪些点开着。
    const openCharge = [...chargeIds].filter((id) => chargePointOpen(id, nowMin, {}, CHARGE_TRAVEL_MIN, table)).slice(0, 3)
    const where = st.bikeAt ? `车停在「${st.bikeAt}」` : '车也不在身边'
    // 2026-12-19 master 纠：电低又在充电时别叫人跑过去取车（15% 到了也骑不了）——让车充着，人在这段时间附近做事/等电够；没在充电才说要先取车
    if (st.bikeCharging) {
      return { ...base, ok: false, reason: `电只有 ${st.battery}%，${where}正充着电——别急着取车，等它充够再说；等的时候就在附近找点事做（看单/打工/吃饭）` }
    }
    return { ...base, ok: false, reason: `电只有 ${st.battery}%，${where}——要骑车先去把车取来；这会儿能充电的：${openCharge.length ? openCharge.join(' / ') : '没有（先回家充）'}` }
  }

  // ③ 招工点 + 外卖窗口没跑满：先跑单
  if (workIds.has(target) && inDeliveryWindow(nowMin) && Number(delivered) < Number(orderTarget)) {
    const fresh = lastSpotMissedAt && Date.now() - Number(lastSpotMissedAt) < 10 * 60e3
    // 2026-12-16 master 定（治「车在车行充电，人走去贴单店看外卖单」的自相矛盾）：
    // 车不在身边、或在充电、或电不到六成 → 没车送不了外卖，别拦去上工；先就近打工/充电。
    const noBike = !st.bikeHere || st.bikeCharging
    // 2026-12-20 master 定（统一口径）：不看死 60%——送外卖这趟够不够电按趟算；
    // 这里没有目的地路程，取兜底线 30%（=单程 8 分钟往返耗 14% + 20% 保底，guard/travel-by 同源公式）。
    const lowBat = st.battery !== null && st.battery < 30
    if (!fresh && !(st.battery !== null && st.battery < BAT.MIN_ORDER) && !noBike && !lowBat) {
      return { ...base, ok: false, reason: `外卖窗口内、才送 ${Number(delivered)}/${orderTarget} 单——先去看贴单店，别直接上工` }
    }
  }

  return { ...base, ok: true, reason: null }
}
