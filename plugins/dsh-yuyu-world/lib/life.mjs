import { BAT } from '../../../im/shared/lib/thresholds.mjs'

/**
 * 鱼世界 · 生活模块（2026-12-03 master 定：插件按模块拆）
 * 只管生活类判断：穿衣/体感建议、身体信号。纯函数，不碰 DSH 上下文。
 */

/** 从 world_now 文本读体感，给穿衣建议；不需要建议时返回 null。
 *  2026-12-06 master 定：只有「真的非常冷/非常热」才折腾衣服——屋里 22°C「有点热」这种别管。 */
export function clothesAdvice(worldNowText, now) {
  const text = String(worldNowText || '')
  const bodyLine = (text.match(/身体：[^\n]*/) || [''])[0]
  if (!/(很冷|非常冷|极冷|冷得|很热|非常热|热得|闷热)/.test(bodyLine)) return null
  const atHome = /你在：家/.test(text)
  const bjHour = new Date(now + 8 * 3600e3).getUTCHours()
  if (/冷/.test(bodyLine)) {
    let msg = atHome ? '穿衣巡检：屋里冷了，加件衣服' : '穿衣巡检：外面冷，顺路回家加件厚的'
    if (!atHome && bjHour >= 16 && bjHour <= 20) msg += '；天快黑了越晚越冷，别拖太晚'
    return msg
  }
  if (/热/.test(bodyLine)) return atHome ? '穿衣巡检：屋里热了，脱一层' : '穿衣巡检：外面热，脱一层'
  return null
}

/** 饿了判断（2026-12-04 统一到这里，「没感到饿」不算饿，别处别再自己写正则）。 */
export function isHungry(bodyText) {
  return /有点饿|饿了|很饿|饿得|肚子饿/.test(String(bodyText || ''))
}

/** 从 world_now 文本读身体不舒服信号（饿/累/生病/起泡/受伤），给一句处理建议；没有就 null。 */
export function bodyAdvice(worldNowText) {
  const bodyLine = (String(worldNowText || '').match(/身体：[^\n]*/) || [''])[0]
  if (!bodyLine) return null
  if (/嘴起泡|起泡/.test(bodyLine)) return '身体提醒：嘴起泡是营养不均衡，最近哪样（肉/菜/水果）吃少了就补几天'
  if (/生病|不舒服|发烧|头疼|胃疼/.test(bodyLine)) return '身体提醒：不舒服，先买药或回家休息，别硬扛'
  if (/受伤|划伤|崴/.test(bodyLine)) return '身体提醒：受伤了，先处理伤口或买药，别继续干重活'
  // 2026-12-04 修识别假阳性：「没感到饿」也含「饿」、「不累」也含「累」，一律改成正向匹配
  if (isHungry(bodyLine)) return '身体提醒：饿了先找地方吃'
  // 2026-12-12 master 定：删掉「累了先歇或吃口热的」这条提醒——累了只有睡觉有用，而且是晚上；
  // 白天累着照常干活，弹这条只会催人歇、误正事。
  return null
}

// ---------------------------------------------------------------
// 出门/在家体感判断（2026-12-04 从 outfit-plan.mjs 并入，同类规则归一处，省得看漏）
// 原 outfit-plan.mjs 定义了但一直没接线；现在统一从本文件拿。
// 纯函数，不自己发命令；只给「摘/穿/带/充」建议。
// ---------------------------------------------------------------
const COMFORT_RE = {
  feelHot: /体感[：:]?\s*有点热|体感[：:]?\s*热/,
  feelCold: /体感[：:]?\s*有点冷|体感[：:]?\s*冷/,
  indoorTemp: /屋里\s*(-?\d+)\s*°C/,
  outdoorTemp: /屋外\s*(-?\d+)\s*°C/,
  wearing: /穿着[：:]\s*([^\n]+)/,
  wornAcc: /戴着[：:]\s*([^\n]+)/,
  battery: /电还有\s*(\d+)%/,
}

const ACC_IDS = [
  { id: 'acc-scarf-plaid', name: '围巾' },
  { id: 'acc-glove-camel', name: '手套' },
  { id: 'acc-hat-navy', name: '帽子' },
]

/** 从 world_now 文本解析体感/温度/穿着/配件/车电。 */
export function parseComfort(nowText) {
  const t = String(nowText || '')
  const worn = []
  const accLine = t.match(COMFORT_RE.wornAcc)
  if (accLine) {
    const KEY = { 'acc-scarf-plaid': ['围巾', '围脖'], 'acc-glove-camel': ['手套'], 'acc-hat-navy': ['帽'] }
    for (const a of ACC_IDS) if ((KEY[a.id] || [a.name]).some((k) => accLine[1].includes(k))) worn.push(a.id)
  }
  const bat = t.match(COMFORT_RE.battery)
  return {
    hot: COMFORT_RE.feelHot.test(t),
    cold: COMFORT_RE.feelCold.test(t),
    indoor: Number((t.match(COMFORT_RE.indoorTemp) || [])[1]),
    outdoor: Number((t.match(COMFORT_RE.outdoorTemp) || [])[1]),
    wearing: (t.match(COMFORT_RE.wearing) || [])[1]?.trim() || '',
    wornAcc: worn,
    // 2026-12-05 修：在车上/路上时 world_now 不输出「戴着：」那行，以前会当成「一件没戴」，
    // 于是每轮把围巾手套帽子重新戴一遍（15:19、15:21 各发了 3 次 world_update）。
    // 现在没这行就标 accKnown=false，穿衣判断只在该字段为真时动配件。
    accKnown: Boolean(accLine),
    battery: bat ? Number(bat[1]) : null,
  }
}

/** 返回建议：actions 里每项 { kind, id?, why }。 */
export function outfitPlan(nowText, opts = {}) {
  const st = parseComfort(nowText)
  const indoor = Number.isFinite(st.indoor) ? st.indoor : null
  const outdoor = Number.isFinite(st.outdoor) ? st.outdoor : null
  const actions = []
  const notes = []

  // 屋里热：先摘配件（在最安全的一步，谁都别热出毛病）
  // 2026-12-05：配件状态不明（路上没「戴着：」那行）时一律不动，免得反复戴/摘空转。
  if (st.accKnown && st.hot && st.wornAcc.length) {
    for (const id of st.wornAcc) actions.push({ kind: 'take-off', id, why: '屋里热，摘配件' })
  }
  // 屋里冷：戴配件
  if (st.accKnown && st.cold && st.wornAcc.length < 3) {
    const missing = ACC_IDS.filter((a) => !st.wornAcc.includes(a.id))
    if (missing.length) actions.push({ kind: 'put-on', id: missing[0].id, why: '屋里冷，加配件' })
  }
  // 屋外冷一档：出门前提醒带棉服/围巾
  if (outdoor !== null && outdoor <= 5) {
    const thin = /短袖|单衣/.test(st.wearing)
    if (thin) actions.push({ kind: 'wear-warmer', why: `屋外 ${outdoor}°C，穿太薄` })
    else notes.push(`屋外 ${outdoor}°C，身上这身够挡风`)
  }
  if (outdoor !== null && outdoor >= 25 && /棉服|羽绒/.test(st.wearing)) {
    actions.push({ kind: 'take-off-layer', why: `屋外 ${outdoor}°C，棉服太厚` })
  }
  if (st.battery !== null && st.battery < BAT.CHARGE_NUDGE) actions.push({ kind: 'charge', why: `车电 ${st.battery}%，低于两成先充` })

  return { ...st, actions, notes }
}
