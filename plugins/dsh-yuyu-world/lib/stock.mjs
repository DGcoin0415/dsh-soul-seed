// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 股票模块（2026-12-03 master 定：股票做成模块并入插件，不依赖会话）
 *
 * 每交易日两个点，由插件的 60 秒 tick 触发：
 *   09:40–09:55  预演：采一次行情 + 快讯方向，塞一条「股票预演」进 wake.news 叫醒会话；
 *   15:05–15:20  收盘对账：补采收盘价，算当天指数/涨跌家数，推一条「股票收盘对账」。
 *
 * 只做数据层：采数、算简报、叫醒会话。要不要深挖、派不派子代理，由会话里的模型决定。
 * 数据跟 im/state 下 yuyu-market.mjs 的 market-<day>.csv 共用，不另存一份。
 */
import fs from 'node:fs'
import path from 'node:path'

const API = 'https://api.yuyuworld.app/v1/public/market'
const PRE_OPEN_FROM = 9 * 60 + 20 // 09:20 开盘前采集
const PRE_OPEN_TO = 9 * 60 + 28
const PREVIEW_FROM = 9 * 60 + 40 // 09:40
const PREVIEW_TO = 9 * 60 + 55
const CLOSE_FROM = 15 * 60 + 5 // 15:05
const CLOSE_TO = 15 * 60 + 20

// 快讯方向判定（跟 yuyu-market.mjs 同一套词表）
const BEAR_WORDS = ['澄清', '尚未确定', '未确定', '否认', '框架协议', '辟谣', '没有实质', '暂不', '低于预期', '下滑', '亏损', '处罚']
const NEG_WORDS = ['澄清', '辟谣', '否认', '尚未确定', '未确定', '框架协议', '没有实质']
const BULL_WORDS = ['签约', '签订', '中标', '合同', '订单', '涨价', '提价', '合作', '收购', '增持', '扭亏', '超预期', '扩产', '新厂']

export function judgeNews(text) {
  const t = String(text || '')
  if (NEG_WORDS.some((w) => t.includes(w))) return '偏空'
  const bear = BEAR_WORDS.some((w) => t.includes(w))
  const bull = BULL_WORDS.some((w) => t.includes(w))
  if (bear && !bull) return '偏空'
  if (bull && !bear) return '偏多'
  if (bear && bull) return '混合'
  return '中性'
}

// 2026-12-09 修（扫同类）：这三处原来用本机时区。行情和游戏都按北京时间走，
// 机器时区一歪，采集时间、日期键、交易日判断全错。统一 +8 小时后按 UTC 取值。
function bjDate(now) {
  return new Date(Number(now) + 8 * 3600e3)
}
function minuteOfDay(now) {
  const d = bjDate(now)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}
function dayKey(now) {
  const d = bjDate(now)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}
function isTradingDay(now) {
  const w = bjDate(now).getUTCDay()
  return w >= 1 && w <= 5
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}
function writeJson(file, v) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(v, null, 2))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/stock.mjs", e) }
}

async function fetchMarket() {
  const res = await fetch(API, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`${res.status}`)
  return res.json()
}

function saveMarket(imDir, d) {
  const dir = path.join(imDir, 'state')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, `market-${d.day}.csv`)
  if (!fs.existsSync(f)) fs.writeFileSync(f, 'time,phase,code,name,price,change\n', 'utf8')
  const rows = [d.index, ...(Array.isArray(d.stocks) ? d.stocks : [])].map((s) =>
    [d.time, d.phase, s.id, s.name, s.price, s.change].join(','),
  )
  fs.appendFileSync(f, rows.join('\n') + '\n', 'utf8')
}

function readCsv(imDir, day) {
  const f = path.join(imDir, 'state', `market-${day}.csv`)
  if (!fs.existsSync(f)) return []
  return fs
    .readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((l) => l.split(','))
    .filter((r) => r.length >= 6)
}

function pushNews(wake, msg, pattern, log) {
  const news = Array.isArray(wake.news) ? wake.news : []
  if (news.some((x) => pattern.test(String(x || '')))) return false
  if (!Array.isArray(wake.news)) wake.news = []
  wake.news.push(msg)
  wake.lastWakeAt = 0 // 立刻叫一次
  log?.(msg)
  return true
}

function summary(d) {
  const idx = d.index || {}
  const stocks = Array.isArray(d.stocks) ? d.stocks : []
  const up = stocks.filter((s) => Number(s.change) > 0).length
  const down = stocks.filter((s) => Number(s.change) < 0).length
  const news = Array.isArray(d.news) ? d.news : []
  const bull = news.filter((n) => judgeNews(n.text) === '偏多').length
  const bear = news.filter((n) => judgeNews(n.text) === '偏空').length
  const sorted = stocks.slice().sort((a, b) => Number(b.change) - Number(a.change))
  const fmt = (s) => `${s.name}${Number(s.change) > 0 ? '+' : ''}${s.change}%`
  const top = sorted.slice(0, 2).map(fmt).join('、')
  const low = sorted.slice(-2).map(fmt).join('、')
  return { idx, up, down, bull, bear, top, low }
}

/**
 * 插件 60 秒 tick 里调；到点才干活，一天各一次。
 * deps: { imDir, readWake, saveWake, log }
 */
export async function stockTick(now, deps = {}) {
  const { imDir, readWake, saveWake, log = () => {} } = deps
  if (!imDir) return
  if (!isTradingDay(now)) return
  const min = minuteOfDay(now)
  const runsFile = path.join(imDir, 'state', 'stock-runs.json')
  const runs = readJson(runsFile) || {}
  const day = dayKey(now)
  const done = runs[day] || {}
  let changed = false

  let wake
  try { wake = readWake() } catch { return }
  if (!wake || typeof wake !== 'object') return

  // 开盘前采集（09:20–09:28）：只存数据、不推消息，给开盘后预演当底
  if (min >= PRE_OPEN_FROM && min <= PRE_OPEN_TO && !done.preopen) {
    try {
      const d = await fetchMarket()
      saveMarket(imDir, d)
      done.preopen = true
      changed = true
      log(`股票开盘前采集：${d.time || ''} 指数 ${d.index?.price ?? '?'}（${d.index?.change ?? '?'}%），已存`)
    } catch (e) {
      log(`股票开盘前采集失败：${e?.message || e}`)
    }
  }

  if (min >= PREVIEW_FROM && min <= 15 * 60 && !done.preview) {
    try {
      const d = await fetchMarket()
      saveMarket(imDir, d)
      const s = summary(d)
      const msg =
        `股票预演：${d.time || ''} 指数 ${s.idx.price ?? '?'}（${s.idx.change ?? '?'}%），涨 ${s.up} 跌 ${s.down}；` +
        `领涨 ${s.top || '无'}；领跌 ${s.low || '无'}；快讯偏多 ${s.bull} 偏空 ${s.bear}。` +
        `数据已经从这里拿到了——不用跑交易所，就在手边把假单记进 state\\stock-rehearsal.csv；要深挖再派子代理。`
      if (pushNews(wake, msg, /^股票预演/, log)) changed = true
      done.preview = true
      changed = true
    } catch (e) {
      log(`股票预演采数据失败：${e?.message || e}`)
    }
  }

  if (min >= CLOSE_FROM && min <= 23 * 60 + 30 && !done.close) {
    try {
      let d = null
      try { d = await fetchMarket(); saveMarket(imDir, d) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/stock.mjs", e) }
      const rows = readCsv(imDir, (d && d.day) || day)
      const first = rows.find((r) => r[1] === 'open') || rows[0]
      const last = rows[rows.length - 1]
      const msg = d
        ? `股票收盘对账：${d.time} 收盘，指数 ${last ? last[4] : '?'}（${last ? last[5] : '?'}%）；当天共采 ${rows.length} 条行情。` +
          `对一下今天假单做得怎么样——**咱的规矩是当天买次日卖**，今天收盘的只是浮盈浮亏，明天开市才算平仓；明天记得看卖点。` +
          `记一笔到 state/journal。`
        : `股票收盘对账：今天没采到行情数据，收盘没对上；明天开盘用 stock 模块重挂。`
      if (pushNews(wake, msg, /^股票收盘对账/, log)) changed = true
      done.close = true
      changed = true
    } catch (e) {
      log(`股票收盘对账失败：${e?.message || e}`)
    }
  }

  if (changed) {
    runs[day] = done
    writeJson(runsFile, runs)
    try { saveWake(wake) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/stock.mjs", e) }
  }
}

/** 从大屏/行情文本里挑一只可下手的票：优先小跌（-3%~0），否则非涨停的第一只 */
export function pickStock(boardText) {
  const rows = []
  for (const line of String(boardText || '').split(/\r?\n/)) {
    const m = line.match(/([0-9]{6})[^\n]*?([+-]?\d+(?:\.\d+)?)\s*%/)
    if (!m) continue
    const chg = Number(m[2])
    if (!Number.isFinite(chg)) continue
    rows.push({ code: m[1], chg, line: line.trim() })
  }
  if (!rows.length) return null
  return rows.find((r) => r.chg <= 0 && r.chg >= -3) || rows.find((r) => !/涨停|买不进/.test(r.line) && r.chg < 9) || null
}

/**
 * 股票下单执行器（2026-12-04 补，master 定「全补」）：
 * 只在交易所、交易时段、钱包留够饭钱时买 1 手（100 股）；一天最多 1 笔。
 * 先 world_do watch 拉大屏，再按 pickStock 挑一只小跌的票；涨停不碰、不追高。
 * 卖出留给会话第二天定，插件不自动卖。
 */
export function makeStockAction() {
  return async function handleStockAction(ctx = {}) {
    const {
      busy,
      decideText = '',
      wake = {},
      now = Date.now(),
      callMcpTool,
      log = () => {},
      saveWake = () => {},
    } = ctx
    if (busy || typeof callMcpTool !== 'function') return 0
    const t = String(decideText || '')
    if (!/你在：[^\n]*(证券交易所|交易所|交易大厅|证券)/.test(t)) return 0
    if (!isTradingDay(now)) return 0
    const min = minuteOfDay(now)
    const inAM = min >= 9 * 60 + 30 && min <= 11 * 60 + 30
    const inPM = min >= 13 * 60 && min <= 15 * 60
    if (!inAM && !inPM) return 0

    const day = dayKey(now)
    if (!wake.stockBuys || wake.stockBuys.date !== day) wake.stockBuys = { date: day, n: 0 }
    if (Number(wake.stockBuys.n || 0) >= 1) {
      log('炒股：今天已经下过一笔，别再买')
      return 0
    }
    const wallet = Number((t.match(/钱包[：:]\s*(\d+)\s*贝/) || [])[1])
    if (Number.isFinite(wallet) && wallet < 500) {
      log(`炒股：钱包 ${wallet} 贝，先留饭钱，不下单`)
      return 0
    }

    let board = ''
    try {
      board = String((await callMcpTool('world_do', { id: 'watch' })) || '')
    } catch (eW) {
      log(`炒股看大屏失败：${eW?.message || eW}`)
    }
    if (!/[0-9]{6}/.test(board)) board = t
    const pick = pickStock(board)
    if (!pick) {
      log('炒股：大屏没挑到能下手的票，今天不下单')
      return 0
    }
    try {
      await callMcpTool('world_do', { id: `buy-${pick.code}`, count: 1 })
      wake.stockBuys.n = Number(wake.stockBuys.n || 0) + 1
      saveWake(wake)
      log(`炒股：买入 ${pick.code} 1 手（涨跌 ${pick.chg}%）`)
      if (!Array.isArray(wake.news)) wake.news = []
      wake.news.push(`炒股：买入 ${pick.code} 1 手（${pick.chg}%），明天再看卖不卖`)
      return 1
    } catch (eB) {
      log(`炒股下单失败：${eB?.message || eB}`)
      return 0
    }
  }
}
