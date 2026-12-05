/**
 * 鱼世界 · 动作链（2026-12-05 master 定）
 *
 * 一件事从开头到做完，中间的步骤按顺序走，别跳、别乱：
 *   出门送外卖 = ①穿衣（睡衣先换休闲服）→ ②回想车在哪 → ③走到车那取车 → ④骑车去目的地 → ⑤交付
 * 每一步都先从 world_now 读现状判断走到哪一步，再发这一步的动作。
 */

/** 「你在：X」 */
export function parseWhere(text) {
  const m = String(text || '').match(/你在：([^\n·（(]+)/)
  return m ? String(m[1]).trim() : ''
}

/** 「电动车：停在X」 */
export function parseBike(text) {
  const m = String(text || '').match(/电动车：停在([^\n（(]+)/)
  return m ? String(m[1]).trim() : ''
}

/** 车是不是就在手边（能直接骑）。「家楼下」算在家。 */
export function bikeWithMe(text) {
  const spot = parseBike(text)
  const here = parseWhere(text)
  if (!spot) return true
  if (/楼下/.test(spot) && /家/.test(here)) return true
  return here.includes(spot) || spot.includes(here)
}

/**
 * 出门链第二步：车不在身边就先去取车。
 * 返回说明（去取车了）或 null（车在手边 / 找不到 / 取不了）。
 */
export async function ensureBike({ callMcpTool, worldNow, log = () => {} } = {}) {
  if (typeof callMcpTool !== 'function') return null
  const text = String(worldNow || '')
  if (bikeWithMe(text)) return null
  const spot = parseBike(text)
  if (!spot || /^家/.test(spot)) return null
  try {
    const findText = String((await callMcpTool('world_find', { query: spot })) || '')
    const m = findText.match(/·\s*([^\n（(]+?)\s+([a-z0-9-]+)/)
    const id = m ? m[2] : ''
    if (!id) {
      log(`取车：找不到「${spot}」的 id`)
      return null
    }
    await callMcpTool('world_go', { place: id })
    return `去 ${spot} 取车`
  } catch (e) {
    log(`去取车失败：${e?.message || e}`)
    return null
  }
}
