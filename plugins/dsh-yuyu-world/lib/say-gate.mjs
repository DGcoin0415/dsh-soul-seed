/**
 * 鱼世界 · 说话前的硬条件（2026-12-09 master 定，照着说明书）
 *
 * 说明书「别的鱼和说话」原文：
 *   - 「world_say 对一只鱼说话…在同一个地方、对方醒着：当面说；在同一个地方、对方在发呆、
 *     睡着：是留言…**不在一起：只有好友能收到**，是消息」
 *   - 「当面说的话、留言…新消息下面写着说话的鱼现在还在不在这里；**不在了，就当面说不了了，
 *     不是好友就回不了**」
 *
 * 17:43 那次就是这么失败的：
 *   world_say {"fish":"和鱼鱼#8088"} → [E_RULE] 你们不在同一个地方，也不是好友
 * （当时好友申请还没通过，人也不在海鲜排档）
 *
 * 所以发之前先判两件事：人在不在周围、是不是好友。两样都不是就别发——发了就是白记一次格式错误，
 * 攒到 30 次账号被暂停。
 */

/** 从 world_now 的「周围」里拿出在场的人（名字#编号）。 */
export function nearFishOf(nowText) {
  const t = String(nowText || '')
  const out = new Set()
  const re = /([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})/g
  let m
  while ((m = re.exec(t)) !== null) out.add(m[1])
  return out
}

/**
 * 这个人在不在身边。
 * 严格一点：只在「周围」那一段里找，别把「好友申请：X」这类也算成在场。
 */
export function isNearby(nowText, who) {
  const t = String(nowText || '')
  const name = String(who || '')
  if (!name) return false
  // 周围那一段：从「周围」开始，到下一个空行/下一大段为止
  const seg = (t.match(/周围[：:]?\s*\n?([\s\S]{0,1200})/) || [])[1] || ''
  if (seg && seg.includes(name)) return true
  // 有的写法没「周围」标题，直接一行「看到了 X」
  if (new RegExp(`看到[了过]?[^\\n]{0,20}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) return true
  return false
}

/** 从 world_now 里看好友申请里有没有这个人（申请中 = 还不是好友）。 */
export function isApplying(nowText, who) {
  const t = String(nowText || '')
  const name = String(who || '')
  if (!name) return false
  return new RegExp(`好友申请[：:][^\\n]{0,24}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)
}

/**
 * 能不能给这个人发话。
 * @returns {{ok:boolean, why:string, mode:'face'|'message'|''}}
 */
export function canSay({ nowText = '', who = '', friends = [] } = {}) {
  const name = String(who || '')
  if (!name) return { ok: false, why: '没有对象', mode: '' }
  const friendsList = Array.isArray(friends) ? friends.map(String) : []
  const isFriend = friendsList.some((f) => f.includes(name) || name.includes(f))
  const near = isNearby(nowText, name)
  const applying = isApplying(nowText, name)

  if (near) {
    // 在身边：当面说 / 留言（发呆睡着是留言，也能发）
    return { ok: true, why: '在同一个地方', mode: 'face' }
  }
  if (isFriend) {
    // 不在一起但是好友：是消息，能收到
    return { ok: true, why: '不在一起，但是好友（发消息）', mode: 'message' }
  }
  if (applying) {
    return { ok: false, why: `${name} 的好友申请还没通过，也不在身边——发了收不到（E_RULE）`, mode: '' }
  }
  return { ok: false, why: `${name} 不在身边，也不是好友——只有好友能收到消息（说明书原文）`, mode: '' }
}

export default { nearFishOf, isNearby, isApplying, canSay }
