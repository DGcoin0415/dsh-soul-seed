// 2026-12-19 master 定：「选去哪打工/接单」前先把车当资源算进去——
// 车不在身边（停在车行/别处）时，先提醒去取车再走，别先步行/坐车去远的店或单。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export function readWorldSnapshot(base = path.join(os.homedir(), '.dsh', 'yuyu')) {
  try { return JSON.parse(fs.readFileSync(path.join(base, 'state', 'world-state.json'), 'utf8')) } catch { return null }
}

/** 车不在身边时的提醒行；不需要提醒返回 ''。 */
export function bikeReminder(snap) {
  const b = snap && snap.bike
  if (!b) return ''
  const at = String(b.at || '').trim()
  const pct = Number(b.pct)
  if (!at || !Number.isFinite(pct)) return ''
  const place = String(snap.placeId || '')
  // 人就在车所在的地方 / 车就在家楼下人也在家 → 不用提醒
  const atHome = /家楼下|楼下|银杏里|家/.test(at)
  if (atHome && (place === 'home' || /^家/.test(String(snap.place || '')))) return ''
  // 人就在车停的地方（如车行）：按地点 id 或 place 名认，不为中文正则冒险
  const atBikeShop = /车行|bike-shop/.test(at)
  if (atBikeShop && (place === 'bike-shop' || /车行/.test(String(snap.place || '')))) return ''
  if (place && place === at) return ''
  if (pct < 20) return `【车】电动车停在${at}${b.charging ? '（在充电）' : ''}，电只剩 ${pct}%：先充，别骑远；办事就近步行或坐公交。`
  // 2026-12-20 master 定：充电中不到 20% 才劝先充；20% 以上别拦着取车/骑走（送外卖底线 20%）。
  // 2026-12-20 master 纠：20% 只是底线，不是放行线——电要够这趟（往返耗电+20% 保底，按 30%）才放行。
  if (b.charging && pct < 30) return `【车】电动车停在${at}（在充电），电 ${pct}% 不够送一趟外卖（要 ≥30%：往返耗电+20% 保底）：先充，就近办事走路（≤8 分钟）或坐公交/打车。`
  return `【车】电动车停在${at}${b.charging ? '（在充电）' : ''}，电 ${pct}%${pct >= 60 ? '、够骑' : ''}：要骑车办事先去 world_go ${at} 取车再走，别先步行/坐车去远的店或单，也别把车扔在那儿。`
}
