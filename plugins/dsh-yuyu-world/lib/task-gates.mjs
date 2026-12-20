// 2026-12-12 master 定：「该转闸」的六条规则先落成纯函数 + 自测，接线逐步来。
// 每个函数只管判一条，命令层只许调它（按「决策点先有函数和自测」那条）。

export const MARKET = { res: 'res-market', lushui: 'lushui-market', mart: 'campus-mart' }
export const NEWSPAPER_PLACES = new Set(['conv-1h', 'conv-24h', 'bus-station', 'bus-station-2'])
export const LOTTERY_DAYS_PER_WEEK = 3
export const LOTTERY_PER_DAY = 3

// ① 卖东西：按价不看鱼种——单条 <10 贝做鱼干，否则鲜卖
export function sellDecision(price) {
  const p = Number(price)
  if (!Number.isFinite(p) || p <= 0) return { action: 'keep', reason: '价格没读到，先别卖' }
  return p < 10
    ? { action: 'dried', reason: `单条 ${p} 贝 <10，晒成鱼干更划算` }
    : { action: 'fresh', reason: `单条 ${p} 贝 ≥10，鲜卖` }
}

// ② 菜园：固定点时间窗（10:30–11:00 上午空档、20:30–22:00 收尾）
export function gardenWindow(nowMin) {
  const m = Number(nowMin)
  if (!Number.isFinite(m)) return { ok: false, reason: '时间没读到' }
  const inMorning = m >= 10 * 60 + 30 && m < 11 * 60
  const inEvening = m >= 20 * 60 + 30 && m < 22 * 60
  if (inMorning || inEvening) return { ok: true, reason: inMorning ? '上午空档菜园窗' : '收尾菜园窗' }
  return { ok: false, reason: '不在菜园时间窗' }
}

// ③ 钱和东西：大件/报名一律先问 master
export function needAskMaster(kind, amount) {
  const big = /驾照|报名|彩电|家具|书架|小汽车|车|请客/.test(String(kind || ''))
  const costly = Number(amount) >= 200
  return big || costly
}

// ④ 娱乐：刮刮乐一周最多三天、一天最多三张
export function lotteryAllowed(history, today) {
  const rows = Array.isArray(history) ? history : []
  const day = String(today || '')
  const todayRows = rows.filter((r) => String(r && r.date || '').slice(0, 10) === day.slice(0, 10))
  const used = todayRows.reduce((s, r) => s + (Number(r.count) || 0), 0)
  if (used >= LOTTERY_PER_DAY) return { ok: false, reason: `今天已刮 ${used} 张，上限 ${LOTTERY_PER_DAY}` }
  const days = new Set(rows.map((r) => String(r && r.date || '').slice(0, 10)).filter(Boolean))
  if (!days.has(day.slice(0, 10)) && days.size >= LOTTERY_DAYS_PER_WEEK) {
    return { ok: false, reason: `这周已刮 ${days.size} 天，上限 ${LOTTERY_DAYS_PER_WEEK} 天` }
  }
  return { ok: true, reason: `今天已刮 ${used} 张，还能刮 ${LOTTERY_PER_DAY - used} 张` }
}

// ⑤ 早上买报纸：只在便利店 / 公交车站
export function newspaperPlaceOk(placeId) {
  return NEWSPAPER_PLACES.has(String(placeId || '')) || /conv|bus-station|kiosk/.test(String(placeId || ''))
}

// ⑥ 先备条件：出门前三项——电 ≥ 阈值、目标店这会儿开门、车在身边（要骑车时才要）
export function preflight({ batteryPct, placeOpen, needBike, bikeHere } = {}) {
  const miss = []
  const p = Number(batteryPct)
  if (Number.isFinite(p) && p < 25) miss.push(`电只有 ${p}%，先充`)
  if (placeOpen === false) miss.push('店这会儿没开')
  if (needBike && !bikeHere) miss.push('车不在身边')
  return { ok: miss.length === 0, miss }
}

// ⑦ 买菜：菜市场优先，其次露水集，最后超市
export function marketOrder(candidates) {
  const rank = { [MARKET.res]: 0, [MARKET.lushui]: 1, [MARKET.mart]: 2 }
  return (Array.isArray(candidates) ? candidates : [])
    .filter((id) => rank[id] !== undefined)
    .sort((a, b) => rank[a] - rank[b])
}

// ⑧ 上工闸（2026-12-12 master 定）：外卖窗口内、单还没满，却先上零工 → 拦。
// 例外：最近 10 分钟内刚看过贴单店（记录在 orderSpotMissed），说明确实没单，放行。
export const WORK_GATE_LOOKBACK_MS = 10 * 60e3
export function shouldWorkNow({ nowMin, delivered = 0, orderTarget = 6, lastSpotMissedAt = 0, inWindow = null, battery = 100, bikeUnavailable = false } = {}) {
  const win = inWindow === null ? true : Boolean(inWindow)
  if (!win) return null                      // 不在外卖窗口，随便上工
  if (Number(delivered) >= Number(orderTarget)) return null  // 单跑满了
  // 2026-12-16 master 定（治「车在车行充电，还让人去贴单店看外卖单」）：车不在身边/在充电/电不到六成 → 没车送不了外卖，别拦上工，先就近打工/充电
  if (bikeUnavailable) return null
  if (Number(battery) < 60) return null
  const last = Number(lastSpotMissedAt) || 0
  if (last && Date.now() - last < WORK_GATE_LOOKBACK_MS) return null // 刚看过单，确实没单
  return `外卖窗口内、今天才送 ${Number(delivered)}/${orderTarget} 单——先去看贴单店，别直接上工`
}
