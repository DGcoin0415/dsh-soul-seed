/**
 * 鱼世界 · 地点闸（2026-12-09 master 定：看窄了要能一处修、处处用）
 *
 * 起因：判断「能不能去/该不该去」总是只看一个字段——先是早餐店名单，后是「送外卖」标签，
 * 结果把人带去关门的店、把车站当贴单店。这里把判定收成一处，所有发 world_go 的地方共用：
 *   ① 营业时间（place-hours 台账：world_find / world_now 行尾记下来的）
 *   ② 能力标签（place-actions 台账：送外卖 / 卖鱼 / 打零工 / 充电 / 存柜 …）
 *   ③ 电量（去远的地方电太低就别去）
 *   ④ 携带上限（小件 12 样 / 中件 3 件，快满别再买/捡）
 *   ⑤ 每日次数（E_QUOTA 只能事后拦，这里只做「已知用完就别再发」）
 * 返回 { ok, blocked, reasons[], why }，调用方只决定「拦不拦」，判据都在这。
 *
 * 纯本地读写；查不到就返回 ok=true（不知道≠不行），但会写进 reasons 的 unknown。
 */
import fs from 'node:fs'
import path from 'node:path'
import { makePlaceHours } from './place-hours.mjs'

const readJson = (p, dflt) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}

const TAGS_EAT = ['吃', '饭', '面', '粉', '烤', '串', '麻辣烫', '包子', '馄饨', '汉堡', '食堂']

/**
 * 纯判定（可单测）：给地点 id + 现场情况，返回能不能去。
 * @param {object} p
 * @param {string} p.placeId
 * @param {object} p.hours      makePlaceHours(...) 的实例（可空）
 * @param {object} p.tagsById   { id: [标签…] }（能力台账，可空）
 * @param {number} p.nowMin     北京时间当天分钟数
 * @param {number} p.battery    电动车电量（可空）
 * @param {number} p.minBattery 低电阈值，默认 20
 * @param {boolean} p.carryFull 携带是否已满
 * @param {number} p.quotaOutAt 今天出行额度用完的时间戳（0=没用完）
 */
export function checkPlaceGo({ placeId = '', hours = null, tagsById = {}, nowMin = null, battery = null, minBattery = 20, carryFull = false, quotaOutAt = 0 } = {}) {
  const reasons = []
  let blocked = false
  const id = String(placeId || '')
  if (!id) return { ok: true, blocked: false, reasons: ['no-id'], why: '' }

  // ① 营业时间：台账明确说没开 → 拦。查不到不拦，但记 unknown。
  try {
    if (hours && typeof hours.isOpen === 'function' && nowMin != null) {
      const open = hours.isOpen(id, nowMin)
      if (open === false) { blocked = true; reasons.push('closed') }
      else if (open === null) reasons.push('hours-unknown')
    }
  } catch { reasons.push('hours-error') }

  // ② 能力：给了 needTags 才判（不传就不管，避免到处误伤）
  // （需要按用途传 needTags，如 ['送外卖']）

  // ③ 电量：低于阈值还要去 → 拦（近处可以走，所以只在电量 <10% 时硬拦）
  // 2026-12-09 修：battery 为空时 Number(null)=0 会被误判成 0%——先确认真给了数。
  const batKnown = battery !== null && battery !== undefined && battery !== '' && Number.isFinite(Number(battery))
  if (batKnown && Number(battery) < 10) {
    blocked = true
    reasons.push('low-battery')
  } else if (batKnown && Number(battery) < Number(minBattery)) {
    reasons.push('battery-low')
  }

  // ④ 携带满：买东西/捡东西前用；这里只给信号
  if (carryFull) reasons.push('carry-full')

  // ⑤ 次数：今天出行额度已知用完 → 拦
  if (Number(quotaOutAt) > 0) { blocked = true; reasons.push('quota-go') }

  const why = reasons.join(',')
  return { ok: !blocked, blocked, reasons, why }
}

/** 从世界文本里抠电量 / 携带 / 今日分钟数，给上面的判定用。 */
export function contextFromNowText(text) {
  const t = String(text || '')
  const bat = Number((t.match(/电还有\s*(\d+)%/) || [])[1] || NaN)
  const bj = new Date(Date.now() + 8 * 3600e3)
  const nowMin = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  const small = Number((t.match(/小东西\s*(\d+)\s*样/) || [])[1] || NaN)
  const mid = Number((t.match(/中件\s*(\d+)\s*件/) || [])[1] || NaN)
  const carryFull = (Number.isFinite(small) && small >= 12) || (Number.isFinite(mid) && mid >= 3)
  return { battery: Number.isFinite(bat) ? bat : null, nowMin, carryFull, small, mid }
}

/** 所有链路共用：带台账实例 + 现成文本，判一个地点现在能不能去。 */
export function makePlaceGate({ YUYU_DIR }) {
  const hours = makePlaceHours({ YUYU_DIR })
  function tagsOf(id) {
    try {
      const db = readJson(path.join(YUYU_DIR, 'state', 'place-actions.json'), { places: {}, nearby: {} })
      const n = (db.nearby && db.nearby[id]) || (db.places && db.places[id]) || null
      return n && Array.isArray(n.tags) ? n.tags : []
    } catch { return [] }
  }
  return {
    hours,
    record: (text) => hours.record(text),
    hasTag(id, tag) {
      const t = String(tag || '')
      if (!t) return true
      return tagsOf(id).some((x) => String(x).includes(t))
    },
    /**
     * 统一入口：给地点 id + 现场文本（world_now / world_find 原文都行），返回判定结果。
     * @param {string} placeId
     * @param {object} opts { text, needTags: string[], minBattery, quotaOutAt }
     */
    check(placeId, opts = {}) {
      const ctx = contextFromNowText(opts.text || '')
      const res = checkPlaceGo({
        placeId,
        hours,
        tagsById: {},
        nowMin: ctx.nowMin,
        battery: Number.isFinite(Number(opts.battery)) ? Number(opts.battery) : ctx.battery,
        minBattery: opts.minBattery,
        carryFull: Boolean(opts.carryFull ?? ctx.carryFull),
        quotaOutAt: opts.quotaOutAt || 0,
      })
      const need = Array.isArray(opts.needTags) ? opts.needTags : []
      for (const tag of need) {
        if (!this.hasTag(placeId, tag)) {
          res.blocked = true
          res.ok = false
          res.reasons.push(`no-${tag}`)
          if (tag === '送外卖' && TAGS_EAT.some((k) => String(tag).includes(k))) res.reasons.push('not-eat-place')
        }
      }
      res.why = res.reasons.join(',')
      return res
    },
  }
}
