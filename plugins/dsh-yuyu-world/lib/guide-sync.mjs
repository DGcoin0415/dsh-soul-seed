/**
 * 鱼世界 · 说明书同步（2026-12-06 master 定：两天一次，放半夜）
 *
 * 做法（省调用）：
 * 1) 每 tick 只做一次极便宜的判断：距上次同步不足 48 小时、或现在不是 03:00–05:00 → 直接跳过，零调用。
 * 2) 到点才拉一次 `world_guide`（不带 topic）拿总览，里面写着「（YYYY-MM-DD 更新）」。
 * 3) 版本号跟本地记的不一样 → 把总览原文存进 state/guide-sync.json，并在 wake 里塞一条通知；
 *    真要逐章拉全量、重写要点，等 master 点头再做（那步费调用）。
 *
 * 纯逻辑，依赖注入，便于自测。
 */
export const SYNC_GAP_MS = 48 * 3600 * 1000
export const SYNC_HOUR_FROM = 3
export const SYNC_HOUR_TO = 5

export function parseGuideVersion(text) {
  const m = String(text || '').match(/（\s*(\d{4}-\d{2}-\d{2})\s*更新/)
  return m ? m[1] : ''
}

/** 北京时间的钟点（0-23） */
export function bjHour(now = Date.now()) {
  return new Date(now + 8 * 3600e3).getUTCHours()
}

/** 该不该跑：不到 48 小时、或不在半夜窗口 → 不跑。 */
export function shouldSync(meta, now = Date.now()) {
  const last = Number(meta?.at || 0)
  if (last && now - last < SYNC_GAP_MS) return { due: false, why: '不到 48 小时' }
  const h = bjHour(now)
  if (h < SYNC_HOUR_FROM || h >= SYNC_HOUR_TO) return { due: false, why: `不在半夜窗口（现在 ${h} 点）` }
  return { due: true, why: '到点' }
}

/**
 * 跑一次同步。
 * @param {object} p { meta, now, fetchGuide: async () => string }
 * @returns {{action:string, version?:string, changed?:boolean, why?:string, sample?:string}}
 */
export async function syncGuide({ meta = {}, now = Date.now(), fetchGuide } = {}) {
  const due = shouldSync(meta, now)
  if (!due.due) return { action: 'skip', why: due.why }
  let text = ''
  try {
    text = String((await fetchGuide()) || '')
  } catch (e) {
    return { action: 'error', why: `拉说明书失败：${e?.message || e}` }
  }
  const version = parseGuideVersion(text)
  if (!version) return { action: 'error', why: '总览里没找到版本号（格式可能变了）' }
  const changed = version !== String(meta.version || '')
  return {
    action: changed ? 'updated' : 'same',
    version,
    changed,
    sample: text.slice(0, 400),
  }
}
