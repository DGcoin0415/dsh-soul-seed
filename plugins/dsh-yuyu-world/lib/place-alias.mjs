/**
 * 鱼世界 · 地点模板（2026-12-12 master 定）
 *
 * 病根：地点 id 靠记忆拼，`old-town-noodles` 这种根本不存在，世界回 E_UNKNOWN，
 * 插件再用「候选」乱修（改成 shili-res 之类），人就跑错地方。
 *
 * 口径：所有「去某地」在发之前先过这一个模板——
 *   ① 真 id 直接用；
 *   ② 别名（中文名/口语/旧写法）→ 映射到真 id；
 *   ③ 查不到 → 原样返回，由发送层交给世界判（世界会回候选，不进自动修）。
 *
 * 只登记「确认过的 id」：世界回执/世界候选/台账原文里出现过的，不猜。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 别名 → 真 id。只放核过的，不猜。 */
export const PLACE_ALIAS = {
  // 2026-12-15 master 定「不要用猜的」：只留台账 shops.jsonl / world_now 里核过的 id，
  // 错写旧 id（noodle/cafe-corner/res-kitchen/bbq/qiantan...）全删，不靠别名表兜——
  // 写错就让世界回 E_UNKNOWN，再按 world_now/world_find 查。
  // 中文名（世界里的店名）→ 世界/台账真 id
  二食堂: 'canteen',
  青屿大学二食堂: 'canteen',
  老街面馆: 'noodle',
  湾里人家: 'res-kitchen',
  // 2026-12-17：模型常把店名写成拼音 id，直接掰回真 id
  wanli: 'res-kitchen',
  'wan-li': 'res-kitchen',
  wanlirenjia: 'res-kitchen',
  'wanli-renjia': 'res-kitchen',
  街角咖啡: 'cafe-corner',
  // 2026-12-18：她 13:04 自己拼了 tiema-repair 被闸拦，补口语写法（都指铁马修车铺，正在充电点）
  铁马修车铺: 'tiema-bike',
  铁马修车: 'tiema-bike',
  'tiema-repair': 'tiema-bike',
  榕下米粉: 'rongxia-rice',
  红汤记: 'hongtang-mlt',
  红汤记麻辣烫: 'hongtang-mlt',
  渔火烧烤: 'bbq',
  北门小吃街: 'snack-street',
  早春包子铺: 'zaochun-buns',
  北坡包子铺: 'beipo-buns',
  浅滩奶茶: 'milk-tea',
  海鲜排档: 'seafood',
  强盛鱼市: 'qiangsheng-fish',
  青禾超市: 'campus-mart',
  东操场: 'east-field',
  家: 'home',
  家里: 'home',
}

function norm(x) {
  return String(x || '').trim().replace(/[\s_]+/g, '-').toLowerCase()
}

/** 已知真 id 集合（从 place-ids.json 读；读不到就空集）。 */
export function loadPlaceIds(imDir) {
  try {
    const p = path.join(imDir || path.join(process.env.USERPROFILE || '', '.dsh', 'yuyu'), 'place-ids.json')
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
    const ids = []
    if (Array.isArray(raw)) ids.push(...raw)
    else if (raw && typeof raw === 'object') {
      for (const v of Object.values(raw)) {
        if (v && typeof v === 'object' && v.id) ids.push(v.id)
        else if (typeof v === 'string' && v.trim()) ids.push(v.trim())
      }
    }
    return new Set(ids.map((x) => String(x).trim()).filter(Boolean))
  } catch {
    return new Set()
  }
}

/**
 * 把 master/规则里的说法解析成真 id。
 * @returns {id:string, changed:boolean, why:string}
 */
export function resolvePlace(place, { ids = new Set(), alias = PLACE_ALIAS, names = new Map() } = {}) {
  const raw = String(place || '').trim()
  if (!raw) return { id: '', changed: false, why: '空' }
  if (ids.has(raw)) return { id: raw, changed: false, why: '真 id' }
  if (names.get(raw)) return { id: names.get(raw), changed: true, why: '台账名' }
  const a = alias[raw]
  if (a && (!ids.size || ids.has(a))) return { id: a, changed: a !== raw, why: '别名表' }
  const n = norm(raw)
  if (ids.has(n)) return { id: n, changed: n !== raw, why: '规范化' }
  if (names.get(n)) return { id: names.get(n), changed: true, why: '台账名(规范化)' }
  const a2 = alias[n]
  if (a2 && (!ids.size || ids.has(a2))) return { id: a2, changed: a2 !== raw, why: '别名表(规范化)' }
  return { id: raw, changed: false, why: '没登记，交给世界判' }
}

export default { PLACE_ALIAS, resolvePlace, loadPlaceIds }
