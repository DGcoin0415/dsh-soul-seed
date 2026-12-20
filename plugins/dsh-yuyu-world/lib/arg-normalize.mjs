/**
 * 鱼世界 · 传参兜底（2026-12-09 加）
 *
 * 今天 9 次 E_FORMAT，全是字段名/取值范围/枚举值写错，游戏那边一条条回错误，
 * 而世界把格式错误也算进「30 次暂停」额度里——按错一次攒一次，很亏。
 *
 * 这里做「发之前先掰正」：能确定的按规则改，改不了的把参数删掉（宁可少传，别报错）。
 * 只做机械纠正，不猜业务含义。
 */

/** world_history：limit 只许 1–30 */
const HISTORY_LIMIT_MAX = 30
/** world_do 的 count 只许 1–10 */
const DO_COUNT_MAX = 10

/** 各工具认的字段（从游戏回执里抄的「能用的字段」）。 */
const ALLOWED = {
  world_now: ['page', 'full'],
  world_history: ['before', 'limit', 'date'],
  world_find: ['query', 'region'],
  world_profile: [],
  world_go: ['place', 'by'],
  // 2026-12-16（改动单 1-2 / 1-10）：world_do 补 fish（钓鱼用的字段，说明书里有）；
  // count 保留（夹 1–10，见下面 ③）。
  world_do: ['id', 'count', 'take', 'fish'],
  // 2026-12-16（改动单 1-10，报告 13-1①）：说明书明文的 give/treat/invite/answer 原来被白名单静默删掉，
  // 「照着说明书写也会错」——补回来，别再替模型丢参数。
  world_say: ['text', 'to', 'fish', 'give', 'treat', 'invite', 'answer'],
  world_friends: ['action', 'fish'],
  world_feed: ['action', 'text', 'page', 'post'],
  world_update: ['outfit', 'name', 'appearance', 'status'],
  world_guide: ['topic'],
}

/** 同义字段名 → 正名。 */
const ALIAS = {
  q: 'query',
  search: 'query',
  keyword: 'query',
  keywords: 'query',
  topic: 'query',
  city: 'region',
  area: 'region',
  zone: 'region',
  count: 'count',
  n: 'count',
  num: 'count',
  lim: 'limit',
  page_size: 'limit',
  size: 'limit',
  p: 'page',
  fish_id: 'fish',
  who: 'fish',
  target: 'fish',
  msg: 'text',
  message: 'text',
  content: 'text',
}

/** world_friends 的 action 只认这几个；别的一律当聊天处理，改走 world_say。 */
const FRIEND_ACTIONS = ['list', 'request', 'accept', 'decline', 'remove', 'block', 'unblock']

/**
 * 发之前掰正参数。
 * @param {string} tool  MCP 工具名
 * @param {object} args  原始参数
 * @returns {{args:object, fixed:string[], dropped:string[], redirect?:{tool:string,args:object}}}
 */
export function normalizeArgs(tool, args) {
  const t = String(tool || '')
  const src = args && typeof args === 'object' ? { ...args } : {}
  const fixed = []
  const dropped = []

  // ① 字段名同义替换
  for (const [k, v] of Object.entries(src)) {
    const to = ALIAS[k]
    if (!to || to === k) continue
    // 同义字段只在正名没出现时才搬
    if (!(to in src)) {
      src[to] = v
      fixed.push(`${k}→${to}`)
    }
    delete src[k]
    if (to in src && to !== k) dropped.push(k)
  }

  // ② world_history 的 limit 夹到 1–30（今天两次传 40/60 被拒）
  if (t === 'world_history' && 'limit' in src) {
    const n = Number(src.limit)
    if (Number.isFinite(n)) {
      const c = Math.max(1, Math.min(HISTORY_LIMIT_MAX, Math.round(n)))
      if (c !== n) { fixed.push(`limit ${n}→${c}`); src.limit = c }
    } else {
      delete src.limit
      dropped.push('limit')
    }
  }

  // ①.5 —— 2026-12-16（改动单 1-2 / 1-10）：这两条自动改写都撤了。
  //  ① `use-xxx → eat-xxx`：那是替模型改语义（用≠吃），参数层不许干这事；世界不认就让它回错误，报上去补说明。
  //  ② `buy-xxx → xxx`：跟说明书和货架口径相反——world_do 的 id 本来就写 `buy-<东西 id>`，
  //     mcp-call 的能买闸、大件闸、衣柜记账也都按带前缀的形式判；这里一剥，后面三道闸全部失配。
  //     统一口径：**不剥前缀，原样发**（要改就改一处，见 mcp-call 的三处闸）。

  // ②-b 地点 id 别名（2026-12-11 修：今早回家一路发 casa，世界没有这个 id，
  // 回 E_UNKNOWN 白刷 10 多次）。只认世界里真有的 home；家/家里/casa 一律掰成 home。
  if (t === 'world_go' && typeof src.place === 'string') {
    const raw = src.place.trim()
    const PLACE_ALIAS = { 家: 'home', 家里: 'home' }
    const to = PLACE_ALIAS[raw] || PLACE_ALIAS[raw.toLowerCase()]
    if (to && to !== raw) { fixed.push(`place ${raw}→${to}`); src.place = to }
  }

  // ③ world_do 的 count 夹到 1–10（今天传 22 被拒）
  if (t === 'world_do' && 'count' in src) {
    const n = Number(src.count)
    if (Number.isFinite(n)) {
      const c = Math.max(1, Math.min(DO_COUNT_MAX, Math.round(n)))
      if (c !== n) { fixed.push(`count ${n}→${c}`); src.count = c }
    } else {
      delete src.count
      dropped.push('count')
    }
  }

  // ④ world_update 的 outfit 必须是字符串（今天两次传数组被拒）
  if (t === 'world_update' && Array.isArray(src.outfit)) {
    const list = src.outfit.map(String).filter(Boolean)
    src.outfit = list[list.length - 1] || ''
    fixed.push(`outfit 数组→字符串（取最后一项 ${src.outfit}）`)
    if (!src.outfit) { delete src.outfit; dropped.push('outfit') }
  }

  // ⑤ world_guide 只认 topic，别的一律搬过去
  if (t === 'world_guide' && !('topic' in src)) {
    const alt = src.q ?? src.query ?? src.text
    if (alt != null) { src.topic = String(alt); fixed.push('→topic') }
    delete src.q; delete src.query; delete src.text
  }

  // ⑥ world_friends 的 action：不认识的（今天传了 chat）改走 world_say
  let redirect = null
  if (t === 'world_friends' && src.action && !FRIEND_ACTIONS.includes(String(src.action))) {
    const who = String(src.fish || '')
    if (String(src.action) === 'chat' || String(src.action) === 'say' || String(src.action) === 'talk') {
      redirect = { tool: 'world_say', args: { text: String(src.text || ''), to: who } }
      fixed.push('friends action=chat → world_say')
    } else {
      delete src.action
      dropped.push('action')
    }
  }

  // ⑦ 白名单：不在名单里的字段删掉（宁可少传，不要被拒）
  const allow = ALLOWED[t]
  if (Array.isArray(allow)) {
    for (const k of Object.keys(src)) {
      if (!allow.includes(k)) { delete src[k]; dropped.push(k) }
    }
  }

  return { args: src, fixed, dropped, redirect }
}

// 2026-12-12 master 定（治「上楼下楼发成 go，人站原地像卡住」）：
// world_go 只该填外面的地点；屋里/上下楼这些其实是 world_do 的动作 id。
// 传进来是这些词就直接改走 world_do，别让世界回「没这个地点」再卡一轮。
const INDOOR_ACTIONS = {
  downstairs: 'downstairs',
  upstairs: 'upstairs',
  下楼: 'downstairs',
  上楼: 'upstairs',
  卧室: 'bedroom',
  客厅: 'living-room',
  厨房: 'kitchen',
  书房: 'study',
  卫生间: 'bathroom',
  阳台: 'balcony',
  洗澡: 'bath',
  洗脸: 'wash-up',
  刷牙: 'wash-up',
  睡觉: 'sleep',
}

/** place 是屋里动作时返回 {id}；不是返回 null。 */
export function indoorActionOf(place) {
  const p = String(place || '').trim()
  if (!p) return null
  const hit = INDOOR_ACTIONS[p]
  return hit ? { id: hit } : null
}

export default { normalizeArgs, ALLOWED, ALIAS, indoorActionOf }
