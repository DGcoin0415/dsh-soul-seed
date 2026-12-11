/**
 * 鱼世界 · 好友申请自动通过（2026-12-09 master 定）
 *
 * 为什么单独做：world_now 里明明写着「好友申请：鱼鱼#8088（12-10 17:29 失效）」，
 * 可处理它的代码只挂在「有人搭话」那个分支里（act.mjs 的 social），
 * 今天鱼鱼 17:29 发的申请一次都没被处理——申请书 24 小时就过期，过期就白等了。
 *
 * 这里做成主动通道：只要状态里有「好友申请」，插件自己 through 掉，不用等搭话、也不用叫模型。
 * 只认「正常的申请」直接过；带明显不对劲措辞的不自作主张，留给会话判断。
 */

/** 从 world_now 里抠出所有好友申请：[{ fish, expire }] */
export function parseFriendRequests(nowText) {
  const t = String(nowText || '')
  const out = []
  const re = /好友申请[：:]\s*([^\n（(]{1,24})/g
  let m
  while ((m = re.exec(t)) !== null) {
    const raw = m[1].trim()
    const fish = (raw.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})/) || [])[1] || raw
    if (!fish) continue
    // 同一行后面可能带失效时间「（12-10 17:29 失效）」
    const lineEnd = t.indexOf('\n', m.index)
    const line = t.slice(m.index, lineEnd < 0 ? t.length : lineEnd)
    const expire = (line.match(/(\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})\s*失效/) || [])[1] || ''
    if (!out.some((x) => x.fish === fish)) out.push({ fish, expire })
  }
  return out
}

/**
 * 挑一个该通过的。
 * @param {Array} requests  parseFriendRequests 的结果
 * @param {object} seen     已处理过的（{ fish: 时间戳 }），避免反复通过
 * @param {number} now
 * @param {number} cooldown 同一个人多久内不再重复通过（默认 6 小时）
 */
export function pickToAccept(requests, seen = {}, now = Date.now(), cooldown = 6 * 3600_000) {
  for (const r of Array.isArray(requests) ? requests : []) {
    const last = Number((seen && seen[r.fish]) || 0)
    if (last && now - last < cooldown) continue
    return r
  }
  return null
}

/** 这个申请是不是「正常」的（措辞没问题的才自动过）。 */
export function looksNormal(nowText) {
  const t = String(nowText || '')
  // 状态里带了「诈骗/借款/加群/推广」这类词的，不自动过
  return !/诈骗|借钱|转账|加群|推广|刷单|代练/.test(t)
}

export default { parseFriendRequests, pickToAccept, looksNormal }
