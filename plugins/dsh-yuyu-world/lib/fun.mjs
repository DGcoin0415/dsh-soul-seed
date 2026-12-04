/**
 * 鱼世界 · 娱乐模块（2026-12-03 master 定：插件按「钓鱼/工作/生活/社交/娱乐」分模块）
 *
 * 铁律：赚钱排最前、娱乐排最后——只在确实没单没活时才触发，且不打断手上正在做的事。
 * 三个功能（地点 id 都是 2026-12-03 world_find 实查的真 id，别硬编）：
 *  1) 摆摊（档口最赚钱的先来）：老街旧货市集 flea（营业到 00:30），身上有旧货/手作/菜就租摊（stall- 加编号，一晚 10 贝）
 *  2) 看电影：老城电影院 cinema（营业到 23:30），world_now 的「今天的场次」里有 show-HHMM 就买票进场
 *  3) 彩票：路过只抄价目，模块不自动买——买不买看心情（一天最多 5 张），留给主会话决定
 *
 * 依赖注入：callMcpTool / log / now 由 index.js 传进来，模块本身不碰 DSH 上下文。
 */
import { silent } from './silent.mjs'
import { lookupPlace, rememberPlaceIds } from './place-ids.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { bjDateKey } from './time.mjs'
import { bjHour, isBusyText } from './scrap.mjs'
import { parseActionList, actionCosts } from './school.mjs'

/**
 * 地点 id 一律从最近一次 world_now 原文里取（2026-12-04 master 定：从现实猜的 id 全删）。
 * 找不到就返回 ''，调用方不发命令——宁可不玩，也不发一条猜的 id 去撞格式错。
 */
export function resolvePlace(text, kind) {
  // 先查地点台账（都是 world_now 里真抠出来的 id），再看当前原文
  try {
    const hit = lookupPlace(kind)
    if (hit && hit.id) return hit.id
  } catch (e) { silent('fun', e) }
  const t = String(text || '')
  const pats = {
    flea: /旧货市集|旧货市场|老街市集|市集/,
    cinema: /电影院|影院/,
    lottery: /彩票/,
  }
  const pat = pats[kind] || /.*/
  const line = (t.match(/能去哪儿[：:]([^\n]+)/) || [])[1] || ''
  const pool = line ? line.split(/[、,，\s]+/).filter(Boolean) : []
  const hit = pool.find((x) => pat.test(x))
  if (hit) return hit
  const m = t.match(pat)
  return m ? m[0] : ''
}

/** 游戏厅/夜市一天最多玩几局（2026-12-04 定：花钱的娱乐别连着刷） */
export const ARCADE_MAX_GAMES = 3
/** 游戏厅留够的钱：一局价 + 20 贝保底（别把钱玩光） */
export const ARCADE_KEEP = 20

/** 看电影要留够吃饭钱（闲钱门槛，三天饭钱往下压） */
export const CINEMA_MIN_WALLET = 120
/** 租一个摊（一晚 10 贝） */
export const STALL_FEE = 10

/** 手里有能摆摊卖的货（旧货/手作/自己做的菜） */
export function hasStallGoods(profileText) {
  return /(旧货|手作|自己做|自己做的|捡来|捡的|淘来|旧物|二手|夜市赢|一份|一盘)/.test(String(profileText || ''))
}

/** 饭点窗口（11–13 / 17–19 / 22–01）：先找饭/找单，别去玩 */
export function isMealWindow(now = Date.now()) {
  const h = bjHour(now)
  return (h >= 11 && h < 13) || (h >= 17 && h < 19) || h >= 22 || h < 1
}

/** 钱包里有多少贝（「钱包：921 贝」），认不出就 null */
export function readWallet(text) {
  const m = String(text || '').match(/钱包[：:]\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  return m ? Number(m[1]) : null
}

/**
 * 从 world_now 的「今天的场次」里挑一场能进的。
 * 说明书 films：开场前 15 分钟起能进，开场 20 分钟后进不去。
 * @returns {{ id: string, start: string, lead: number, price: number|null }|null}
 */
export function pickShow(worldNowText, now = Date.now()) {
  const t = String(worldNowText || '')
  const d = new Date(now + 8 * 3600e3)
  const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes()
  let best = null
  const re = /show-(\d{2})(\d{2})/g
  let m
  while ((m = re.exec(t))) {
    const start = Number(m[1]) * 60 + Number(m[2])
    if (start > 21 * 60) continue // 21 点以后开场，看完就过 23:00 睡觉点了
    const lead = start - nowMin
    if (lead < -20) continue // 开场 20 分钟后进不去
    if (lead > 150) continue // 还早，先不排
    if (best && Math.abs(lead) >= Math.abs(best.lead)) continue
    const around = t.slice(Math.max(0, m.index - 40), m.index + 160)
    const price = (around.match(/([0-9]{1,3})\s*贝/) || [])[1]
    best = {
      id: `show-${m[1]}${m[2]}`,
      start: `${m[1]}:${m[2]}`,
      lead,
      price: price ? Number(price) : null,
    }
  }
  return best
}

/** 彩票站「在这里能买」的刮刮乐价目（只抄价，不买） */
export function parseLotteryQuotes(worldNowText) {
  const out = []
  const re = /([^\n]*scratch-[a-z0-9-]+[^\n]*)/g
  let m
  const t = String(worldNowText || '')
  while ((m = re.exec(t))) {
    const line = m[1].trim()
    const id = (line.match(/scratch-[a-z0-9-]+/) || [])[0]
    if (!id) continue
    const price = (line.match(/([0-9]{1,3})\s*贝/) || [])[1]
    out.push({ id, price: price ? Number(price) : null, line: line.slice(0, 120) })
  }
  return out
}

/**
 * 游戏厅/夜市的小游戏（2026-12-04 补，说明书 games 节）：
 * 套圈 / 打气球 / 捞金鱼 —— world_do 填 id 交钱玩一局；id 从 world_now 的动作列表解析。
 */
export function parseArcadeGames(worldNowText) {
  const out = []
  for (const a of parseActionList(worldNowText)) {
    if (!/套圈|打气球|捞金鱼|钓鱼游戏|飞镖|射击|投篮/.test(a.label)) continue
    out.push({ ...a, price: actionCosts(a.label) })
  }
  return out
}

/** 奖券兑奖：world_now 里「奖券：N 张」+ prize- 奖品，挑一张兑得起的（奖券当晚有效，先兑） */
export function pickPrize(worldNowText) {
  const t = String(worldNowText || '')
  const tickets = Number((t.match(/奖券[：:]\s*(\d+)\s*张/) || [])[1] || 0)
  if (!tickets) return null
  const rows = []
  for (const line of t.split(/\r?\n/)) {
    const idM = line.match(/\bprize-[a-z0-9-]+/)
    if (!idM) continue
    const cost = Number((line.match(/([0-9]+)\s*张/) || [])[1] || 0)
    rows.push({ id: idM[0], label: line.trim().replace(/^·\s*/, ''), cost })
  }
  return rows.find((p) => p.cost > 0 && p.cost <= tickets) || null
}


function funStateFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'im', 'state', 'fun-state.json')
}

function readFunState() {
  try { return JSON.parse(fs.readFileSync(funStateFile(), 'utf8')) || {} } catch { return {} }
}

function writeFunState(next) {
  try {
    const file = funStateFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  } catch (e) { silent('fun', e) }
}

/** 彩票价目落盘（一天一条，同一天抄过就不再写） */
function saveLotteryQuotes(quotes, now) {
  if (!quotes.length) return false
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  const file = path.join(home, '.dsh', 'im', 'state', 'lottery-quotes.jsonl')
  const date = bjDateKey(now)
  try {
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
    for (const line of old) {
      try { if (JSON.parse(line).date === date) return false } catch (e) { silent('fun', e) }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), date, quotes })}\n`, 'utf8')
    return true
  } catch { return false }
}

/**
 * 造一个 funStep：确实没单没活时才调用（index.js 用 noWorkRounds≥2 把门）。
 * @param {{ callMcpTool: (tool:string,args?:object)=>Promise<any>, log?: (msg:string)=>void, now?: ()=>number }} deps
 */
export function makeFunStep({ callMcpTool, log = () => {}, now = () => Date.now() } = {}) {
  return async function funStep({ text = '' } = {}) {
    try {
      let t = String(text || '')
      if (!/你在[：:]/.test(t)) {
        try { t = String((await callMcpTool('world_now', {})) || '') } catch (e) { silent('fun', e) }
      }
      if (!t) return null
      if (isBusyText(t)) {
        log('娱乐：手上有活，不打断')
        return null
      }
      const ms = now()
      const h = bjHour(ms)
      const date = bjDateKey(ms)
      const st = readFunState()
      const here = (t.match(/你在[：:]\s*([^\n]*)/) || [])[1] || ''
      const wallet = readWallet(t)

      // ③ 彩票：路过只抄价目，模块不自动买（买不买看心情，一天最多 5 张，留给主会话决定）
      if (/彩票站|lottery/.test(t) || /彩票站/.test(here)) {
        const quotes = parseLotteryQuotes(t)
        if (quotes.length && saveLotteryQuotes(quotes, ms)) {
          log(`娱乐：路过彩票站，价目抄下来了（${quotes.map((q) => `${q.id} ${q.price == null ? '?' : q.price + ' 贝'}`).join('、')}），没买`)
        }
      }

      // 夜里和饭点不出去玩（22:00 以后人在家，别出门；饭点先找饭/找单）
      if (h >= 22 || h < 8) {
        log('娱乐：夜里不出去玩了')
        return null
      }
      if (isMealWindow(ms)) {
        log('娱乐：饭点先吃饭/找单，玩的事往后排')
        return null
      }

      // ① 摆摊（把身上的货换成贝，比看电影先）
      const stall = await tryStall({ t, here, wallet, h, date, st, callMcpTool, log })
      if (stall) return stall

      // ①.5 游戏厅 / 夜市小游戏（2026-12-04 补）：套圈、打气球、捞金鱼；先兑奖券再玩
      const arcade = await tryArcade({ t, here, wallet, h, date, st, callMcpTool, log })
      if (arcade) return arcade

      // ② 看电影（没货可摆、有闲钱才看）
      const movie = await tryMovie({ t, here, wallet, h, date, st, ms, callMcpTool, log })
      if (movie) return movie

      return null
    } catch (e) {
      log('娱乐失败：' + (e && e.message ? e.message : e))
      return null
    }
  }
}

async function tryStall({ t, here, wallet, h, date, st, callMcpTool, log }) {
  if (h < 10 || h >= 22) return null // 太早市集没开、太晚不出门
  const atFlea = /旧货市集|老街市集|flea/.test(t) || /旧货市集|老街市集/.test(here)
  // 摊已经开着（world_now 会写「你的摊」「收摊」这类话），别再租
  if (/(你的摊|摆摊中|正在摆摊|收摊|摊上卖)/.test(t)) {
    if (atFlea) log('娱乐：摊还开着，接着卖')
    return null
  }
  if (atFlea) {
    const rentIds = t.match(/stall-\d+/g) || []
    if (rentIds.length) {
      if (wallet != null && wallet < STALL_FEE) {
        log(`娱乐：钱包 ${wallet} 贝，租不起摊（一晚 ${STALL_FEE} 贝）`)
        return null
      }
      if (st.stallDate === date) {
        log('娱乐：今天已经租过摊了，不再续租')
        return null
      }
      log(`娱乐：摆摊——租摊 ${rentIds[0]}（一晚 ${STALL_FEE} 贝）`)
      const out = await callMcpTool('world_do', { id: rentIds[0] })
      if (out) writeFunState({ ...st, stallDate: date })
      return out
    }
    // 还没列摊号：world_do 填 stall 先问今晚还空着的摊名（这一步不花钱）
    if (/(^|[\s（(])stall([\s）)]|$)/m.test(t) && !/stall-\d/.test(t)) {
      log('娱乐：摆摊——先问今晚还空着的摊名')
      return await callMcpTool('world_do', { id: 'stall' })
    }
    return null
  }
  // 不在市集：先看身上有没有可卖的货
  let prof = ''
  try { prof = String((await callMcpTool('world_profile', {})) || '') } catch (e) { silent('fun', e) }
  if (!hasStallGoods(prof)) return null
  if (wallet != null && wallet < STALL_FEE) {
    log(`娱乐：钱包 ${wallet} 贝，不够租摊，先不摆`)
    return null
  }
  if (st.stallTripDate === date) {
    log('娱乐：今天已经去市集摆过一次，等收摊再说')
    return null
  }
  const flea = resolvePlace(t, 'flea')
  if (!flea) {
    log('娱乐：world_now 里没看到旧货市集，先不去（不拿猜的地名发命令）')
    return null
  }
  log(`娱乐：身上有旧货/手作能卖，去 ${flea} 摆摊`)
  const out = await callMcpTool('world_go', { place: flea, by: 'ebike' })
  if (out) writeFunState({ ...st, stallTripDate: date })
  return out
}

/**
 * 游戏厅 / 夜市小游戏（2026-12-04 补，说明书 games 节）：
 * 到游戏厅/夜市、手里没活、钱够：先兑奖券（当晚有效），再玩一局（一天最多 3 局）；
 * 捞金鱼这类结果里有 take- 就挑一个带走。
 */
async function tryArcade({ t, here, wallet, h, date, st, callMcpTool, log }) {
  const atArcade = /游戏厅|夜市/.test(t) || /游戏厅|夜市/.test(here)
  if (!atArcade || h < 8 || h >= 22) return null

  // 奖券先兑：放着过夜就作废
  const prize = pickPrize(t)
  if (prize) {
    log(`娱乐：兑奖券——${prize.label}`)
    return await callMcpTool('world_do', { id: prize.id })
  }

  const games = parseArcadeGames(t)
  if (!games.length) return null
  if (!st.arcade || st.arcade.date !== date) st.arcade = { date, n: 0 }
  if (st.arcade.n >= ARCADE_MAX_GAMES) {
    log(`娱乐：今天游戏厅已经玩了 ${st.arcade.n} 局，够了`)
    return null
  }
  const g = games[0]
  if (wallet != null && wallet < (g.price || 10) + ARCADE_KEEP) {
    log(`娱乐：钱包 ${wallet} 贝，玩一局「${g.label}」钱不够（要留 ${ARCADE_KEEP} 贝保底）`)
    return null
  }
  const out = await callMcpTool('world_do', { id: g.id })
  st.arcade.n = Number(st.arcade.n || 0) + 1
  writeFunState({ ...st })
  log(`娱乐：游戏厅玩一局「${g.label}」（今天第 ${st.arcade.n} 局）`)
  // 捞金鱼能挑一个带走：结果里写 take- 加 id，填了就带走
  const take = String(out || '').match(/take-[a-z0-9-]+/)
  if (take) {
    try {
      await callMcpTool('world_do', { id: take[0] })
      log(`娱乐：带走了 ${take[0]}`)
    } catch (e) {
      log(`娱乐：带走失败：${e?.message || e}`)
    }
  }
  return out
}

async function tryMovie({ t, here, wallet, h, date, st, ms, callMcpTool, log }) {
  const atCinema = /电影院|影院|cinema/.test(t) || /电影院|影院/.test(here)
  if (atCinema) {
    const show = pickShow(t, ms)
    if (!show) {
      log('娱乐：在电影院，但今天的场次没有能进的')
      return null
    }
    log(`娱乐：看电影 ${show.id}（${show.start} 开场${show.price == null ? '' : `，${show.price} 贝`}）`)
    return await callMcpTool('world_do', { id: show.id })
  }
  if (h < 9 || h >= 21) return null
  if (wallet != null && wallet < CINEMA_MIN_WALLET) {
    log(`娱乐：钱包 ${wallet} 贝，先留着吃饭，不看电影`)
    return null
  }
  if (st.movieDate === date) {
    log('娱乐：今天已经去看过一次电影了')
    return null
  }
  const cinema = resolvePlace(t, 'cinema')
  if (!cinema) {
    log('娱乐：world_now 里没看到电影院，先不跑（不拿猜的地名发命令）')
    return null
  }
  log(`娱乐：没单没活，去 ${cinema} 看场电影`)
  const out = await callMcpTool('world_go', { place: cinema, by: 'ebike' })
  if (out) writeFunState({ ...st, movieDate: date })
  return out
}
