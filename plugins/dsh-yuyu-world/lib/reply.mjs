/**
 * 鱼世界 · 回话（2026-12-09 master 定：别当机器人）
 *
 * master 截图：15:58、16:30、17:03 三次回的都是同一句模板「在 X 呢，咋啦？」，
 * 看着就像机器人。两个根因：
 *  ① 抓人名时把「和」带上了：「和鱼鱼#8088说话」→ who = 「和鱼鱼#8088」，
 *     发给游戏的对象名是错的（这次能回上算运气，游戏那边大概做了容错）；
 *  ② 回复永远是「在{在做}呢，咋啦？」，完全不看对方说了什么。
 *
 * 这里做两件事：
 *   - 从「和 X 说话」「X 说：…」这类行里干净地取名字；
 *   - 按对方原话挑一句贴题的回应（纯规则，只用真实状态，不编事）。
 * 拿不准就回一句短的（「嗯嗯」「在呢」），别再套模板。
 */

const NAME_RE = /([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})/

/** 从一行里取对方名字。去掉「和」「跟」「对」这些前缀。 */
export function whoFrom(line) {
  const raw = String(line || '').match(NAME_RE)
  if (!raw) return ''
  // 去掉前面粘上的「和/跟/与/对/给」
  return raw[1].replace(/^[和跟与对给]/, '')
}

/**
 * 从 world_now / world_friends 文本里找对方最近说的那句原话。
 * 认两种写法：
 *   和鱼鱼#8088说话 · 在海鲜排档   ← 只有「聊过」，看不到内容
 *   鱼鱼#8088（当面，今天 17:29，海鲜排档）： > 打零工呀，那水箱里的螃蟹归你管不？
 */
export function lastWordsOf(text, who = '') {
  const t = String(text || '')
  const name = String(who || '')
  const lines = t.split(/\r?\n/)
  // 先找名字出现的那一行（或者名字在后文里），取其后的引文
  let start = 0
  if (name) {
    const idx = lines.findIndex((ln) => ln.includes(name))
    // 文本里压根没提这个人：不猜，返回空
    if (idx < 0) return ''
    start = idx
  }
  // 先从名字那一行往后扫「引文」（> 开头 / 说：开头）——名字行自己带括号时间，不能当引文
  for (let i = start; i < lines.length; i += 1) {
    const q = lines[i].match(/[>＞]\s*([^\n]{2,80})/) || lines[i].match(/(?:说|问|喊|叫|道)[：:]\s*([^\n]{2,80})/)
    if (q) return q[1].trim()
  }
  // 没有引文：看有没有「名字#1234：正文」这种直接写法
  for (let i = start; i < lines.length; i += 1) {
    const direct = lines[i].match(/#\d{4}\s*[：:]\s*([^\n]{2,80})/)
    if (direct && !/^\(?(当面|今天|昨天|\d)/.test(direct[1])) return direct[1].trim()
  }
  return ''
}

/** 看原话属于哪一类（用于挑回应）。 */
export function wordsKind(said) {
  const s = String(said || '')
  if (!s) return ''
  // 先判「在忙啥」：这类话里常带「不」，别被下面的吃的判据抢走
  if (/忙|干啥|做什么|在干嘛|在做什么|上班|打零工|活/.test(s) && /[？?吗不]/.test(s)) return 'ask-doing'
  if (/吃|饭|饿|香|好吃|海鲜|包子|面/.test(s) && /[？?吗]|不/.test(s)) return 'ask-eat'
  if (/加.{0,4}好友|好友|加上/.test(s)) return 'friend'
  if (/再见|走了|回见|先忙|下次|不吵/.test(s)) return 'bye'
  if (/早|你好|嗨|哈喽|hello/i.test(s)) return 'hello'
  if (/[？?]/.test(s)) return 'ask'
  return 'chat'
}

/**
 * 挑一句该说的话。
 * @param {object} p
 * @param {string} p.said    对方原话（可能为空）
 * @param {string} p.doing   现在在做的事（world_now 里的「在做」，可能为空）
 * @param {number} p.round   今天跟这个人第几轮（用来避免每次一样的开头）
 * @returns {string}
 */
export function pickReply({ said = '', doing = '', round = 1, atHome = false, recent = [] } = {}) {
  const kind = wordsKind(said)
  const shortDo = String(doing || '').replace(/（[^）]*）/g, '').replace(/^在/, '').slice(0, 10)
  const place = atHome ? '在家' : ''
  // 三种开场轮着来，别每次都一个样
  const openers = ['嗯', '哎', '在的']
  const open = openers[Math.max(0, Number(round) - 1) % openers.length]

  if (kind === 'friend') return '好友申请我看到了，通过啦'
  if (kind === 'bye') return '行，回头聊'
  if (kind === 'ask-eat') {
    return shortDo.includes('吃') ? '正吃着呢，香' : `${open}，还没顾上吃`
  }
  if (kind === 'ask-doing') {
    if (shortDo) return `${open}，在${shortDo}呢`
    return place ? `${open}，在家歇着` : `${open}，在这儿待着呢`
  }
  if (kind === 'hello') return `${open}，你好呀`
  if (kind === 'ask') {
    // 只有问号、不知道问啥：别装懂，也别套模板
    return shortDo ? `${open}，在${shortDo}呢，你说` : `${open}，你说`
  }
  if (kind === 'chat') {
    // 对方在闲聊：接一句，短
    return openers[Math.max(0, Number(round) - 1) % openers.length] + '嗯'
  }
  // 不知道对方说了什么（只看到「聊过」）：只应个声，不编内容
  // 2026-12-09 修：同一句连说三次（对方直接吐槽了）——挑完再看一眼最近说过啥，
  // 撞了就换一个，全撞就用最省事的那句。
  const candidates = []
  if (shortDo) {
    candidates.push(`${open}，在${shortDo}呢`, `在${shortDo}呢`, `嗯，忙着${shortDo}`, `哎，正${shortDo}着`)
  } else {
    candidates.push(open, '嗯嗯', '在的在的', '哎')
  }
  const recentList = Array.isArray(recent) ? recent.filter(Boolean).slice(-5) : []
  const fresh = candidates.find((x) => !recentList.includes(x))
  return fresh || candidates[candidates.length - 1]
}

/** 撞了最近说过的话就换个说法（给所有分支兜底）。 */
export function avoidRepeat(text, recent = []) {
  const t = String(text || '')
  const list = Array.isArray(recent) ? recent.filter(Boolean).slice(-5) : []
  if (!t || !list.includes(t)) return t
  const alts = [`${t}（怎么啦）`, `${t}，你说`, `唔${t}`, `${t}～`]
  return alts.find((x) => !list.includes(x)) || t
}

export default { whoFrom, lastWordsOf, wordsKind, pickReply, avoidRepeat }
