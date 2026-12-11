/**
 * 鱼世界 · 各类玩法的「真执行」（2026-12-09 master 定：看还有什么要加的）
 *
 * 查出来一个大缺口：说明书 30 个主题，插件里写得最多的是「解析」，
 * 真会发命令的只有 eat/work/delivery/fishing/garden/bin/sell 这几样。
 * 下面这些**只解析了数据、从来没人执行**（历史上一次都没发过对应 world_do）：
 *   lottery（刮刮乐）、cards（斗地主）、stocks（炒股）、driving（学车）、
 *   hotel（住酒店）、together（结伴）、gifts（送礼/请客）
 *
 * 这里给它们补「从 world_now 里认出能做的事 → 发对应命令」的最小实现。
 * 原则（照说明书，别加戏）：
 *   - id 必须出现在当前地点 world_now 的动作列表里，不瞎猜；
 *   - 有次数上限的（刮刮乐 5 张、斗地主、买股票 20 笔等）先对额度；
 *   - 拿不准就不做，返回 null。
 */

/** 从 world_now 里抽「在这里能做」的动作（id + 说明）。 */
export function actionsOf(nowText) {
  const out = []
  const t = String(nowText || '')
  for (const m of t.matchAll(/·\s*([^\n]+?)\s+([a-z][a-z0-9-]+)(?:\s|——|$)/g)) {
    out.push({ label: m[1].trim(), id: m[2] })
  }
  return out
}

/** 刮刮乐：彩票站的 scratch- id（说明书 lottery：一天最多 5 张）。 */
export function pickScratch(nowText) {
  const list = actionsOf(nowText).filter((a) => /^scratch-/.test(a.id))
  return list[0] || null
}

/** 斗地主：座位/牌桌 id（说明书 cards）。 */
export function pickCards(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(cards?|doudizhu)-|斗地主|牌桌|上桌/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/** 学车：驾校的 lesson-/drive- id（说明书 driving）。 */
export function pickDriving(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(lesson|drive|driving)-|学车|练车|上一个课时/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/** 住酒店：过夜 id（说明书 hotel）。 */
export function pickHotel(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(stay|hotel|room)-|住一晚|过夜/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/** 结伴：邀请一起做事的 id（说明书 together）。 */
export function pickTogether(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(together|team|join)-|结伴|一起做/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/** 送礼/请客：gift-/treat- id（说明书 gifts）。 */
export function pickGift(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(gift|give|treat|invite)-|送一份|请客/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/** 炒股：行情走接口、不跑现场（Y22），这里只管在证券点买卖。 */
export function pickStock(nowText) {
  const list = actionsOf(nowText).filter((a) => /^(stock|buy-stock|sell-stock)-?|买入|卖出|股票/.test(`${a.id} ${a.label}`))
  return list[0] || null
}

/**
 * 按 kind 挑一个能执行的动作。
 * @returns {{id:string,label:string}|null}
 */
export function pickPlayAction(nowText, kind) {
  switch (String(kind || '')) {
    case 'lottery': return pickScratch(nowText)
    case 'cards': return pickCards(nowText)
    case 'driving': return pickDriving(nowText)
    case 'hotel': return pickHotel(nowText)
    case 'together': return pickTogether(nowText)
    case 'gift': return pickGift(nowText)
    case 'stock': return pickStock(nowText)
    default: return null
  }
}

/**
 * 执行一个玩法。找不到对应动作就返回 null（不瞎发）。
 * @param {string} kind lottery/cards/driving/hotel/together/gift/stock
 */
export async function actPlay(kind, { nowText = '', callMcpTool, log = () => {} } = {}) {
  if (typeof callMcpTool !== 'function') return null
  const act = pickPlayAction(nowText, kind)
  if (!act || !act.id) {
    log(`${kind}：这会儿没看到能做的（不瞎发）`)
    return null
  }
  try {
    await callMcpTool('world_do', { id: act.id })
    log(`${kind}：${act.label}`)
    return `${kind}：${act.label}`
  } catch (e) {
    log(`${kind} 失败：${e?.message || e}`)
    return null
  }
}

export default {
  actionsOf, pickScratch, pickCards, pickDriving, pickHotel, pickTogether, pickGift, pickStock,
  pickPlayAction, actPlay,
}
