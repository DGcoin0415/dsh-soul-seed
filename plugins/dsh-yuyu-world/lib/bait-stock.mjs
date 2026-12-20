/**
 * 鱼世界 · 手上饵/窝料的份数（唯一解析，2026-12-15 修）
 *
 * 根因：guard.mjs / pending-conditions.mjs / fishing-guide.mjs 各自用
 *   /cast-bait-[a-z-]+[^\n]*?还剩\s*(\d+)/
 * 只数带「还剩 N」的行，没拆封的整盒（只有「你有 1 盒（10 只）」没有「还剩」）一律算 0；
 * 16:38 在北堤，手上 44 份饵 + 24 份窝料被算成 18 竿，被「不够 20 竿」硬拦，甩不了竿。
 *
 * 口径按 world_now 的钓鱼段原文：
 *   用沙蚕甩一竿 cast-bait-worm —— 你有 2 盒（其中一盒用了一些，还剩 2 条）  → (2-1)*10 + 2 = 12
 *   撒虾粉窝料打窝 chum-shrimp —— … 你有 2 袋（其中一袋用了一些，还剩 5 份） → (2-1)*10 + 5 = 15
 *   用活虾饵甩一竿 cast-bait-shrimp —— 你有 1 盒                                → 10
 * 说明书：鱼饵一盒 10 份/只/条，窝料一袋 10 份（渔具店 listing 的「一盒（10 份）」）。
 * 兼容老格式（「· 红虫 cast-bait-worm —— 还剩 12 份」没有「你有 N 盒」时按 12 算）。
 * 括号里写「用了一些」但没写还剩多少 → 那一份记 0（拿不准不夸）。
 */
export const UNITS_PER_PACK = 10

/**
 * 逐样解析 world_now 里带 cast-bait- / chum- 的行。
 * @param {string} text world_now 原文
 * @returns {Array<{id:string, packs:number, count:number}>} 去重（同 id 取大值），未排序
 */
export function stockOf(text) {
  const t = String(text || '')
  // 一项到顿号/换行为止（world_now 的「在这里能买」整段一行、几样商品用顿号隔开，
  // 不切段会把后面几样的「你有 N 盒」全算到前面一样头上）
  const re = /(cast-bait-[a-z0-9-]+|chum-[a-z0-9-]+)([^\n、]*)/g
  const byId = new Map()
  let m
  while ((m = re.exec(t)) !== null) {
    const line = m[0]
    const id = m[1]
    let count = 0
    const packsM = line.match(/你有\s*(\d+)\s*(?:盒|袋)/)
    if (packsM) {
      const packs = Number(packsM[1])
      const leftM = line.match(/还剩\s*(\d+)/)
      const opened = /用了一些|用了一点/.test(line)
      if (leftM) count = Math.max(0, packs - 1) * UNITS_PER_PACK + Number(leftM[1])
      else if (opened) count = Math.max(0, packs - 1) * UNITS_PER_PACK
      else count = packs * UNITS_PER_PACK
      const prev = byId.get(id)
      byId.set(id, { id, packs, count: Math.max(count, prev ? prev.count : 0) })
    } else {
      const leftM = line.match(/还剩\s*(\d+)/)
      if (!leftM) continue
      count = Number(leftM[1])
      const prev = byId.get(id)
      byId.set(id, { id, packs: 0, count: Math.max(count, prev ? prev.count : 0) })
    }
  }
  return [...byId.values()]
}

/**
 * 手里饵 + 窝料合计份数（够不够 20 竿的判据）。
 * @param {string} text world_now 原文
 * @returns {{bait:number, chum:number, total:number, hasBaitList:boolean, items:Array<{id:string,packs:number,count:number}>}}
 */
export function baitAndChumStock(text) {
  const items = stockOf(text)
  const baitItems = items.filter((x) => x.id.startsWith('cast-bait-'))
  const bait = baitItems.reduce((a, x) => a + x.count, 0)
  const chum = items.filter((x) => x.id.startsWith('chum-')).reduce((a, x) => a + x.count, 0)
  return { bait, chum, total: bait + chum, hasBaitList: baitItems.length > 0, items }
}

export default { UNITS_PER_PACK, stockOf, baitAndChumStock }
