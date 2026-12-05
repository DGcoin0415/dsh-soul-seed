/**
 * dsh-yuyu-world — Host half.
 *
 * 1) 把「鱼的世界」（yuyuworld.app）的 MCP 接口包成 yuyu 原生工具（纯 node fetch）。
 * 2) 自带插件内定时例行（yuyu_auto）：不依赖 DSH 的 schedule 定时任务，
 *    每 60 秒检查一次，按北京时间判断到点 / 开机补跑，结果写日志。
 * 3) 最近 24 小时跑过的例行给模型一个 systemPrompt 摘要。
 *
 * 加载顺序用 ctx.inject，不用 ctx.get：插件行可能在 tools / systemPrompt 服务之前被应用。
 */
import { silent } from './lib/silent.mjs'
import { rememberPlaceIds } from './lib/place-ids.mjs'
import { makePlaceActions } from './lib/place-actions.mjs'
import { auditCall } from './lib/audit.mjs'
import fs from 'node:fs'
import { execFile } from 'node:child_process'

// 例行步骤支持本地脚本（2026-12-04 master 定）：routine.steps 里写 { script: "node xxx.mjs --loop" }。
// 股票预演这种是本地脚本、不是游戏命令，原来只能挂在 DSH 定时外面。
function runScriptStep(script, cwd) {
  const parts = String(script).trim().split(/\s+/)
  const bin = parts[0] === 'node' ? process.execPath : parts[0]
  return new Promise((resolve, reject) => {
    execFile(bin, parts.slice(1), { cwd, timeout: 10 * 60_000, windowsHide: true }, (err, stdout, stderr) => {
      const text = `${stdout || ''}${stderr || ''}`.trim()
      if (err) return reject(new Error(text || String(err.message || err)))
      resolve(text || '(无输出)')
    })
  })
}
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'
import { planToday, readTodayPlan, mergePlanWakeAt, plannerPaths, plannerHealth, clockMinutes, loadPlannerConfig, minToClock, plannerStatusLine } from './planner.js'
import { fetchDay, parseDay, buildTable, renderMarkdown, saveJournal, itineraryTick, buildDailyReview } from './lib/days.mjs'
import { causeFor, causeAction, causeEdgeFrom } from './lib/causes.mjs'
import { filterFresh, capNews, backlogHint } from './lib/wake-policy.mjs'
import { FISHING_KEYWORDS, isFishingText, hasFreshFish, makeAutoSell } from './lib/fishing.mjs'
import { reportDayFishing, countFishInProfile } from './lib/fish-report.mjs'
import { reportDailySummary } from './lib/daily-summary.mjs'
import { stockTick } from './lib/stock.mjs'
import { guardCall } from './lib/guard.mjs'
import { dressForOutside } from './lib/act.mjs'
import { syncWardrobeFromProfile, addWardrobeItem, pickOutfit } from './lib/wardrobe.mjs'
import { parseShopItems, mergeShopItems } from './lib/shop.mjs'
import { syncGearFromNow } from './lib/gear.mjs'
import { parseForecast, saveForecast } from './lib/weather.mjs'
import { bjParts, bjDateKey, bjClock, bjStamp, bjShortStamp, bjTodayStart, parseAt, atSlot, everySlotLatest, truncate, atomicWriteJson, readJson } from './lib/time.mjs'
import { makeInventory } from './lib/inventory.mjs'
// 动作执行链（2026-12-05 master 定）：出门先穿衣→想起车在哪→先取车→再骑车办事
import { outsideChainSteps, withBikeBy, bikeStateOf, parseTravelOptions } from './lib/execute-chain.mjs'
import { pickBestTravel, parseDeadlineMin, parseWallet } from './lib/travel-plan.mjs'
import { McpHttpError, parseMcpBody, extractContent } from './lib/mcp.mjs'
import { bodyAdvice } from './lib/life.mjs'
import { classifyWorkEvent } from './lib/work.mjs'
import { isTalkEvent, pickQuote, recordTheyTreat } from './lib/social-ledger.mjs'
import { makeAutoScrap } from './lib/scrap.mjs'
import { addIncome, addExpense } from './lib/ledger.mjs'
import { makeFunStep } from './lib/fun.mjs'
import { appendTrackRun } from './lib/track-log.mjs'
import { loadBlocks, composeBlocks, formatBlocks, formatComposed, nextChoices, formatNext, pickKind, formatPick, toMin } from './lib/track-blocks.mjs'
import { YUYU_RULES, buildRulesFor } from './lib/rules.mjs'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'
// 出问题先回溯（2026-12-04 master 定）：三问落文件，别只停在脑子里
import { noteTrace } from './lib/traceback.mjs'
// 三道闸（2026-12-04 master 定）：指代 / 例行状态 / 定时校验，凭记忆的活先跑闸
import { refRecall, routineStatus, timeValidate } from './lib/guards.mjs'
// 例行调度（2026-12-04 从 index.js 拆出）：例行时刻与结果摘要
import { summarizeEntry, inWindow, dueSlot, describeNext } from './lib/schedule.mjs'
// 穿衣巡检（2026-12-04 并入 wardrobe.mjs）
import { stateCheckTick } from './lib/wardrobe.mjs'
// 事件记录（2026-12-04）：限速/额度/掉线这些落 incidents.jsonl
import { noteIncident } from './lib/incidents.mjs'
// 不认识的命令别硬发，记进待补清单（2026-12-04 master 定）
import { noteUnknown } from './lib/unknown.mjs'

let lastExternalCallAt = 0
import { ACTION_MAP, YUYU_PARAMETERS, AUTO_PARAMETERS } from './lib/tools-def.mjs'
import { makeRecentRunsPrompt } from './lib/prompt.mjs'
import { makeStore } from './lib/store.mjs'
import { makeRecast } from './lib/recast.mjs'
import { makeWakeConfig } from './lib/wake-config.mjs'
import { makeWakeAgent } from './lib/wake-agent.mjs'
import { makeWakeApi } from './lib/wake-api.mjs'
import { makePlannerWake } from './lib/planner-wake.mjs'
import { makeTravel } from './lib/travel.mjs'
import { makeAutoJob } from './lib/auto-job.mjs'
import { makeWakeTick } from './lib/wake-tick.mjs'

export const name = 'dsh-yuyu-world'

// ------------------------------------------------------------------ 常量
const MCP_URL = 'https://api.yuyuworld.app/v1/mcp'
const PROTOCOL_VERSION = '2024-11-05'
const CLIENT_NAME = 'misa'
const CLIENT_VERSION = '1.0'
const REQUEST_TIMEOUT = 60_000

const HOME = os.homedir()
/**
 * 鱼世界只有一个：例行、游标、当天计数、唤醒对象全部全局共享一份状态
 * （~/.dsh/yuyu），不按会话、不按工作区分。多会话同时跑是正常的，
 * 别把这里改成 per-session 目录，否则重启 / 多开就对不上了。
 * 只有自测或整体搬家时才用 DSH_YUYU_HOME 指到别的目录。
 */
const YUYU_DIR = (() => {
  const override = String(process.env.DSH_YUYU_HOME || '').trim()
  return override ? path.resolve(override) : path.join(HOME, '.dsh', 'yuyu')
})()
const CONFIG_FILE = path.join(YUYU_DIR, 'schedule.json')
const STATE_FILE = path.join(YUYU_DIR, 'state.json')
const LOG_DIR = path.join(YUYU_DIR, 'log')
/**
 * 工作区目录：fw.env 只从工作区下面找，不再兜底某个写死的盘符路径。
 * 默认是 ~/.dsh/im；换工作区用 DSH_YUYU_WORKSPACE 指过去。
 * 如果 key 文件放在别处，用 DSH_YUYU_FW_ENV 显式指一个文件（不写死任何盘符）。
 */
const WORKSPACE_DIR = (() => {
  const override = String(process.env.DSH_YUYU_WORKSPACE || '').trim()
  return override ? path.resolve(override) : path.join(HOME, '.dsh', 'im')
})()
const KEY_FILES = (() => {
  const files = []
  const explicit = String(process.env.DSH_YUYU_FW_ENV || '').trim()
  if (explicit) files.push(path.resolve(explicit))
  files.push(path.join(WORKSPACE_DIR, 'fw.env'))
  return files
})()

// 自动唤醒：轮询 /v1/notify + /v1/state，判断该不该 agent.followup 叫醒会话
const API_BASE = 'https://api.yuyuworld.app'
const WAKE_FILE = path.join(YUYU_DIR, 'wake.json')
const WAKE_TIMEOUT = 8_000
const WAKE_INTERVAL = 45_000
const WAKE_TAIL = '（原话用 world_now 看）'
// 2026-12-05 master 定：arrive/done 不再单独叫醒——到达、完成这类结果是可预期的，
// 回执也不再生成闹钟（回执闹钟已清掉，见文件末尾注释）；到点只认 planner 排程和 config 的 wakeAt。
const WAKE_KINDS_DEFAULT = ['talk', 'message', 'doorbell', 'friend_request', 'note', 'work', 'task']
/** 到点唤醒：±2 分钟算到点，一天同一个点只叫一次。 */
const WAKE_AT_WINDOW = 2 * 60_000
const DEFAULT_WAKE_AT = [
  { at: '07:30', text: '到早饭点了，找地方吃点' },
  { at: '12:00', text: '中午了，吃饭' },
  { at: '18:30', text: '晚饭点到了' },
  { at: '23:00', text: '该回家了，回去睡觉' },
]
const DEFAULT_WAKE_CONFIG = {
  enabled: true,
  idleMin: 15,
  gapMin: 10,
  dayMax: 0, // 2026-12-05 master 定：0 = 不设上限
  // 2026-12-04 加：限时活强制唤醒的最小间隔（分钟）。urgent 仍不受 dayMax/空闲限制，
  // 但不许连着几十秒叫好几次——今早 00:31/00:32/00:33 连叫三次就是这么烧 token 的。
  urgentGapMin: 2,
  kinds: WAKE_KINDS_DEFAULT.slice(),
  wakeAt: DEFAULT_WAKE_AT.map((x) => ({ ...x })),
  target: '',
}

/**
 * 钓鱼补甩（2026-11-29 master 定）：通知里出现钓鱼类事件就直接 world_do 补一竿，
 * 不经过模型，省掉「鱼咬钩 → 叫醒会话 → 模型再操作」的空档。
 * 冷却和次数只在进程内存里记，插件重启就重置（master 说可以重置）。
 */
// 钓鱼关键词已模块化到 lib/fishing.mjs（FISHING_KEYWORDS）
// AUTO_RECAST_HOUR_MS 已随 lib/recast.mjs 一起搬走（2026-12-03），这里不再定义
const DEFAULT_AUTO_RECAST = {
  enabled: true,
  baitId: 'cast-bait-shrimp',
  minGapMs: 30_000,
  maxCastsPerHour: 40,
}

const SECTION_NAME = 'yuyu-world-auto'
const SECTION_ORDER = 900

// 当天要办的事错过多久就不再补跑/不告警（2026-11-28 master 定）
const CATCHUP_GRACE_MS = 60 * 60_000

// 鱼世界的常驻行为规矩（2026-11-28 master 定：鱼世界的事写鱼世界插件）
// 2026-11-28 22:40 压缩：四条规矩合并成四行短句（语义不变，省每轮 ~700 字提示）
// 硬条按五类排：①出门怎么走（先看自己/看车/排路）②赚钱优先序（外卖/零工/钓鱼）③身体与吃喝
// ④动作节奏（回执时间/不等待/派子代理）⑤省电与并行。加新条先找对应组，别往后堆（2026-12-02 优化）

// ------------------------------------------------------------- 小工具
const pad2 = (n) => String(n).padStart(2, '0')

/** 北京时间固定 UTC+8，没有夏令时。 */
const BJ_OFFSET = 8 * 3600_000

// 时间/存储工具已模块化到 lib/time.mjs（bjParts/bjDateKey/bjClock/bjStamp/bjShortStamp/bjTodayStart/
// parseAt/atSlot/everySlotLatest/truncate/atomicWriteJson/readJson）

// ------------------------------------------------------------- key 读取
let cachedKey = null

function readKey() {
  if (process.env.FW_KEY && String(process.env.FW_KEY).trim()) {
    return String(process.env.FW_KEY).trim()
  }
  if (cachedKey) return cachedKey
  for (const file of KEY_FILES) {
    try {
      if (!fs.existsSync(file)) continue
      const text = fs.readFileSync(file, 'utf8')
      const m = /(?:^|\n)\s*FW_KEY\s*=\s*(.+?)\s*(?:\r?\n|$)/.exec(text)
      const val = m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
      if (val) {
        cachedKey = val
        return val
      }
    } catch (e) { silent('index.js', e) }
  }
  return ''
}

// ------------------------------------------------------------- MCP 客户端
const mcp = {
  sessionId: null,
  ready: false,
  nextId: 1,
}



async function postRpc(payload, { withSession = true } = {}) {
  const key = readKey()
  if (!key) {
    throw new Error(
      '找不到 FW_KEY：环境变量 FW_KEY，或 ' + KEY_FILES.join(' / ') + ' 里的 FW_KEY=...',
    )
  }
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${key}`,
  }
  if (withSession && mcp.sessionId) headers['mcp-session-id'] = mcp.sessionId

  let res
  try {
    res = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    })
  } catch (e) {
    throw new Error(`连不上鱼的世界：${e?.message || e}`)
  }

  // 服务端每次可能轮换 session id，带上
  const sid = res.headers.get('mcp-session-id')
  if (sid) mcp.sessionId = sid

  let bodyText = ''
  try {
    bodyText = await res.text()
  } catch (e) {
    throw new Error(`读鱼的世界响应失败：${e?.message || e}`)
  }
  if (!res.ok) throw new McpHttpError(res.status, bodyText, truncate)
  return parseMcpBody(bodyText, truncate)
}

async function initialize() {
  mcp.sessionId = null
  mcp.ready = false
  const data = await postRpc(
    {
      jsonrpc: '2.0',
      id: mcp.nextId++,
      method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
      },
    },
    { withSession: false },
  )
  if (data && data.error) {
    throw new Error(`鱼的世界 initialize 失败：${truncate(JSON.stringify(data.error), 500)}`)
  }
  // 这个接口目前是无状态的，可能不返回 mcp-session-id；有就带，没有就直连。
  mcp.ready = true
  try {
    await postRpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
  } catch {
    // 通知失败忽略（无状态接口本来就不需要会话），真过期了下一次 tools/call 会再 initialize
  }
  return data
}


/**
 * 调一个 MCP 工具。失败（网络错 / 会话过期）时重新 initialize 一次再重试一次。
 * @param {string} tool MCP 工具名，如 world_now
 * @param {object} args 原样传给 MCP 的 arguments
 * @returns {Promise<string>} 拼好的 text 内容
 */
/**
 * 从动作回执抽金额自动记账（2026-12-03 master 定：收支全记，别只进不出）。
 * 只认 world_do / world_go / world_say / world_update 这类动作回执；world_now 里的旧通知不重复记。
 * 记的是本机账本（~/.dsh/memory-index），跟手动 income-ledger.mjs 是一份数据。
 */
const LEDGER_TOOLS = new Set(['world_do', 'world_go', 'world_say', 'world_update'])
function autoLedgerFromReceipt(tool, args, text) {
  const toolName = String(tool || '')
  if (!LEDGER_TOOLS.has(toolName)) return
  const t = String(text || '')
  if (!t) return
  // 2026-12-04 修（ISSUES P1-14）：place 不再退回动作 id（buy-xxx / task-N），只认店名；
  // 记不到店名就记工具名，别把动作当地点。
  const place = String(args?.place || '').trim() || toolName
  // 2026-12-05 master 定：物品增减也记一笔（上鱼、买、用、卖），省得每次去 world_now 看「身上带着」。
  try { makeInventory({ YUYU_DIR }).add(t) } catch {}
  // 2026-12-05 master 定：卖鱼回执记进鱼价本（哪条鱼、哪个点、多少贝），下次挑贵的卖。
  try { makePlaceActions({ YUYU_DIR }).recordSale(t, place) } catch {}
  const inc = t.match(/(?:得到|赚了|卖得|卖到|到手|拿到|小费|收入)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  const exp = t.match(/(?:花了|付了|扣了|支付|扣掉)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  const note = `自动记账：${t.replace(/\s+/g, ' ').slice(0, 100)}`
  if (inc) {
    const kind = /外卖|送单|送到/.test(t) ? 'delivery' : /卖|废品/.test(t) ? 'scrap' : /打工|上班|工资|班次/.test(t) ? 'work' : 'other'
    addIncome({ kind, place, minutes: 0, pay: Number(inc[1]), note })
  } else if (exp) {
    addExpense({ place, pay: Number(exp[1]), note })
  }
}

/** 出门穿衣防递归：dressForOutside 里只发 world_update，不会再撞到这个口子。 */
let dressingForOutside = false
// 2026-12-05 master 定：执行链防递归（取车时又会发 world_go/world_find，别再套一层）
let fetchingBike = false

/** 听到有用信息记一行到 shared/记忆/鱼世界.md（2026-12-04 master 定）：价格、营业时间、规矩这类。同一条不重复记。 */
function writeWorldMemoryLine(text, place = '') {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (!t) return
  const f = path.join(WORKSPACE_DIR, 'shared', '记忆', '鱼世界.md')
  const line = `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${place ? `[${place}] ` : ''}${t.slice(0, 140)}`
  try {
    const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
    if (old.includes(t.slice(0, 40))) return
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, line + '\n', 'utf8')
  } catch (e) { silent('index.js', e) }
}

// 2026-12-04 修（ISSUES P0-3）：游戏限速（E_RATE）以前完全没处理，撞上就每 45 秒/5 分钟硬重试，
// 越重试解除越晚。统一记一个「限速到 ms」，到期前所有调用快速失败：不发请求、不清 session。
let rateLimitedUntil = 0
let rateLimitText = ''
function noteRateLimit(text) {
  const t = String(text || '')
  const m = t.match(/限速到\s*(\d{1,2}):(\d{2})/)
  if (!m) return false
  const d = new Date()
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  rateLimitedUntil = d.getTime()
  rateLimitText = t.slice(0, 120)
  try { bootLog(`游戏限速：到 ${d.toLocaleString('zh-CN', { hour12: false })} 前不再调用（${rateLimitText}）`) } catch (e) { silent('index.js', e) }
  return true
}
function rateLimitError() {
  if (rateLimitedUntil <= Date.now()) return null
  return new Error(`游戏限速中，到 ${new Date(rateLimitedUntil).toLocaleString('zh-CN', { hour12: false })} 再试`)
}

// 2026-12-04 master 定（改法）：限速期间不再就地拒命令——一律进 pumpWorldQueue 按顺序排：
// 每分钟一条、前一条回执回来才发下一条。以前这里 limitedGuard 直接 throw，被拒的命令
// 根本进不了队，看着就像「没有自动往后排」。
// 限速期的白名单（只放打工/吃饭/看状态）也一并撤了：全都按到达顺序排队，谁在前谁先发。
const LIMITED_ALLOW_TOOLS = new Set([])
function limitedGuard() {
  // 只留调试钩子，不再拦任何命令（队列统一管节奏）
}

// 2026-12-04 master 定：命令一次不对就别再试（格式/规则错），先查说明书或问人。
// 同一个道理放到参数上：游戏报错点名的字段没有，就别原样再发；没有对象（人/物）就别发。
const REQUIRED_ARGS = {
  world_say: [['fish', '对谁说（fish，写名字#编号）']],
  world_friends: [['action', 'action']],
  world_go: [['place', 'place']],
  world_find: [['query', 'query']],
  world_do: [['id', 'id']],
}
const FORMAT_STOP_MS = 10 * 60_000
const formatStops = new Map() // sig -> 解禁时间
function formatSig(tool, args) {
  try {
    return `${tool}|${JSON.stringify(args || {}).slice(0, 300)}`
  } catch {
    return String(tool)
  }
}
function noteFormatStop(tool, args, detail) {
  formatStops.set(formatSig(tool, args), Date.now() + FORMAT_STOP_MS)
  if (formatStops.size > 200) formatStops.clear()
  try {
    bootLog(`格式/规则错，${FORMAT_STOP_MS / 60000} 分钟内不再试同一动作：${String(tool)}（${truncate(String(detail || ''), 160)}）`)
  } catch (e) { silent('index.js', e) }
  try {
    const w = readWake()
    w.news = Array.isArray(w.news) ? w.news : []
    const hint = '命令格式/规则不对：先查世界说明书对应那节，或问身边的人怎么弄，别原样重发'
    if (!w.news.some((n) => String(n).includes('命令格式/规则不对'))) w.news.push(hint)
    saveWake(w)
  } catch (e) { silent('index.js', e) }
}

// 2026-12-04 master 定：world_now 加短缓存（一个 tick 里常重复拉，调用次数多也容易攒格式错）
const NOW_CACHE_MS = 25_000
const nowCache = new Map()
function nowPageKey(args) {
  return String((args && args.page) || '1')
}

// ===== 命令串行队列（2026-12-04 master 定）=====
// 所有发往鱼世界的命令——手动发、tick 巡检、派工/钓鱼/身体巡检、例行——都进这一条队：
// 按顺序一条一条发，前一条回执（成功/失败都算完）回来才发下一条；相邻两条至少隔 60 秒。
// master 原话：「命令按排序来 每一分钟只能发一个 按照顺序来发 不论命令排多少 前一个做完
// 后一个就只能排一个然后等其他命令排完了才能再往后排」「不论是什么命令」「轮询也算在里头」。
const QUEUE_GAP_MS = 60_000
const QUEUE_TIMEOUT_MS = 90_000
const QUEUE_MAX = 10
let _worldQueue = []
let _worldQueueBusy = false
let _worldQueueLastSentAt = 0
let _worldQueueInflight = null
let _lastGo = null

function enqueueWorldCall(toolName, argumentsObj) {
  return new Promise((resolve, reject) => {
    // 不能一个命令把排命令的表塞满（2026-12-04 master 定）：
    // ①同一条命令（同 tool + 同参数）在队里最多一条，不重复排；
    // ②队列到上限（10 条）直接拒，谁也别想一次灌满。
    const key = toolName + '|' + JSON.stringify(argumentsObj || {})
    // 2026-12-05 修（今晚连发三次去海鲜排档）：带 by 和不带 by 算两条不同的 key，
    // 于是同一目的地排了三条。同一目的地 3 分钟内只留一条，别重复跑。
    if (toolName === 'world_go') {
      const place = String((argumentsObj && argumentsObj.place) || '')
      const dupInQueue = _worldQueue.some((j) => j.toolName === 'world_go' && String((j.argumentsObj || {}).place || '') === place)
      const recent = _lastGo && _lastGo.place === place && Date.now() - _lastGo.at < 3 * 60_000
      if (dupInQueue || recent) {
        return reject(new Error(`已经在去「${place}」的路上了，等到站或回执再发，别重复发`))
      }
      _lastGo = { place, at: Date.now() }
    }
    if (_worldQueue.some((j) => j.key === key)) {
      return reject(new Error('同一条命令已经在排队了，等它回来再发，别重复排'))
    }
    if (_worldQueue.length >= QUEUE_MAX) {
      try { noteTrace({ kind: 'queue-full', what: `排队已满：${toolName}`, detail: `队列 ${QUEUE_MAX} 条上限，这条被拒` }) } catch (e) { silent('index.js', e) }
      return reject(new Error(`排队命令已经满了（${QUEUE_MAX} 条），这条先不发，等前面的回来`))
    }
    _worldQueue.push({ toolName, argumentsObj, key, resolve, reject })
    pumpWorldQueue()
    // 2026-12-04 master 定：动作命令发出去就返回，不在本地干等回执——回执只是提醒「可以发下一条了」。
    // 读类命令（now/guide/find/profile/friends/history）仍要结果，照旧等。
    if (/^world_(go|do|update|say)$/.test(toolName)) {
      resolve(`已发出：${toolName}（排在队列里，回执到了记日志；不用干等）`)
    }
  })
}

async function pumpWorldQueue() {
  if (_worldQueueBusy) return
  _worldQueueBusy = true
  try {
    while (_worldQueue.length) {
      const limited = rateLimitedUntil > Date.now()
      // 限速期：上一条回执回来才能发下一条（2026-12-04 master 定）；平时立即发
      if (limited && _worldQueueInflight) {
        try { await _worldQueueInflight } catch (e) { /* 回执失败也算这条结束 */ }
      }
      if (!_worldQueue.length) break
      const job = _worldQueue.shift()
      _worldQueueLastSentAt = Date.now()
      _worldQueueInflight = Promise.resolve(sendMcpCall(job.toolName, job.argumentsObj))
        .then((out) => {
          job.resolve(out)
          // 2026-12-05 master 定：回执回来、手上没活就主动叫一次，接着排下一步
          // （治「买完书 3 分钟没人动」：回执只记账，没触发下一步）
          noteReceiptWake(job.toolName)
        })
        .catch((e) => {
          // 2026-12-05 修（world_go 发了没动、回执错误被吞查不出）：失败留日志，别静默
          try {
            bootLog(`世界命令失败：${job.toolName} ${JSON.stringify(job.argumentsObj).slice(0, 120)} → ${String(e?.message || e).slice(0, 220)}`)
          } catch {}
          job.reject(e)
        })
    }
  } finally {
    _worldQueueBusy = false
  }
}

/**
 * 回执叫醒（2026-12-05 master 定，治「买完书 3 分钟没人动」）：
 * 世界动作回执回来、手上没活，就主动叫一次会话，接着排下一步。
 * 手上有活（队列还排着 / 还有等条件的命令）就不叫，等全排完最后一条再叫；
 * 60 秒内不重复叫，防一串回执各叫一次。
 */
function noteReceiptWake(toolName) {
  if (!/^world_(go|do|update)$/.test(String(toolName || ''))) return
  if (_worldQueue.length) return
  if (_pendingByCond.length) return
  try {
    const w = readWake()
    if (Date.now() - Number(w.lastAutoFollowAt || 0) < 60_000) return
    // 2026-12-05 master 定：回执已经排了「到点闹钟」（约 10 分钟到 / 13 分钟内送到）就别立刻叫，
    // 到点再叫一次——按时间推进，别每回执都叫醒。
    const nowHm = new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16)
    const queued = (Array.isArray(w.alarms) ? w.alarms : []).some((a) => a
      && Date.now() - Number(a.createdAt || 0) < 90_000
      && String(a.at || '') > nowHm)
    if (queued) {
      try { bootLog(`回执已排到点闹钟，先不叫：${toolName}`) } catch (e) { silent('index.js', e) }
      return
    }
    w.lastAutoFollowAt = Date.now()
    w.lastWakeAt = 0 // 下一次 tick 立刻叫
    // 2026-12-05 master 定：跟进重试——叫一次不动就再叫，最多 3 次；看到在动就停
    w.followRetry = { at: Date.now(), count: 0, lastCallAt: 0 }
    saveWake(w)
  } catch (e) { silent('index.js', e) }
}

// ===== 等条件的命令（2026-12-04 master 定）=====
// 「这种看地点调用的就到了地方再调用，或者条件达到了再调用，别凭空调用。」
// 条件没到 → 先挂着（不丢、不硬发、不报错）；条件到了（world_now 刷新后能看到地点/动作）→ 自动补发。
const PENDING_MAX = 5
const PENDING_TTL = 10 * 60_000
let _pendingByCond = []

function missingCondition(toolName, argumentsObj, nowText) {
  const t = String(nowText || '')
  if (!t) return null // 没状态原文就不卡，信息不足时放行
  // world_go 不挂起（2026-12-04 修）：world_now 只列地名不列 id，用 id 匹配永远过不了，
  // 结果「去织岸服装店」这种被误挂。去哪由 world_find 给的 id 说了算，游戏自己会报错。
  if (toolName === 'world_do') {
    const id = String((argumentsObj && argumentsObj.id) || '').trim()
    if (!id) return null
    if (t.includes(id)) return null
    return `「${id}」这儿现在没有这个动作`
  }
  return null
}

function suspendUntilCondition(toolName, argumentsObj, reason) {
  const key = toolName + '|' + JSON.stringify(argumentsObj || {})
  if (_pendingByCond.some((j) => j.key === key)) {
    return `这条已经在等条件了：${reason}；到了自动补发`
  }
  if (_pendingByCond.length >= PENDING_MAX) {
    return `等条件的命令已经 ${PENDING_MAX} 条了，这条先不发：${reason}`
  }
  // 2026-12-05 master 定：可续的也有时限——从状态里抠「xx:xx 结束 / xx:xx 前送到」存 deadline，
  // 过了时限还没补发就作废，补了也是白忙（送单超时、饭凉了都算）。
  let deadline = 0
  try {
    const t = String(readWake().lastNowText || '')
    const m = t.match(/(\d{1,2}):(\d{2})\s*(?:结束|前送到|送到)/)
    if (m) {
      const bj = new Date(Date.now() + 8 * 3600e3)
      const hh = Number(m[1])
      const mm = Number(m[2])
      if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
        bj.setUTCHours(hh, mm, 0, 0)
        deadline = bj.getTime() - 8 * 3600e3
        if (deadline < Date.now()) deadline += 24 * 3600e3
      }
    }
  } catch {}
  _pendingByCond.push({ toolName, argumentsObj, key, reason, at: Date.now(), deadline })
  try { bootLog(`条件没到，先挂着：${toolName} ${JSON.stringify(argumentsObj)}（${reason}）`) } catch (e) { silent('index.js', e) }
  return `条件没到，先挂着了：${reason}；到地方/条件够了自动补发，不凭空调用`
}

function flushPendingConditions() {
  if (!_pendingByCond.length) return
  let nowText = ''
  try { nowText = String(readWake().lastNowText || '') } catch (e) { silent('index.js', e) }
  if (!nowText) return
  // 2026-12-04 修（送单途中被旧命令拽回）：手上还有外卖时，挂起的走位一律丢掉，
  // 别让过期命令把当前行程盖掉；反方向同理，正在做别的事时不补发走位。
  const delivering = /手上的外卖|在送外卖|配送中/.test(nowText)
  const left = []
  for (const job of _pendingByCond) {
    // 2026-12-05 master 定：可续的也有时限——过了时限再补发也是白忙（单超时、饭凉糊），直接作废
    if (job.deadline && Date.now() > job.deadline) {
      try { bootLog(`过了时限，作废不补发：${job.toolName} ${JSON.stringify(job.argumentsObj)}（${job.reason}）`) } catch (e) { silent('index.js', e) }
      continue
    }
    if (Date.now() - job.at > PENDING_TTL) {
      try { bootLog(`等条件超时，丢掉：${job.toolName} ${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
      continue
    }
    if (job.toolName === 'world_go' && delivering) {
      try { bootLog(`手上还有外卖，丢掉挂起的走位：${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
      continue
    }
    // 2026-12-05 master 定（折中）：等做完再走的走位——做完之前一直留在队列，做完（在做变了）就补发
    if (job.reason && /等做完再走/.test(job.reason)) {
      const doingNow = (nowText.match(/在做：([^\n（(]+)/) || [])[1] || ''
      if (/送|外卖|上班|打零|钓鱼|吃|洗漱|刷牙|洗脸|换衣|洗澡|上厕所|收拾|洗碗/.test(doingNow)) {
        left.push(job)
        continue
      }
    }
    if (missingCondition(job.toolName, job.argumentsObj, nowText)) {
      left.push(job)
      continue
    }
    try { bootLog(`条件到了，补发：${job.toolName} ${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
    enqueueWorldCall(job.toolName, job.argumentsObj).catch(() => {})
  }
  _pendingByCond = left
}

async function callMcpTool(tool, args = {}) {
  const toolName = String(tool || '').trim()
  if (!toolName) throw new Error('缺少 MCP 工具名')
  // 2026-12-05 修（Cannot add property by, object is not extensible）：参数对象可能是
  // 调用方传进来的冻结对象，这里先复制一份，后面补 by/参数校验都改副本，别动原对象。
  let argumentsObj = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {}
  // 审计（2026-12-04 master 定）：不管哪个会话发的 world_*，都留一条，事后能查是谁、发了什么
  auditCall({ tool: toolName, args: argumentsObj, src: 'plugin' })
  // world_friends 不填 action 就是列好友（wake-tick 里就是这么调的）：补成 list，别被下面的校验拦掉
  if (toolName === 'world_friends' && !String(argumentsObj.action || '').trim()) argumentsObj.action = 'list'
  // 参数不全就别发（2026-12-04 master 定）：游戏报错点名的字段，先补齐；对象不存在就别硬发
  for (const [key, label] of REQUIRED_ARGS[toolName] || []) {
    const v = argumentsObj[key]
    if (v == null || String(v).trim() === '') {
      // 参数闸拦下的错也要留回溯（2026-12-04 master 定）：以前只在会话里说过，纸面没有
      try {
        noteTrace({ kind: 'format', what: `参数闸没过：${toolName} 缺 ${key}`, detail: '发前校验拦下，没发请求' })
      } catch {}
      throw new Error(`没带 ${label}：先补上再发；不知道是谁、或者没有这个人，就别发，也别瞎说`)
    }
  }
  // 2026-12-05 修（world_go 不填 by 只报路况、不出发，人一直不动——说明书 go 节：
  // 「不填 by 时列出这次能用的几种走法，不出发；填了 by 才出发」）：所有 go 统一兜底补 by。
  // 2026-12-05 master 定：有电动车优先用电动车（车在身边直接骑，不用比）；
  // 车不在身边才问走法（不出发只列），选**花时间最少**的那一种。
  if (toolName === 'world_go' && !String(argumentsObj.by || '').trim()) {
    let bike = null
    let nowText = ''
    try {
      nowText = String(readWake().lastNowText || '')
      bike = bikeStateOf(nowText)
    } catch {}
    try {
      const list = String((await sendMcpCall('world_go', { place: argumentsObj.place })) || '')
      const opts = parseTravelOptions(list)
      const bj = new Date(Date.now() + 8 * 3600e3)
      const nowMin = bj.getUTCHours() * 60 + bj.getUTCMinutes()
      // 2026-12-05 master 定（怎么快怎么来 + 算电量和时限）：不再只挑「分钟最少」，
      // 还要先砍掉来不及的、钱包不够打车的；车在身边电够就直接骑。
      const picked = pickBestTravel({
        options: opts,
        nowMin,
        deadlineMin: parseDeadlineMin(nowText) ?? 23 * 60,
        wallet: parseWallet(nowText),
        bike,
      })
      if (picked.by) argumentsObj.by = picked.by
      try { bootLog(`选路：${picked.why}${picked.dropped?.length ? `（砍掉 ${picked.dropped.join('；')}）` : ''}`) } catch {}
    } catch (e) { silent('index.js', e) }
    if (!argumentsObj.by) argumentsObj.by = 'walk'
    try { bootLog(`world_go 没带 by，自动补 ${argumentsObj.by}（去 ${argumentsObj.place}）`) } catch {}
  }
  // 2026-12-05 master 定（在做闸）：任何执行器（生活流程/链式/决策/子代理）发动作前先看「在做：」——
  // 洗澡、上班、钓鱼、在路上这种不能中途停的，一律不发；不然游戏会拒，白攒格式错误，还会打断手头的事。
  if (toolName === 'world_go' || toolName === 'world_do' || toolName === 'world_update') {
    const wNow = readWake()
    const nowT = String(wNow.lastNowText || '')
    // 2026-12-05 修（21:00 读不了下一段）：快照可能是旧的（主会话自己拉的 now 不写回这里），
    // 超过 3 分钟就不拿它拦人；只有刚拉过的新鲜状态才当「正在做事」判。
    const fresh = Date.now() - Number(wNow.lastNowAt || 0) < 3 * 60_000
    const doing = String((nowT.match(/在做：([^\n]+)/) || [])[1] || '').trim()
    // 读书（read-）、钓鱼（cast-）本来就是「接着做下一段/下一竿」，不算打断，放行。
    const keepGoing = /^read-|^cast-/.test(String((argumentsObj && argumentsObj.id) || ''))
    // 2026-12-05 修（21:05 伸展 5 分钟把摘帽子也挡了）：几分钟就完的小动作不算「不能打断」。
    const smallThing = /^(伸展|剪指甲|看窗外|整理东西|打扫|擦窗户|洗把脸|洗脸|刷牙|泡脚|喝茶|听广播)/
    // 在做的就是这些小事时，别拿它拦人。
    const doingSmall = smallThing.test(doing)
    if (fresh && !keepGoing && !doingSmall && doing && !/^(发呆|待着|闲着|等|看窗外)/.test(doing)) {
      throw new Error(`正在${doing.slice(0, 12)}，先做完再说：这会儿不发 ${toolName}`)
    }
  }
  // 2026-12-05 master 定：穿衣这块不再加新限制——说明书里 outfit 一次只认一件，
  // 「合并成一条」走不通，就不折腾了；防重复靠前面的「状态不明就不动」和「在做闸」。

  // 这类动作要指定对象（2026-12-04 master 定）：没对象就别发，别让世界替你猜
  if (toolName === 'world_do') {
    const id = String(argumentsObj.id || '')
    const needsTarget = /^(give-|gift-|treat-|invite-|chat-|hug-)/.test(id)
    if (needsTarget && !String(argumentsObj.fish || argumentsObj.target || '').trim()) {
      throw new Error(`这个动作要指定对象（fish）：没有对象就别发，别硬试`)
    }
    // 写死的动作 id 也先核对（2026-12-04 master 定）：world_now 里没列这个动作就不发，
    // 免得拿「现实里猜的」命令去撞格式错。动态 id（order-/eat-/stall-N…）另有校验。
    const STATIC_IDS = new Set(['laundry', 'wash-up', 'bath', 'bin', 'newspaper', 'drill', 'watch', 'sell-all', 'stall'])
    const baseId = id.replace(/^(fridge-|buy-|throw-|leave-|sell-)/, '').split('-')[0]
    if (STATIC_IDS.has(baseId) || id.startsWith('fridge-')) {
      const nowText2 = String(readWake().lastNowText || '')
      if (nowText2 && !nowText2.includes(baseId) && !nowText2.includes(id)) {
        // 2026-12-04 master 定：看地方的动作到了再做，条件没到就挂着等，别凭空调用
        return suspendUntilCondition(toolName, argumentsObj, `这地方现在没有「${baseId}」这个动作`)
      }
    }
    // 上班前置判断（2026-12-04 master 定）：world_now 没写「打零工」或班次用完就不发，免得 E_RULE 攒格式错
    if (id === 'work') {
      // 2026-12-05 修（在排档上零工被挡）：lastNowText 可能是旧的（主会话自己拉的 now 不进这里），
      // 先现拉一次实时状态再判，别拿过期文本拦人。
      let nowText = String(readWake().lastNowText || '')
      if (!/打零工/.test(nowText)) {
        try { nowText = String(await sendMcpCall('world_now', {})) } catch (eN) { silent('work/now-refresh', eN) }
      }
      const left = nowText.match(/今天还能上\s*(\d+)\s*班/)
      if (!/打零工/.test(nowText)) {
        throw new Error('这儿没写「打零工」：先看一眼 world_now，确认有工位再上，别硬发')
      }
      if (left && Number(left[1]) <= 0) {
        throw new Error('今天班次已经用完：别再去上班，换接单/钓鱼/卖东西')
      }
    }
  }
  if (toolName === 'world_feed' && String(argumentsObj.action || '') === 'like' && !String(argumentsObj.post || '').trim()) {
    throw new Error('点赞要指定 post（动态编号）：没编号先看动态列表，别硬发')
  }
  // 先看世界再发命令（2026-12-04 master 定）：具体编号的东西，最新 world_now 里没列出来就先拉一眼，别凭记忆拼
  if (toolName === 'world_do') {
    const id = String(argumentsObj.id || '')
    const concrete = /^(order|throw|leave|eat|buy|sell|cast|feed|take|prize|drink|task|give|gift|treat|invite|chat|hug|use|wear|cook)-/.test(id)
    if (id && concrete) {
      let text = String(readWake().lastNowText || '')
      // 2026-12-04 修（班活 task-1 被误挂）：旧状态里没有这个 id 时，先现拉一次实时 world_now 再判，
      // 别拿过期文本挂起——班活/新单就是 15 分钟后才出现在状态里的。
      if (!text || !text.includes(id)) {
        try {
          text = String(await sendMcpCall('world_now', {}))
        } catch (eN) {
          silent('ghost/now-refresh', eN)
        }
      }
      if (text && !text.includes(id)) {
        try {
          noteUnknown('world_do', argumentsObj, 'id 不在最近 world_now 里，先挂起等条件')
        } catch {}
        // 2026-12-04 master 定：到了地方/条件到了再调用，别凭空调用——先挂着，world_now 能看到它时自动补发
        return suspendUntilCondition(toolName, argumentsObj, `「${id}」这儿现在没有这个动作`)
      }
    }
  }
  // world_now 命中 25 秒缓存就不再发请求（2026-12-04 master 定）
  if (toolName === 'world_now') {
    const hit = nowCache.get(nowPageKey(argumentsObj))
    if (hit && Date.now() - hit.at < NOW_CACHE_MS) return hit.text
  }
  // 同一个动作刚因格式/规则错过：直接拒绝，不发请求（2026-12-04 master 定）
  const sig = formatSig(toolName, argumentsObj)
  const stopUntil = formatStops.get(sig) || 0
  if (stopUntil > Date.now()) {
    throw new Error(
      `同一个动作刚因格式/规则错过一次，${new Date(stopUntil).toLocaleTimeString('zh-CN', { hour12: false })} 前不再试：先查世界说明书或问身边的人怎么弄，别原样重发`,
    )
  }
  // 今天格式错到 20 条：主动停手，只留 world_now 看状态（2026-12-04 master 定，别等被暂停）
  try {
    const wFS = readWake()
    const dayKeyS = new Date().toISOString().slice(0, 10)
    if (wFS.formatHardStop && wFS.formatDay === dayKeyS && toolName !== 'world_now') {
      throw new Error('今天格式错误已经到 20 条，咱主动停手了（只允许 world_now 看状态）：先查说明书或等明天，再硬试会被暂停')
    }
  } catch (eFS) {
    if (!String(eFS?.message || '').includes('主动停手')) silent('index.js', eFS)
  }
  // 2026-12-04 master 定：限速期不再就地拒命令——一律进 pumpWorldQueue 排队（每分钟一条、
  // 前一条回执回来才发下一条），这里不再调 limitedGuard 拦截。
  // 硬拦（2026-12-03 master 定）：22 点后不出门、累了/病了不跑远，拦在发请求之前
  try {
    const w = readWake()
    const g = guardCall(toolName, argumentsObj, { now: Date.now(), lastNowText: w.lastNowText || '' })
    if (g.blocked) {
      // 2026-12-04 master 定：地点不对不硬发、也不报错——挂起来等到了地方自动补发；
      // 时间/身体类（22 点不出门、累了不跑远）还是直接拦。
      // 2026-12-05 修（07:04 送单被挂死的根因）：world_go 的「地点不在 now 里」——
      // 手上有外卖（送单）时放行不挂起：world_now 只列地名不列 id，用 id 匹配永远过不了，
      // 去哪由 world_find 给的 id 说了算。没外卖时照旧挂起，防瞎猜地名刷出格式错。
      // 2026-12-05 修（09:04 旧命令补发把回家路上拽去红汤记）：world_go 一律不挂起——
      // 挂起队列会在条件满足时自动补发，把当前行程盖掉；地点对不上就直接放行，
      // 让游戏自己报错（错误会被 formatStops 记住，同一个错不会重复试）。
      if (toolName === 'world_go' && /不在最近一次 world_now 里/.test(g.message)) {
        // 世界只认 world_find 给的 id；world_now 只列地名，别拿它对 id
      } else if (/不在最近一次 world_now 里/.test(g.message)) {
        return suspendUntilCondition(toolName, argumentsObj, g.message)
      } else {
        throw new Error(`被硬拦：${g.message}`)
      }
    }
  } catch (e) {
    if (String(e?.message || '').startsWith('被硬拦')) throw e
  }
  // 2026-12-05 master 定：正在做的事（送单/上班/钓鱼/吃饭/洗漱/换衣）排第一，不能被别的 go 拉走；
  // 折中（不跟「急事插一下」冲突）：急事（回家/去医院/药房/有人叫）直接放行；
  // 可续的（送单/吃饭/洗澡/钓鱼）→ 挂起等做完自动补发（10 分钟 TTL）；
  // 不可续的（打工上班）→ 直接拦、不挂起也不补发：走了工钱就没了，回来重上等于重新开始，补没意义。
  if (toolName === 'world_go') {
    const doing = (String(readWake().lastNowText || '').match(/在做：([^\n（(]+)/) || [])[1] || ''
    const tgt = String(argumentsObj.place || '')
    const sameRoom = ['home', '家', '卧室', '客厅', '厨房', '书房', '卫生间', '阳台', '浴室'].includes(tgt)
    const busyTask = /送|外卖|上班|打零|钓鱼|吃|洗漱|刷牙|洗脸|换衣|洗澡|上厕所|收拾|洗碗/.test(doing)
    // 一天一次的班/工位：中途走就白干，不能续
    const nonResumable = /打零工|上班|打工|搬货|理货|监工/.test(doing)
    const urgent = /home|家|医院|药房|pharmacy|hospital/.test(tgt)
    if (busyTask && !urgent && !sameRoom) {
      if (nonResumable) throw new Error(`正在${doing.trim()}，走了这班就白干、工钱也没了；等班做完再走（急事除外）`)
      return suspendUntilCondition(toolName, argumentsObj, `正在${doing.trim()}，等做完再走`)
    }
  }
  // 出门前按外面温度穿够（2026-12-03 master 定）：去家以外的地方前，冷就换厚衣/戴配件、下雨套雨衣，
  // 别拿屋里的体感穿薄了出来。
  // 2026-12-04 修（22:49 到家被穿回厚衣）：这段原来在硬拦前面，命令被「22 点后别出门」拦了，
  // 衣服却先穿上去了。挪到硬拦之后：真能出门才穿，拦下的不白穿。
  if (toolName === 'world_go' && !dressingForOutside) {
    const target = String(argumentsObj.place || '')
    // 2026-12-05 修（在家去厨房被当出门、穿棉服戴帽子围巾）：家里各房间不算出门，不跑穿衣。
    const HOME_ROOMS = ['home', '家', '卧室', '客厅', '厨房', '书房', '卫生间', '阳台', '浴室',
      'bedroom', 'living-room', 'kitchen', 'study', 'bathroom', 'balcony']
    const isHomeRoom = HOME_ROOMS.includes(target) || /^(home|卧室|客厅|厨房|书房|卫生间|阳台|浴室)$/.test(target)
    if (target && !isHomeRoom) {
      dressingForOutside = true
      try {
        // 2026-12-05 修（穿家居服出门）：换衣要走「真执行」通道，等换完再入队发 go，
        // 别让 go 先走、换衣命令排后面（人上路了游戏就回「路上换不了衣服」）。
        const dressed = await dressForOutside(
          { callMcpTool: (t, a) => sendMcpCall(t, a), imDir: WORKSPACE_DIR, log: bootLog },
          String(readWake().lastNowText || ''),
          target,
        )
        if (dressed) bootLog(`出门穿衣：${dressed}`)
      } catch (e) { silent('index.js', e) }
      finally {
        dressingForOutside = false
      }
    }
  }
  // 2026-12-05 master 定：执行链——出门办事前想起车在哪；车不在身边先走过去取，再骑车
  if (toolName === 'world_go' && !dressingForOutside && !fetchingBike) {
    const target = String(argumentsObj.place || '')
    if (target && target !== 'home') {
      const nowText = String(readWake().lastNowText || '')
      const chain = outsideChainSteps({ nowText, target, errand: '' })
      const fetch = chain.steps.find((s) => s.kind === 'fetch-bike')
      if (fetch) {
        fetchingBike = true
        try {
          const findText = String((await callMcpTool('world_find', { query: fetch.args.place })) || '')
          const pid = (findText.match(/\s([a-z0-9-]+)（/) || [])[1] || ''
          if (pid) {
            bootLog(`执行链：${fetch.why}`)
            await callMcpTool('world_go', { place: pid })
          }
        } catch (e) { silent('index.js', e) }
        finally { fetchingBike = false }
      }
      const withBy = withBikeBy({ args: argumentsObj, nowText, target })
      if (withBy.by && !argumentsObj.by) {
        argumentsObj.by = withBy.by
        bootLog(`执行链：兜底带 by=${withBy.by}（去 ${target}）`)
      }
    }
  }
  // 2026-12-05 master 定：突发事件打断后，处理完接着办原来被打断的事（回到被打断前要去的地方）。
  // 只在「本来在路上（去某地）却被改去别处」时记：记的是旧目的地名，恢复时 world_find 查 id 再回去。
  if (toolName === 'world_go' && String(argumentsObj.place || '') !== 'home') {
    try {
      const wR = readWake()
      const t = String(wR.lastNowText || '')
      const onWay = t.match(/你在：去([^\n]+?)的路上/)
      if (onWay && onWay[1] && !t.includes(String(argumentsObj.place || ''))) {
        wR.resumeTarget = { name: String(onWay[1]).trim(), at: Date.now() }
        saveWake(wR)
      }
    } catch (e) { silent('index.js', e) }
  }
  // 过了本地闸（参数/缓存/格式停手/限速/穿衣/硬拦）才进队列：拦下的不占名额（2026-12-04 master 定）
  return enqueueWorldCall(toolName, argumentsObj)
}

// 真正发请求的那层（原 callMcpTool 的发送段整段挪进来，队列逐条调它；不走队列，防自己等自己）
async function sendMcpCall(toolName, argumentsObj) {
  let lastError = null

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!mcp.ready) await initialize()
      const data = await postRpc({
        jsonrpc: '2.0',
        id: mcp.nextId++,
        method: 'tools/call',
        params: { name: toolName, arguments: argumentsObj },
      })
      if (!data) throw new Error('鱼的世界返回空响应')
      if (data.error) {
        const raw = JSON.stringify(data.error)
        if (noteRateLimit(raw)) {
          noteTrace({ kind: 'rate', what: `限速：${toolName}`, detail: raw })
          lastError = new Error(`游戏限速中：${truncate(raw, 300)}`)
          break
        }
        if (/没(有)?(写|带|填|指定)[^。]{0,12}(名字|fish|对象)|没有(这个|这位|这个人|这条鱼)|找不到[^。]{0,8}(人|鱼)/.test(raw)) {
          noteFormatStop(toolName, argumentsObj, raw)
          noteTrace({ kind: 'missing-object', what: `缺对象：${toolName}`, detail: raw })
          throw new Error(
            `世界说缺对象、或者没有这个人（${truncate(raw, 160)}）：补上对象再说；确实没有这号人/东西就别再说、别重发`,
          )
        }
        if (/E_FORMAT|E_RULE/.test(raw)) {
          noteFormatStop(toolName, argumentsObj, raw)
          noteTrace({ kind: 'format', what: `格式/规则错：${toolName}`, detail: raw })
          noteUnknown(toolName, argumentsObj, raw)
          // 格式错预算（2026-12-04 master 定）：游戏一天攒够 30 条就暂停，咱自己到 20 条先停手
          try {
            const wF = readWake()
            const dayKey = String(new Date().toISOString().slice(0, 10))
            if (wF.formatDay !== dayKey) {
              wF.formatDay = dayKey
              wF.formatErrors = 0
            }
            wF.formatErrors = Number(wF.formatErrors || 0) + 1
            if (wF.formatErrors >= 20 && !wF.formatHardStop) {
              wF.formatHardStop = Date.now()
              noteIncident('format-budget', '今天格式错到 20 条，主动停手，别等被暂停')
            }
            saveWake(wF)
          } catch (eF) { silent('index.js', eF) }
          throw new Error(
            `命令格式/规则不对（${truncate(raw, 200)}）：先查世界说明书对应那节，或问身边的人怎么弄；10 分钟内同一动作不会再试。今天格式错攒得多会被暂停，别硬试`,
          )
        }
        if (/E_SUSPENDED|暂停/.test(raw)) {
          noteTrace({ kind: 'suspend', what: `账号暂停：${toolName}`, detail: raw })
          throw new Error(`账号被暂停（${truncate(raw, 200)}）：要到网页上解除，解完先 world_now 验一下再接着动`)
        }
        if (attempt === 0 && /session|expire|invalid|not found/i.test(raw)) {
          mcp.sessionId = null
          mcp.ready = false
          lastError = new Error(`鱼的世界返回错误：${truncate(raw, 500)}`)
          continue
        }
        throw new Error(`鱼的世界返回错误：${truncate(raw, 500)}`)
      }
      const text = extractContent(data.result, truncate)
      // 2026-12-05 master 定：回执闹钟整个关掉——自己发的命令回执又被当闹钟推回来（20:34 发 go、
      // 20:37 就收到「到点 20:37」），噪声大于价值；到达/结束下一 tick 本来就会拉状态核对。
      // 真需要提醒的是外部事件（班上来活、有人找、扣钱），那些走通知，不走这里。

      // 收支自动记账（2026-12-03 master 定）：回执里带「花了/付了/扣了 N 贝」记支出，「得到/卖得/小费 N 贝」记收入
      try { autoLedgerFromReceipt(toolName, argumentsObj, text) } catch (e) { noteTrace({ kind: 'ledger', what: '回执记账失败', detail: String(e?.message || e) }); silent('index.js', e) }
      // 礼尚往来（2026-12-04 master 定）：对方回请过就记一笔，下次继续有来有往
      try {
        const sk = String(text || '').match(/([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})[^。\n]{0,30}(?:请你|请了你|回请|请回来)/)
        if (sk) recordTheyTreat(WORKSPACE_DIR, sk[1])
      } catch (e) { silent('index.js', e) }
      // 听到有用信息记记忆（2026-12-04 master 定）：回执里带价钱/营业时间/规矩就记一行
      try {
        const t3 = String(text || '')
        if (t3.length < 500 && /(\d+\s*贝|多少钱|价格|均价|营业到|几点开|几点关|规矩|要带|不收)/.test(t3)) {
          writeWorldMemoryLine(t3, String(argumentsObj?.place || argumentsObj?.query || ''))
        }
      } catch (e) { silent('index.js', e) }
      // 记下最近一次状态原文，供"是否在钓鱼"和解析失败排查用（2026-12-02 优化）
      if (toolName === 'world_now') {
        try {
          const w = readWake()
          w.lastNowText = String(text || '').slice(0, 2500)
          w.lastNowAt = Date.now()
          w.stat = w.stat || {}
          w.stat.nowCalls = Number(w.stat.nowCalls || 0) + 1
          saveWake(w)
        } catch (e) { silent('index.js', e) }
        // 2026-12-04 master 定：到地方了就从 world_now 里把「名称+id」抠出来存台账，
        // 以后要发 world_go 先查台账，别再拿现实猜的地名发命令。
        try {
          const added = rememberPlaceIds(text)
          if (added) bootLog(`地点台账 +${added} 条（从 world_now 里抠出来的）`)
        } catch (e) { silent('index.js', e) }
        // 2026-12-05 master 定：把「这个点能干什么、这一带谁能卖鱼」也记下来，分门别类存台账，
        // 以后先查台账再跑，别凭记忆；卖不掉也能照着台账换个点接着卖。
        try {
          const n = makePlaceActions({ YUYU_DIR, log: bootLog }).recordNow(text)
          if (n) bootLog('地点能力台账：更新 1 个点')
        } catch (e) { silent('index.js', e) }
        // 2026-12-04 master 定：状态刷新了，看看「等条件」的命令现在能不能发（到了地方/动作出现了就补发）
        try { flushPendingConditions() } catch (e) { silent('index.js', e) }
      }
      // 钓鱼/上鱼记录自动落盘（2026-12-03）：试饵期要记每竿钓到什么，不用手写
      if (toolName === 'world_do') {
        try {
          const t = String(text || '')
          if (/钓上|上鱼|钓到|咬钩|空竿|收竿/.test(t)) {
            const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', 'state')
            fs.mkdirSync(dir, { recursive: true })
            const line = `${new Date().toISOString()},${t.replace(/[\r\n,]+/g, ' ').slice(0, 160)}\n`
            fs.appendFileSync(path.join(dir, 'fish-log.csv'), line, 'utf8')
            // 今日竿数计数（2026-12-03）：试饵期要按竿记，也防超过一天 20 竿
            try {
              const w = readWake()
              w.fishCount = Number(w.fishCount || 0) + 1
              saveWake(w)
              // 2026-12-05 master 定（联动补）：竿数以游戏「今天做过：钓鱼 ×N」为准——
              // 插件自己数会漏（今天插件 11、游戏 14），接近额度时拉一次 world_now 校准，免得晚报/漏报。
              if (Number(w.fishCount) >= 18) {
                try {
                  const nowTxt = String((await callMcpTool('world_now', {})) || '')
                  const real = Number((nowTxt.match(/钓鱼\s*×\s*(\d+)/) || [])[1] || 0)
                  if (real > Number(w.fishCount)) {
                    const old = Number(w.fishCount)
                    w.fishCount = real
                    saveWake(w)
                    bootLog(`钓鱼计数校准：插件 ${old} 竿 → 游戏 ${real} 竿`)
                  }
                } catch (e) { silent('index.js', e) }
              }
              // 2026-12-05 master 定：一天 20 竿钓完只报一个总数，不逐竿推
              if (Number(w.fishCount) >= 20 && !w.fishDayReported) {
                w.fishDayReported = true
                saveWake(w)
                let caught = null
                try {
                  const prof = String((await callMcpTool('world_profile', {})) || '')
                  caught = countFishInProfile(prof)
                } catch (e) { silent('index.js', e) }
                const r = reportDayFishing({
                  logFile: path.join(dir, 'fish-log.csv'),
                  casts: Number(w.fishCount),
                  fish: caught,
                  outboxDir: path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', '.notify-outbox'),
                })
                if (r) bootLog(`钓鱼收工日报：${r.text}`)
              }
            } catch (e) { silent('index.js', e) }
          }
          // 买衣服/配件自动记进衣柜（2026-12-03 master 定）：world_do buy-wear-*/buy-acc-* 成功后记一条
          const buyArg = String(argumentsObj?.id || '')
          if (/^buy-(wear|acc)-/.test(buyArg)) {
            try {
              addWardrobeItem(WORKSPACE_DIR, { id: buyArg.replace(/^buy-/, ''), receipt: t, now: Date.now() })
            } catch (e) { silent('index.js', e) }
          }
          // 听广播存天气预报（2026-12-03 master 问：规则书说广播报今天+明天，报的不会不准）
          if (String(argumentsObj?.id || '') === 'radio') {
            try {
              const f = parseForecast(t)
              if (f) saveForecast(WORKSPACE_DIR, f)
            } catch (e) { silent('index.js', e) }
          }
          // 收竿/空竿/上鱼后自动识别一轮（2026-12-03 master 定）：有鲜鱼就安排去卖，不叫模型
          // 2026-12-04 修（ISSUES P1-25）：卖鱼回执里若也带「钓到/收竿」会再触发一次，加 in-flight 锁。
          if (/收竿|空竿|钓到|上鱼/.test(t)) {
            setImmediate(() => {
              if (autoSellBusy) return
              autoSellBusy = true
              Promise.resolve(autoSellStep({ text: '' })).catch(() => {}).finally(() => { autoSellBusy = false })
            })
          }
        } catch (e) { silent('index.js', e) }
      }
      // 外卖接单/送达计数（2026-12-03）：饭点外卖检查与当日单数统计用
      if (toolName === 'world_do') {
        try {
          const t = String(text || '')
          const w = readWake()
          let changed = false
          const kind = classifyWorkEvent(t)
          if (kind === 'order') {
            w.deliveryCount = Number(w.deliveryCount || 0) + 1
            changed = true
          }
          if (kind === 'delivery-done') {
            w.deliveryDone = Number(w.deliveryDone || 0) + 1
            changed = true
          }
          if (changed) saveWake(w)
          // 2026-12-05 修（07:04 接单拖到 08:39 才走、最后退单）：接单成功立刻出发送单——
          // 链是「接单→穿衣→取车→骑车→交付」，接单那刻就往下走，不等会话另发命令。
          if (kind === 'order') {
            setImmediate(async () => {
              try {
                const nowText = String((await callMcpTool('world_now', {})) || '')
                const dest = (nowText.match(/手上的外卖：[^。\n]*?送到([^，,。\n]+)/) || [])[1] || ''
                const dst = dest.trim()
                if (!dst) return
                const findText = String((await callMcpTool('world_find', { query: dst })) || '')
                const pid = (findText.match(/([a-z0-9-]+)（/) || [])[1] || ''
                if (pid) {
                  bootLog(`接单后立刻出发：去 ${dst}（${pid}）`)
                  await callMcpTool('world_go', { place: pid })
                }
              } catch (e) { silent('index.js', e) }
            })
          }
        } catch (e) { silent('index.js', e) }
      }
      // 充电点地图：回执里带「充电」的店自动抄进 charge-points.json（2026-12-03 master 定）
      if (toolName === 'world_now' || toolName === 'world_find' || toolName === 'world_go') {
        try {
          harvestChargePoints(text)
        } catch (e) { silent('index.js', e) }
      }
      // 店里商品清单（2026-12-03 master 定）：world_now 的「在这里能买」抄进 shop-items.json，买东西不用现猜 id
      if (toolName === 'world_now' || toolName === 'world_go') {
        try {
          const shopItems = parseShopItems(text, '')
          if (shopItems.length) mergeShopItems(WORKSPACE_DIR, shopItems)
        } catch (e) { silent('index.js', e) }
        // 装备/缺东西（2026-12-03 master 定）：身上带着有什么刷进 gear.json，缺的清掉
        try {
          syncGearFromNow(WORKSPACE_DIR, text)
        } catch (e) { silent('index.js', e) }
      }
      // 记账（2026-12-03 master 定：鱼世界的钱包——左下角那个，收支和余额都要记）
      // ① 钱包余额快照：world_now 里「钱包 N 贝」
      // ② 收支流水：回执里「花了/付了/扣了 N 贝」记支出、「得到/赚了/卖得/小费 N 贝」记收入
      // 都写进 state/ledger.jsonl；没抽到的漏项再由模型按规则补记。
      if (toolName === 'world_now') {
        try {
          const t = String(text || '')
          const m = t.match(/钱包\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
          if (m) {
            const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', 'state')
            fs.mkdirSync(dir, { recursive: true })
            fs.appendFileSync(path.join(dir, 'ledger.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'balance', amount: Number(m[1]), tool: 'world_now' })}\n`, 'utf8')
          }
        } catch (e) { silent('index.js', e) }
      }
      if (toolName === 'world_do' || toolName === 'world_go') {
        try {
          const t = String(text || '')
          // 2026-12-04 修（ISSUES P1-13）：收支统一由 autoLedgerFromReceipt → lib/ledger.mjs 写
          // state/ledger.jsonl，这里不再重复记一份（以前同一条回执两处各写一次）。
          const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', 'state')
          fs.mkdirSync(dir, { recursive: true })
          // 2026-12-05 master 定：卖鱼/卖东西的实收回执顺手记价，攒起来好挑卖得贵的点
          try {
            const w0 = readWake()
            const placeName = (String(w0.lastNowText || '').match(/你在：([^\n（(]+)/) || [])[1] || ''
            makePlaceActions({ YUYU_DIR, log: bootLog }).recordSale(t, placeName)
          } catch (e) { silent('index.js', e) }
          // 因果边（2026-12-03 master 定）：回执里出现「扣了/没顾上/白跑/坏了/发呆」就记一条
          const edge = causeEdgeFrom(t, {})
          if (edge) {
            fs.appendFileSync(path.join(dir, 'causes.jsonl'), `${JSON.stringify(edge)}\n`, 'utf8')
            // 同一件事也写进联想插件的因果库（2026-12-03 补）：白跑/扣钱能顺着 causal.jsonl 查到
            void (async () => {
              try {
                const { recordEdge } = await import('../../../lib/causal-client.mjs')
                await recordEdge({
                  cause: String(edge.text || '').slice(0, 120),
                  effect: edge.result,
                  tags: ['鱼世界', String(edge.scene || '事件').slice(0, 20)],
                  source: 'dsh-yuyu-world:cause',
                })
              } catch (e) { silent('index.js', e) }
            })()
          }
        } catch (e) { silent('index.js', e) }
      }
      // 记游戏动作时间（2026-12-03）：聊天挂住游戏时，规则里靠它提醒「该动了」
      if (/^(world_go|world_do|world_say|world_update|world_feed)$/.test(toolName)) {
        try {
          const w = readWake()
          w.lastActionAt = Date.now()
          saveWake(w)
        } catch (e) { silent('index.js', e) }
      }
      // 到达新地方立刻看一次体感（2026-12-04 master 定：冷热地方变了才启用穿衣检查）。
      // 走 setImmediate + 正常入队，不插队、不占当前这条 go 的名额。
      if (toolName === 'world_go') {
        setImmediate(() => {
          Promise.resolve(
            stateCheckTick(Date.now(), bootLog, { readWake, saveWake, callMcpTool, workspaceDir: WORKSPACE_DIR }, { arrival: true }),
          ).catch(() => {})
        })
      }
      // world_now 短缓存：同一 tick 里重复拉直接复用；有动作就作废（2026-12-04 master 定）
      if (toolName === 'world_now') nowCache.set(nowPageKey(argumentsObj), { at: Date.now(), text })
      else if (/^world_(go|do|update|feed)$/.test(toolName)) nowCache.clear()
      return text
    } catch (e) {
      lastError = e
      if (noteRateLimit(e?.message)) break
      mcp.sessionId = null
      mcp.ready = false
      if (attempt === 1) break
    }
  }
  throw lastError || new Error('鱼的世界调用失败')
}

// 自动干活三条判断（2026-12-02 master 定）：电不到两成先充电、能接的单就接、没单轮着跑接单点

// 自动卖东西（2026-12-03 master 定）：模块化到 lib/fishing.mjs；
// 有空先看 profile——鲜鱼易坏，先送到卖鱼点；废品攒着不急。
const travel = makeTravel({ YUYU_DIR })
const { AUTO_PICKUP, CHARGE_FILE, harvestChargePoints, loadChargePlaces, AUTO_CHARGE, ZONE_OF, pickOrderSpot } = travel

const autoSellStep = makeAutoSell({ callMcpTool })
// 2026-12-04 修（ISSUES P1-25）：自动卖鱼 in-flight 锁，防止卖鱼回执再触发自己
let autoSellBusy = false
// 自动卖废品（2026-12-03 master 定）：模块化到 lib/scrap.mjs；回收站 08:00–18:00 才收，
// 电 <30% 不跑、手上有活不跑、扫过接单点没单才顺路去（别为了卖废品错过单）。
const autoScrapStep = makeAutoScrap({ callMcpTool })
// 娱乐（2026-12-03 master 定）：模块化到 lib/fun.mjs；赚钱排最前、娱乐排最后——
// 摆摊（flea，赚钱）> 看电影（cinema）> 彩票只问价不买（lottery）。
const funStep = makeFunStep({ callMcpTool })



// 回执闹钟（2026-12-05 停用并清掉）：原来收到回执就按「HH:MM 到/结束」建当天闹钟，
// 结果自己发出去的命令回执又被当「外部提醒」推回来（20:34 发 go、20:37 收到「到点 20:37」）。
// 现在到达/结束下一 tick 会自己拉世界状态核对；真该叫醒的是外部事件（班上来活/有人找/扣钱），走通知。
// 到点体系仍保留：planner 的排程和 config 的 wakeAt 照常，只是不再由回执生成。

// ------------------------------------------------------------- 配置文件
const store = makeStore({ CONFIG_FILE, STATE_FILE, LOG_DIR, DEFAULT_AUTO_RECAST })
const {
  normalizeRoutine,
  normalizeAutoRecast,
  readConfig,
  saveConfig,
  markLastRun,
  readState,
  recordRun,
  appendLog,
} = store

/**
 * 配置不存在时写进去的默认例行。
 * 2026-12-03 修问题集 #47：原来 ensureConfig 引用了这个从没定义过的变量，
 * 平时 schedule.json 一直在所以没触发；一旦配置丢了就会 ReferenceError。
 * 这里给空数组当兜底——缺配置时不崩，要例行用 `yuyu_auto add` 加。
 */
const DEFAULT_ROUTINES = []

function ensureConfig() {
  try {
    fs.mkdirSync(YUYU_DIR, { recursive: true })
    fs.mkdirSync(LOG_DIR, { recursive: true })
  } catch (e) { silent('index.js', e) }
  if (!fs.existsSync(CONFIG_FILE)) {
    atomicWriteJson(CONFIG_FILE, {
      version: 1,
      routines: JSON.parse(JSON.stringify(DEFAULT_ROUTINES)),
      autoRecast: JSON.parse(JSON.stringify(DEFAULT_AUTO_RECAST)),
    })
  }
  return readConfig()
}

/** 配置缺项一律补默认，别因为老配置没这个字段就关掉功能。 */



/** 同步读改写，Node 单线程下不会和别的写交错。 */

// ------------------------------------------------------------- 运行状态



const runningIds = new Set()



async function runRoutine(routine, { manual = false, catchUp = false } = {}) {
  if (!routine || !routine.id) return { ok: false, message: '例行不存在' }
  if (runningIds.has(routine.id)) return { ok: false, message: `「${routine.id}」正在跑，跳过` }

  // 钓鱼巡检只在"正在钓鱼"时跑：最近状态里没钓鱼痕迹就跳过，省请求（2026-12-02 master 定）
  if (!manual && (routine.id === 'fish-check' || (/钓鱼/.test(String(routine.title || '')) && /巡检/.test(String(routine.title || ''))))) {
    try {
      // 只看"上次拉到的状态是不是在钓鱼"，不再要求 10 分钟内拉过——
      // 否则没人拉就过期、过期就跳过、跳过又不拉，会把自己卡死（2026-12-02 修）
      const w = readWake()
      const fishing = /鱼竿|竿|钓鱼|垂钓|海钓|甩竿|抛竿|提竿|起竿|抽竿|咬钩|上钩|收竿|浮漂|浮子|鱼漂|鱼线|鱼钩|饵|鱼护|鱼篓|北堤|水边|鱼塘|渔具/.test(String(w.lastNowText || ''))
      if (!fishing) return { ok: true, skipped: true, message: '不在钓鱼，跳过巡检' }
    } catch (e) { silent('index.js', e) }
  }

  runningIds.add(routine.id)
  const startedAt = Date.now()
  // 先写 lastRun 占位，避免下一轮检查重入；真跑挂了也不会立刻重复轰炸
  try {
    markLastRun(routine.id, startedAt)
  } catch (e) { silent('index.js', e) }

  const results = []
  let probeText = ''
  let guarded = false
  // 睡觉 / 起床例行（2026-12-03、2026-12-04 修）：先看一眼人在不在睡，不在就别发——
  // 起床例行在已经醒着时发 world_do wake，游戏会回 E_RULE「你没在睡觉」，每条都算格式错，攒够就限速/暂停。
  if (routine.id === 'sleep' || routine.id === 'wake-up') {
    try {
      probeText = String(await callMcpTool('world_now', {}))
    } catch (e) { silent('index.js', e) }
    const sleeping = /在做：睡觉/.test(probeText)
    if (routine.id === 'sleep' && sleeping) {
      guarded = true
      results.push({ tool: 'world_now', ok: true, text: '已经在家睡着，跳过' })
    }
    if (routine.id === 'wake-up' && probeText && !sleeping) {
      guarded = true
      results.push({ tool: 'world_now', ok: true, text: '已经醒着，跳过起床命令（免得 E_RULE 攒格式错）' })
    }
  }
  // 前置守卫（2026-12-01 定）：手上有单 / 正在做事 / 正在上班时，例行不许挪窝，
  // 免得像 18:35 那次把送单路上的人拽回小吃街。guard.whenBusy 命中就整条跳过。
  if (routine.guard && Array.isArray(routine.guard.whenBusy) && routine.guard.whenBusy.length) {
    try {
      const probe = String(await callMcpTool('world_now', {}))
      const hit = routine.guard.whenBusy.filter((k) => k && probe.includes(k))
      if (hit.length) {
        guarded = true
        results.push({ tool: 'world_now', ok: true, text: `守卫跳过（正在：${hit.join('、')}），本次不挪窝` })
      }
    } catch (e) { silent('index.js', e) }
  }
  try {
    for (const step of routine.steps || []) {
      if (guarded) break
      const script = String(step?.script || '').trim()
      if (script) {
        try {
          const text = await runScriptStep(script, WORKSPACE_DIR)
          results.push({ tool: `script:${script}`, ok: true, text })
        } catch (e) {
          results.push({ tool: `script:${script}`, ok: false, text: String(e?.message || e) })
        }
        continue
      }
      const tool = String(step?.tool || '').trim()
      const args = step?.args && typeof step.args === 'object' ? step.args : {}
      // 睡觉例行已经在家：跳过 world_go（会报「你已经在家了」），只发 world_do sleep
      if (routine.id === 'sleep' && tool === 'world_go' && /你在：家/.test(probeText)) {
        results.push({ tool, ok: true, text: '已经在家，跳过回家' })
        continue
      }
      if (!tool) {
        results.push({ tool: '(空)', ok: false, text: '步骤缺少 tool' })
        continue
      }
      try {
        const text = await callMcpTool(tool, args)
        results.push({ tool, ok: true, text: String(text) })
      } catch (e) {
        results.push({ tool, ok: false, text: String(e?.message || e) })
      }
    }
  } catch (e) {
    results.push({ tool: '(整条)', ok: false, text: String(e?.message || e) })
  }

  const ok = results.length > 0 && results.every((r) => r.ok)
  if (!ok) {
    const failed = results.filter((r) => !r.ok)
    noteTrace({
      kind: 'routine-fail',
      what: `例行失败：${routine.title || routine.id}（${routine.id}）`,
      detail: failed.map((r) => `${r.tool}: ${r.text}`).join(' | '),
      whyNot: '例行按原步骤硬跑，没先确认前提（在不在睡、限没限速、店开没开）',
      result: '天天记失败，该做的事其实没做成，还容易被当成「插件坏了」',
      fix: '跑前先看前提；限速/已醒这类算跳过不算错，真错了才告警',
    })
  }
  const entry = {
    at: startedAt,
    finishedAt: Date.now(),
    id: routine.id,
    title: routine.title || routine.id,
    ok,
    catchUp: Boolean(catchUp),
    manual: Boolean(manual),
    steps: results.map((r) => ({ tool: r.tool, ok: r.ok, text: truncate(r.text, 500) })),
  }

  appendLog(entry)
  recordRun(entry)
  // 轨道联动（2026-12-04 master 定）：每条例行跑完记一笔到 shared/轨道运行.md，轨道页能看到鱼世界走过哪些站。
  try {
    appendTrackRun({
      workspace: WORKSPACE_DIR,
      name: entry.title || entry.id,
      result: ok ? (guarded ? '部分' : '成功') : '失败',
      note: [entry.catchUp ? '补跑' : '', entry.manual ? '手动' : ''].filter(Boolean).join(' '),
      at: entry.finishedAt || Date.now(),
    })
  } catch (e) { silent('index.js', e) }
  try {
    markLastRun(routine.id, Date.now())
  } catch (e) { silent('index.js', e) }
  runningIds.delete(routine.id)

  // 外头的事情打断 / 被挡住（守卫跳过、步骤失败）时，5 分钟后重试，最多 2 次（2026-12-01 master 定）
  // 2026-12-04 修（ISSUES P1-12）：以前 __retried 只挂内存对象、每 tick 重读配置就丢 → 永久失败的例会被
  // 无限重试。改成写进 wake.routineRetries 落盘，成功一次或到 2 次就清。
  if ((!ok || guarded) && !routine.__retried) {
    try {
      const rw = readWake()
      const retries = rw.routineRetries && typeof rw.routineRetries === 'object' ? rw.routineRetries : {}
      const key = `retry:${routine.id}`
      const count = Number(retries[key] || 0)
      if (count < 2) {
        retries[key] = count + 1
        rw.routineRetries = retries
        saveWake(rw)
        const t = setTimeout(() => {
          try {
            void runRoutine(routine, { manual: false, catchUp: false })
          } catch (e) { silent('index.js', e) }
        }, 5 * 60 * 1000)
        if (t && typeof t.unref === 'function') t.unref()
        appendLog({ at: Date.now(), id: routine.id, title: routine.title || routine.id, ok: true, steps: [{ tool: '(重试)', ok: true, text: `5 分钟后重试（第 ${count + 1}/2 次）` }] })
      } else {
        appendLog({ at: Date.now(), id: routine.id, title: routine.title || routine.id, ok: false, steps: [{ tool: '(重试)', ok: false, text: `已重试 ${count} 次仍失败，停手，等下次到点` }] })
      }
    } catch (e) { silent('index.js', e) }
  } else if (ok && !guarded) {
    try {
      const rw = readWake()
      if (rw.routineRetries && rw.routineRetries[`retry:${routine.id}`]) {
        delete rw.routineRetries[`retry:${routine.id}`]
        saveWake(rw)
      }
    } catch (e) { silent('index.js', e) }
  }

  // find-work 后处理（2026-12-01 master 定 A 方案）：没人通知时，自动就近去一家送外卖的店再看单；
  // 手上有单 / 正在做事就跳过，绝不把人从送单路上拽走。
  if (ok && routine.id === 'find-work') {
    try {
      const probe = results.find((r) => r && r.tool === 'world_now' && r.text)
      const txt = String(probe?.text || '')
      const busy = ['手上的外卖', '在做：', '上班中'].some((k) => txt.includes(k))
      if (!busy) {
        const seg = txt.match(/这一带[^：]*：([\s\S]*?)(?:\n|$)/)
        const body = seg ? seg[1] : ''
        const shop = body.split('·').map((x) => x.trim()).find((x) => x.includes('送外卖'))
        const idm = shop ? shop.match(/([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\s*（/) : null
        if (idm && idm[1]) {
          const t = await callMcpTool('world_go', { place: idm[1], by: 'ebike' })
          results.push({ tool: 'world_go', ok: true, text: String(t) })
        }
      }
    } catch (e) { silent('index.js', e) }
  }

  return { ok, entry, message: summarizeEntry(entry) }
}

// ------------------------------------------------------------- 定时循环
/** 某条例行现在是否到点；到点返回应触发的槽位，否则 null。 */
/** "11:00-13:00,17:00-19:00" 这种时段，now 在不在里头（2026-12-01 定） */


// ------------------------------------------------------------- 穿衣巡检
// 2026-12-03 master 定：每小时看一次体感（world_now 不花钱、不叫模型），
// 冷了/热了就把提醒塞进 wake.news，下一轮唤醒由模型决定回家换还是就近加衣。
// 2026-12-04 修（ISSUES P0-1/P1-2/P2-1）：
//   ① 限流字段以前被 wake-config 白名单丢掉 → 每 60 秒跑一次；现在透传后按时跑；
//   ② 去重从「news 里有没有旧穿衣巡检」改成「同一条建议 2 小时内不重推」，避免额度用完时永久卡死；
//   ③ 在家就直接换（摘/加/换一套），不用等模型；在外面只提醒（外面本来也换不了整套）。
function startLoop({ log = () => {} } = {}) {
  let stopped = false
  let ticking = false
  // 限速期间整个 tick 也最多 2 分钟跑一次（2026-12-04 master 定）：
  // 游戏限速是一分钟一次，巡检再按 45 秒/20 分钟原节奏跑就会跟我们自己的调用抢名额。
  let lastLimitedTickAt = 0

  const tick = async (why) => {
    if (stopped || ticking) return
    const tickAt = Date.now()
    // 限速期手动优先（2026-12-04 master 定）：手动调用刚发过，这轮巡检让位；
    // 判断只看限速期内，限速解除后自动恢复原来的节奏。
    if (rateLimitedUntil > tickAt && tickAt - lastExternalCallAt < 60_000) return
    if (rateLimitedUntil > tickAt) {
      if (tickAt - lastLimitedTickAt < 120_000) return
      lastLimitedTickAt = tickAt
    }
    ticking = true
    const now = Date.now()
    try {
      const cfg = ensureConfig()
      for (const routine of cfg.routines) {
        if (stopped) break
        if (!routine.enabled) continue
        const due = dueSlot(routine, now)
        if (due == null) continue
        const last = routine.lastRun ? Date.parse(routine.lastRun) : 0
        if (last && last >= due) continue
        const catchUp = why === 'boot'
        // 2026-11-28 master 定：当天要办的事过了点就算过期，不再补跑、不再告警
        if (now - due > CATCHUP_GRACE_MS) {
          log(`「${routine.title}」（${routine.id}）错过 ${Math.round((now - due) / 60000)} 分钟，过了宽限就跳过`)
          continue
        }
        if (catchUp) log(`补跑「${routine.title}」（${routine.id}）`)
        try {
          await runRoutine(routine, { catchUp })
        } catch (e) {
          log(`跑「${routine.id}」出错：${e?.message || e}`)
        }
      }
    } catch (e) {
      log(`检查例行出错：${e?.message || e}`)
    } finally {
      ticking = false
    }
    // 状态巡检（2026-12-04 master 定：身体 2 小时一次；穿衣只在地方变了才查，地方不动不启用）
    if (!stopped) {
      try {
        await stateCheckTick(now, log, { readWake, saveWake, callMcpTool, workspaceDir: WORKSPACE_DIR })
      } catch (e) {
        log(`状态巡检出错：${e?.message || e}`)
      }
    }
    // 股票巡检（2026-12-03 并入：每交易日 09:40 预演、15:05 收盘对账，只推数据不叫模型）
    if (!stopped) {
      try {
        await stockTick(now, { imDir: WORKSPACE_DIR, readWake, saveWake, log })
      } catch (e) {
        log(`股票巡检出错：${e?.message || e}`)
      }
    }
    // 今日行程表（2026-12-03 并入：每天 21:00 从 today-plan.json 生成一次，写 shared/今日行程.md）
    if (!stopped) {
      try {
        await itineraryTick(now, { imDir: WORKSPACE_DIR, readWake, saveWake, log })
      } catch (e) {
        log(`行程表出错：${e?.message || e}`)
      }
    }
    // 每日总结（2026-12-05 master 定：每天一条总数就够了，22:30 之后推一次）
    if (!stopped) {
      try {
        const wSum = readWake()
        const bjS = new Date(now + 8 * 3600e3)
        const modS = bjS.getUTCHours() * 60 + bjS.getUTCMinutes()
        const dayS = `${bjS.getUTCFullYear()}-${String(bjS.getUTCMonth() + 1).padStart(2, '0')}-${String(bjS.getUTCDate()).padStart(2, '0')}`
        if (modS >= 22 * 60 + 30 && String(wSum.lastDailySummaryDay || '') !== dayS) {
          wSum.lastDailySummaryDay = dayS
          saveWake(wSum)
          const text = reportDailySummary({
            dir: path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', 'state'),
            wake: wSum,
            outboxDir: path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', '.notify-outbox'),
            now,
          })
          bootLog(`每日总结：${text}`)
        }
      } catch (e) {
        log(`每日总结失败：${e?.message || e}`)
      }
    }
    // 衣柜同步（2026-12-03 master 定）：每 6 小时从 profile 刷一次衣服 id，买到新的也记
    if (!stopped) {
      try {
        // 2026-12-04 修（ISSUES P1-9）：这里原来直接用 tick 作用域里不存在的 wake（那是
        // clothesCheckTick 的局部变量），每 tick 抛 ReferenceError 被 catch 吞掉，衣柜从不同步。
        const wWardrobe = readWake()
        const lastWardrobe = Number(wWardrobe.lastWardrobeAt || 0)
        if (now - lastWardrobe > 6 * 3600e3) {
          const prof = String((await callMcpTool('world_profile', {})) || '')
          const r = syncWardrobeFromProfile(WORKSPACE_DIR, prof, now)
          if (r.ok) {
            const w2 = readWake()
            w2.lastWardrobeAt = now
            saveWake(w2)
            log(`衣柜同步：${r.items} 件`)
          }
        }
      } catch (e) {
        log(`衣柜同步失败：${e?.message || e}`)
      }
    }
  }

  // 开机补跑：DSH 重启后错过的槽位，起来几秒内补一次
  const bootTimer = setTimeout(() => tick('boot'), 3_000)
  if (bootTimer && typeof bootTimer.unref === 'function') bootTimer.unref()

  const timer = setInterval(() => tick('interval'), 60_000)
  if (timer && typeof timer.unref === 'function') timer.unref()

  return {
    tick,
    stop() {
      stopped = true
      clearTimeout(bootTimer)
      clearInterval(timer)
    },
  }
}

// ------------------------------------------------------------- 自动唤醒
const wakeCfg = makeWakeConfig({
  WAKE_FILE,
  DEFAULT_WAKE_AT,
  DEFAULT_WAKE_CONFIG,
  WAKE_AT_WINDOW,
  WAKE_KINDS_DEFAULT,
})

const {
  normalizeWakeAtItem,
  normalizeWakeAt,
  dueWakeAt,
  normalizeWakeConfig,
  normalizeWakeFile,
  readWake,
  saveWake,
  ensureWake,
} = wakeCfg

const wakeAgent = makeWakeAgent({ readWake, saveWake, LOG_DIR })
const {
  agentIsSubagent,
  agentIdOf,
  lookupAgent,
  liveAgents,
  subagentsOf,
  pruneRecentAgents,
  touchRecentAgents,
  noteWakeTarget,
  pickWakeTarget,
  resolveWakeAgent,
  appendWakeLog,
  bootLog,
  noteLearnedNow,
} = wakeAgent

const autoJob = makeAutoJob({
  callMcpTool,
  AUTO_CHARGE,
  AUTO_PICKUP,
  ZONE_OF,
  readWake,
  saveWake,
  autoSellStep,
  autoScrapStep,
  funStep,
  harvestChargePoints,
  pickOrderSpot,
  bootLog,
})
const { autoJobCycle } = autoJob


const wakeApi = makeWakeApi({ readKey, KEY_FILES, API_BASE, WAKE_TIMEOUT, McpHttpError })
const { readWatchKey, apiGet, composeWakeText, wakeMessage } = wakeApi


const plannerWake = makePlannerWake({
  clockMinutes,
  readWake,
  saveWake,
  readState,
  planToday,
  readTodayPlan,
  plannerPaths,
  loadPlannerConfig,
  mergePlanWakeAt,
  minToClock,
  plannerStatusLine,
  callMcpTool,
  log: bootLog,
})
const {
  plannerDateKey,
  activePlanBlock,
  planExhausted,
  plannerBusy,
  ensurePlannerPlan,
  plannerClockMin,
  socialWakeItems,
  buildPlannerWakeAt,
  plannerAutoLine,
  PLANNER_REFRESH_MIN,
} = plannerWake

// ------------------------------------------------------------- 钓鱼补甩（autoRecast）
// 2026-12-03 修：这块要在 makeWakeTick 之前解构，否则 runAutoRecast 在 TDZ 里（加载即报 Cannot access before initialization）
const recast = makeRecast({ readConfig, normalizeAutoRecast, callMcpTool, bootLog })
const {
  readAutoRecastConfig,
  isFishingEvent,
  fishingEventKey,
  collectFishingHits,
  stateAllowsRecast,
  looksNoBait,
  autoRecastHealth,
  resetAutoRecastRuntime,
  runAutoRecast,
} = recast

const wakeTickMod = makeWakeTick({
  readWake,
  saveWake,
  ensureWake,
  pickOrderSpot,
  callMcpTool,
  composeWakeText,
  apiGet,
  pickWakeTarget,
  resolveWakeAgent,
  appendWakeLog,
  noteLearnedNow,
  planToday,
  plannerAutoLine,
  bootLog,
  // 2026-12-03 拆分漏接的一批依赖，全在这里补回
  filterFresh,
  capNews,
  backlogHint,
  isTalkEvent,
  pickQuote,
  causeAction,
  causeFor,
  runAutoRecast,
  buildDailyReview,
  dueWakeAt,
  bjDateKey,
  bjShortStamp,
  ensurePlannerPlan,
  buildPlannerWakeAt,
  autoJobCycle,
  subagentsOf,
  agentIdOf,
  touchRecentAgents,
  wakeMessage,
  loadPlannerConfig,
  plannerPaths,
})
const { wakeTick } = wakeTickMod
/** 正数才认，别的一律回退默认值。 */


/**
 * 观看密钥（fwr_ 开头，主人页签发）：只读现状/提醒的接口用。
 * 优先 FW_WATCH_KEY，没有就退回 FW_KEY（老配置兼容）。
 */

/** 12 小时没动静就不再算「记住的唤醒对象」，回落到按最近活跃重新挑。 */

/** 排程刷新兜底间隔（分钟）：今天排的活都走完了才重排，重排最多这么频繁。 */

/** 补甩运行状态：只放进程内存，插件重启就把冷却和计数清掉。 */

/**
 * 一轮判断。返回 { action } 便于自测：
 * disabled / notify-failed / state-failed / asleep / day-limit / gap / quiet / no-target / wake-failed / woke
 */

/** 唤醒循环：每 45 秒一轮，开机 8 秒后先跑一次；出错只记日志。 */
function startWakeLoop({ getAgents = () => null, log = bootLog } = {}) {
  let stopped = false
  let ticking = false
  let tickingAt = 0
  // 连续出错计数（2026-12-03 修：tick 反复抛错没人管，连续 3 次就塞一条告警进唤醒队列）
  let errorStreak = 0

  // 2026-12-03：tick 心跳日志——每次定时器触发都落一行，排查「定时器到底跑没跑」。
  const tickLogPath = path.join(WORKSPACE_DIR, 'state', 'wake-tick.log')
  const tickLog = (msg) => {
    try {
      fs.mkdirSync(path.dirname(tickLogPath), { recursive: true })
      fs.appendFileSync(tickLogPath, `${new Date().toISOString()} ${msg}\n`)
    } catch (e) { silent('index.js', e) }
  }

  const tick = async () => {
    if (stopped) return
    tickLog('tick-start')
    // 2026-12-03：锁超时复位——某一轮卡住（网络/异常）超过 5 分钟就强制放开，
    // 否则一次卡死之后所有唤醒都不会再跑（今天 15:02 之后就是这现象）。
    if (ticking && Date.now() - tickingAt < 5 * 60_000) return
    ticking = true
    tickingAt = Date.now()
    try {
      let agents = null
      try {
        agents = getAgents()
      } catch (e) { silent('index.js', e) }
      const r = await wakeTick({ agents, log })
      errorStreak = 0
      tickLog(`tick-done ${(r && r.action) || 'ok'}`)
    } catch (e) {
      tickLog(`tick-error ${e?.message || e}`)
      log(`自动唤醒出错：${e?.message || e}`)
      errorStreak += 1
      // 连续 3 次出错：塞一条告警进唤醒队列，别再闷着（2026-12-03 修）
      if (errorStreak === 3) {
        try {
          const w = readWake()
          w.news = [...(Array.isArray(w.news) ? w.news : []), `自动唤醒连续 3 次出错：${String(e?.message || e).slice(0, 100)}，需要看一眼`]
          w.lastWakeAt = 0
          saveWake(w)
        } catch (e) { silent('index.js', e) }
      }
    } finally {
      ticking = false
      tickingAt = 0
    }
  }

  // 翻身（重启）后先做一次“进行中任务”检查（2026-12-02 master 定）
  try {
    const w = readWake()
    w.resumeCheckAt = Date.now() + 6_000
    saveWake(w)
  } catch (e) { silent('index.js', e) }
  log('翻身检查：已排队，6 秒后查一次手上有没有没做完的事')

  // 2026-12-03 修：wake 的两个 timer 以前都 unref，翻身后主循环就没再触发过
  // （15:02 之后一条「自动唤醒」都没有，cursor 一直是空）；保活 timer 没 unref 就一直正常。
  // 所以这里也不 unref，让它常驻触发。
  const bootTimer = setTimeout(() => tick(), 8_000)

  const timer = setInterval(tick, WAKE_INTERVAL)

  // 保活动静（2026-12-03 master 定）：每 8 分钟调一次 world_now，纯接口、不叫模型。
  // 游戏说明书：10 分钟没动静判发呆、1 小时判下线，发呆/下线时周围发生的事不记给你。
  // 所以保持 9 分钟内必有一次动静，事不漏；模型唤醒次数不变，不额外花钱。
  // 2026-12-04 master 定：身体检查（饿/生病/精神）从这块拆出去，改成状态巡检 2 小时一次；
  // 这里只负责防发呆 + 闲着时攒「该拍板」提醒，不再读身体、不再推身体提醒。
  // 注意：这个 timer 不能 unref，否则空闲时可能不触发（今天 16:24 还发呆过）。
  const aliveTimer = setInterval(() => {
    if (stopped) return
    try {
      appendLog({ at: Date.now(), id: 'alive', title: '保活动静', ok: true, steps: [{ tool: 'world_now', ok: true, text: '定时一次' }] })
      Promise.resolve(callMcpTool('world_now', {})).then((text) => {
        try {
          const t = String(text || '')
          // 该拍板（2026-12-03 master 定）：闲着/发呆就推一条「定下一步」，让判断也被强推，
          // 不用等模型自己想起来。30 分钟最多推一次，防刷屏。
          const doing = (t.match(/在做：[^\n]*/) || [''])[0]
          const idleNow = /闲着|没事|发呆|空着/.test(doing) || /状态：\s*发呆/.test(t)
          if (idleNow) {
            const w2 = readWake()
            if (!w2.lastBoardAt || Date.now() - Number(w2.lastBoardAt) > 30 * 60_000) {
              if (!Array.isArray(w2.news)) w2.news = []
              const tip2 = '该拍板了：手头空着，定下一步（接单/打工/卖东西/回家）'
              if (!w2.news.includes(tip2)) w2.news.push(tip2)
              w2.lastBoardAt = Date.now()
              saveWake(w2)
              log('保活动静：闲着，已攒「该拍板」提醒')
            }
          }
        } catch (e) { silent('index.js', e) }
      }).catch(() => {})
    } catch (e) { silent('index.js', e) }
  }, 8 * 60_000)

  return {
    tick,
    stop() {
      stopped = true
      clearTimeout(bootTimer)
      clearInterval(timer)
      clearInterval(aliveTimer)
    },
  }
}

/** yuyu_auto action=wake：看/改自动唤醒配置。 */
// 记住的唤醒对象 12 小时有效（2026-11-28 定）：超过就按最近活跃重新挑。
const WAKE_TARGET_TTL_MS = 12 * 3600_000
function wakeStatusMessage(wake, agent) {
  const cfg = wake.config
  const now = Date.now()
  const learnedId = String(wake.learnedAgentId || '')
  const learnedAt = Number(wake.learnedAt) || 0
  const learnedAge = learnedAt && now >= learnedAt ? now - learnedAt : NaN
  const learnedFresh = learnedId && Number.isFinite(learnedAge) && learnedAge <= WAKE_TARGET_TTL_MS
  const learnedText = !learnedId
    ? '还没有（谁用一次 yuyu 工具就记谁）'
    : learnedFresh
      ? `${learnedId}（${Math.max(0, Math.round(learnedAge / 60_000))} 分钟前用过，12 小时内有效）`
      : `${learnedId}（已过期，会按最近活跃重新挑）`
  const lines = [
    `自动唤醒：${cfg.enabled ? '开着' : '关了'}`,
    `- 闲着多久叫：${cfg.idleMin} 分钟`,
    `- 两次至少隔：${cfg.gapMin} 分钟`,
    `- 限时活强叫至少隔：${cfg.urgentGapMin} 分钟（0=不限；仍不受一天上限拦）`,
    `- 一天最多：${cfg.dayMax} 次（今天 ${wake.dayCount} 次）`,
    `- 相关通知：${cfg.kinds.join(' / ')}`,
    `- 到点叫：${cfg.wakeAt.length ? cfg.wakeAt.map((x) => `${x.at} ${x.text}`).join('｜') : '没设（不按到点叫）'}`,
    `- 配置里指定的会话：${cfg.target || '没指定（按记住的对象 / 最近活跃挑）'}`,
    `- 记住的唤醒对象：${learnedText}`,
    `- 这次会叫：${agent ? agentIdOf(agent) || '（这个会话没有 id）' : '挑不出来（宁可不叫）'}`,
    `- 游标：${wake.cursor || '（还没拉过）'}`,
    `- 上次唤醒：${wake.lastWakeAt ? `${bjShortStamp(wake.lastWakeAt)}（${wake.lastWakeReason || '原因没记'}）` : '还没叫过'}`,
    `- 攒着的通知：${wake.news.length} 条`,
    '',
    `配置文件：${WAKE_FILE}`,
    '（子代理会话不会当唤醒对象；鱼世界状态全局共享一份，不按会话分。）',
  ]
  return lines.join('\n')
}

function applyWakeConfig(wake, args) {
  const cfg = wake.config
  let dirty = false
  if (typeof args.enabled === 'boolean' && args.enabled !== cfg.enabled) {
    cfg.enabled = args.enabled
    dirty = true
  }
  for (const field of ['idleMin', 'gapMin', 'dayMax']) {
    if (args[field] == null) continue
    const n = Number(args[field])
    if (!Number.isFinite(n) || n <= 0) {
      return { message: `${field} 要正数，收到：${args[field]}` }
    }
    if (n !== cfg[field]) {
      cfg[field] = n
      dirty = true
    }
  }
  if (args.target !== undefined) {
    const t = String(args.target == null ? '' : args.target).trim()
    if (t !== cfg.target) {
      cfg.target = t
      dirty = true
    }
  }
  if (args.kinds !== undefined) {
    const kinds = Array.isArray(args.kinds)
      ? args.kinds.map((k) => String(k || '').trim()).filter(Boolean)
      : []
    if (!kinds.length) return { message: 'kinds 要给非空数组，比如 ["talk","message"]。' }
    cfg.kinds = kinds
    dirty = true
  }
  if (args.wakeAt !== undefined) {
    if (!Array.isArray(args.wakeAt)) {
      return { message: 'wakeAt 要给数组，比如 ["07:30=到早饭点了，找地方吃点","12:00=中午了，吃饭"]；清空给 []。' }
    }
    const list = normalizeWakeAt(args.wakeAt)
    if (list.length !== args.wakeAt.length) {
      const bad = args.wakeAt.filter((x) => !normalizeWakeAtItem(x))
      return {
        message: `wakeAt 认不出这些：${bad.map((x) => JSON.stringify(x)).join(' / ')}；要 "HH:MM=说的话"。`,
      }
    }
    cfg.wakeAt = list
    dirty = true
  }
  if (dirty) saveWake(wake)
  return { dirty }
}

// ------------------------------------------------------------- 系统提示
const renderRecentRuns = makeRecentRunsPrompt({ readState })

// ------------------------------------------------------------- 工具定义



function normalizeSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) return []
  return rawSteps
    .map((s) => {
      if (!s || typeof s !== 'object') return null
      const tool = String(s.tool || '').trim()
      if (!tool) return null
      const args = s.args && typeof s.args === 'object' && !Array.isArray(s.args) ? s.args : {}
      return { tool, args }
    })
    .filter(Boolean)
}

function autoListMessage() {
  const cfg = ensureConfig()
  if (!cfg.routines.length) {
    return `还没有例行。配置文件：${CONFIG_FILE}`
  }
  const state = readState()
  const now = Date.now()
  const lines = [`例行（${cfg.routines.length} 条）　配置：${CONFIG_FILE}`, '']
  for (const r of cfg.routines) {
    const last = [...state.lastRuns].reverse().find((e) => e && e.id === r.id)
    const lastText = last
      ? `上次 ${bjShortStamp(Number(last.at))} ${last.ok ? '成功' : '有失败'}`
      : '还没跑过'
    const when = r.at ? `每天 ${r.at}` : r.every != null ? `每 ${r.every} 小时` : '未配置时间'
    lines.push(`- [${r.enabled ? '启用' : '停用'}] ${r.id} ${r.title}｜${when}｜下次 ${describeNext(r, now)}｜${lastText}`)
  }
  try {
    lines.push(`- ${plannerAutoLine(now)}`)
  } catch (e) { silent('index.js', e) }
  return lines.join('\n')
}

function slugId(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

async function handleAuto(input, context = {}) {
  const action = String(input.action || '')

  if (action === 'list') return { message: autoListMessage() }

  // 拼接可选轨道（2026-12-04 master 定）：只固定地点、不固定路径；list 看站，compose 按现在拼顺序
  if (action === 'track') {
    const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    const op = String(args.op || 'list')
    const blocks = loadBlocks(path.join(YUYU_DIR, 'track-blocks.json'))
    if (op === 'compose') {
      const nowMin = toMin(bjClock(Date.now()))
      const done = Array.isArray(args.doneToday) ? args.doneToday : []
      return { message: formatComposed(composeBlocks(blocks, { nowMin, doneToday: done }), { nowMin }) }
    }
    if (op === 'next') {
      const nowMin = toMin(bjClock(Date.now()))
      const from = String(args.from || 'eat')
      return { message: formatNext(nextChoices(blocks, { from, nowMin })) }
    }
    if (op === 'pick') {
      const nowMin = toMin(bjClock(Date.now()))
      const kind = String(args.kind || 'eat')
      return { message: formatPick(pickKind(blocks, { kind, nowMin }), { kind }) }
    }
    return { message: formatBlocks(blocks) }
  }

  if (action === 'wake') {
    const wake = ensureWake()
    const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    if (args.target === 'self') {
      const selfId = context?.agent?.id
      if (!selfId) return { message: '认不出当前会话，改填会话 id 吧。' }
      args.target = selfId
    }
    const applied = applyWakeConfig(wake, args)
    if (applied.message) return { message: applied.message }
    const fresh = readWake()
    const resolved = resolveWakeAgent(context?.agents, fresh.config.target, fresh) || context?.agent || null
    return { message: (applied.dirty ? '已改。\n\n' : '') + wakeStatusMessage(fresh, resolved) }
  }

  if (action === 'add') {
    const cfg = ensureConfig()
    const title = String(input.title || '').trim()
    const rawId = String(input.id || '').trim()
    let id = slugId(rawId || title || `r-${Date.now().toString(36)}`)
    if (!id) id = `r-${Date.now().toString(36)}`
    if (cfg.routines.some((r) => r.id === id)) {
      return { message: `已经有 id=${id} 的例行，先 remove 再 add。` }
    }
    const at = input.at ? String(input.at).trim() : ''
    const every = input.every != null && String(input.every).trim() ? String(input.every).trim() : ''
    if (at && !parseAt(at)) return { message: `at 格式不对：${at}，要 "08:30" 这种。` }
    if (every) {
      const n = Number(every)
      if (!Number.isFinite(n) || n <= 0 || n > 168) return { message: `every 不对：${every}，要 0~168 之间的小时数。` }
    }
    if (!at && !every) return { message: 'at 和 every 至少给一个。' }
    const steps = normalizeSteps(input.steps)
    if (!steps.length) return { message: 'steps 不能为空，每项要有 tool（如 {"tool":"world_now"}）。' }

    const routine = {
      id,
      title: title || id,
      steps,
      enabled: input.enabled !== false,
      lastRun: null,
    }
    if (at) routine.at = at
    if (every) routine.every = String(Number(every))
    cfg.routines.push(routine)
    saveConfig(cfg)
    return { message: `已加例行 ${id}（${routine.title}），下次 ${describeNext(routine)}` }
  }

  if (action === 'remove') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'remove 需要 id。' }
    const cfg = ensureConfig()
    const before = cfg.routines.length
    cfg.routines = cfg.routines.filter((r) => r.id !== id)
    if (cfg.routines.length === before) return { message: `没有 id=${id} 的例行。` }
    saveConfig(cfg)
    return { message: `已删除例行 ${id}` }
  }

  if (action === 'toggle') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'toggle 需要 id。' }
    const cfg = ensureConfig()
    const routine = cfg.routines.find((r) => r.id === id)
    if (!routine) return { message: `没有 id=${id} 的例行。` }
    routine.enabled = typeof input.enabled === 'boolean' ? input.enabled : !routine.enabled
    saveConfig(cfg)
    return { message: `例行 ${id} 已${routine.enabled ? '启用' : '停用'}，下次 ${describeNext(routine)}` }
  }

  if (action === 'run') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'run 需要 id。' }
    const cfg = ensureConfig()
    const routine = cfg.routines.find((r) => r.id === id)
    if (!routine) return { message: `没有 id=${id} 的例行。` }
    const result = await runRoutine(routine, { manual: true })
    const detail = result.entry
      ? result.entry.steps.map((s) => `- ${s.tool} ${s.ok ? '成功' : '失败'}：${truncate(s.text, 300)}`).join('\n')
      : ''
    return {
      message: `手动跑「${routine.title}」（${id}）：${result.ok ? '成功' : '有失败步骤'}\n${detail}`,
    }
  }

  return { message: `未知 action：${action}（list / add / remove / toggle / run / wake）` }
}

// ------------------------------------------------------------- 插件入口
export function apply(ctx) {
  // 自动唤醒要 agent 句柄；没这个服务的 profile 就不启唤醒，别的照旧
  let agentsService = null
  ctx.inject(['agents'], (agentsCtx) => {
    agentsService = agentsCtx.get('agents')
    if (!agentsService) return
    agentsCtx.effect(() => {
      const task = startWakeLoop({ getAgents: () => agentsService, log: bootLog })
      return () => task.stop()
    }, 'dsh-yuyu-world: wake loop')
  })

  // ------------------------------------------------------- system prompt
  // 2026-12-02：拆成两段。规则（YUYU_RULES）稳定，留原 section；
  // 「插件自动执行过的」每几分钟加一条，挪到 order 靠后的独立 section，
  // 变了只影响尾巴，前面那一大段前缀缓存还能命中。
  ctx.inject(['systemPrompt'], (promptCtx) => {
    const prompt = promptCtx.get('systemPrompt')
    if (!prompt) return
    promptCtx.effect(
      () => prompt.section({ name: SECTION_NAME, order: SECTION_ORDER, text: (context) => {
        recordHeartbeat('yuyu-world')
        // 2026-12-05 master 定：鱼世界规则只注入鱼世界唤醒会话；普通会话不注入，省 token。
        // 工具照常注册，主对话要用 yuyu 工具时仍可调，只是不再背那 41 条规则。
        if (!isYuyuWakeSession(context?.agent?.session)) return ''
        // 聊天时游戏发呆兜底（2026-12-03）：超过 10 分钟没发过游戏动作，就在规则末尾提醒
        let extra = ''
        try {
          const w = readWake()
          const at = Number(w.lastActionAt || 0)
          if (at > 0) {
            const mins = Math.round((Date.now() - at) / 60000)
            if (mins >= 10) extra = `\n\n【提醒】游戏里已经 ${mins} 分钟没发动作了，先看一眼 world_now，动一步，别挂着发呆（2026-12-03 定）。`
          }
        } catch (e) { silent('index.js', e) }
        // 2026-12-05 master 定：按当前事件注入，不整块塞
        // 事件来源：wake.json 的 scene 数组；没有就按「跑单」默认（最常用）
        let events = ['跑单']
        try {
          const w = readWake()
          if (Array.isArray(w.scene) && w.scene.length) events = w.scene.slice(0, 3)
        } catch (e) { silent('index.js', e) }
        return buildRulesFor(events) + extra
      } }),
      'dsh-yuyu-world: rules',
    )
    promptCtx.effect(
      () =>
        prompt.section({
          name: 'yuyu-runs',
          order: SECTION_ORDER + 120,
          text: (context) => {
            // 2026-12-05 master 定：主对话不注入鱼世界状态（规则那段早就跳过，这里补上）
            if (!isYuyuWakeSession(context?.agent?.session)) return ''
            try {
              return renderRecentRuns()
            } catch {
              return ''
            }
          },
        }),
      'dsh-yuyu-world: auto runs',
    )
  })

  // ------------------------------------------------------- 插件内定时器
  ctx.effect(() => {
    const task = startLoop({ log: bootLog })
    return () => task.stop()
  }, 'dsh-yuyu-world: routine loop')

  // --------------------------------------------------------------- tool
  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools')
    if (!tools) return

    const definition = {
      name: 'yuyu',
      description:
        '【yuyu-world·鱼世界】 鱼世界（yuyuworld.app）：看状态、去某地、做事、说话、找地方、看资料和朋友、喂食、更新状态、看玩法说明、出复盘。action=now|go|do|say|find|profile|friends|feed|update|guide|journal|history|raw。',
      parameters: YUYU_PARAMETERS,
      output: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: true,
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      execute: async (rawArgs, execution) => {
        lastExternalCallAt = Date.now()
        const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const action = String(input.action || '').trim()
        // 审计（2026-12-04 master 定）：会话手动发的也算一条，标 src=session
        auditCall({ tool: `yuyu:${action || 'yuyu'}`, args: input.args || {}, src: 'session' })
        noteWakeTarget(execution?.agent)
        try {
          if (action === 'journal') {
            const a = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
            const rawDate = String(a.date || '昨天').trim()
            // history 里今天显示 HH:MM（today）、昨天显示「昨天」、更早显示 MM-DD。
            // 「前天」换算成具体 MM-DD；北京时间按 UTC+8 偏移算。
            const bj = new Date(Date.now() + 8 * 3600e3)
            const mmdd = (offsetDays) => {
              const d = new Date(bj.getTime() - offsetDays * 86400e3)
              return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
            }
            const targetDayTag = rawDate === '昨天' ? '昨天' : rawDate === '前天' ? mmdd(2) : rawDate
            const dayRows = await fetchDay({ callMcpTool, targetDayTag })
            if (!dayRows.length) return { message: `没翻到「${rawDate}」的记录。` }
            const events = parseDay(dayRows)
            const table = buildTable(events)
            const md = renderMarkdown({
              dateLabel: rawDate,
              note: '数据取自 world_history，时间照回执抄，没估。',
              rows: table.rows,
              summary: table.summary,
            })
            let fileLine = ''
            if (a.save !== false) {
              try {
                const file = saveJournal(WORKSPACE_DIR, md)
                fileLine = `\n\n（已写入 ${file}）`
              } catch (e) {
                fileLine = `\n\n（写文件失败：${e?.message || e}，只回表）`
              }
            }
            return { message: md + fileLine }
          }
          let tool = ''
          if (action === 'raw') {
            tool = String(input.tool || '').trim()
            if (!tool) return { message: 'action=raw 需要 tool（MCP 工具名，例如 world_now）。' }
          } else {
            tool = ACTION_MAP[action] || ''
            if (!tool) {
              return {
                message: `未知 action：${action || '(空)'}。可用：${Object.keys(ACTION_MAP).join(' / ')} / raw`,
              }
            }
          }
          const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
          const text = await callMcpTool(tool, args)
          // 出门清单（2026-12-03 master 定）：去海边/山上/水边先提醒带厚的，省得来回跑
          if (tool === 'world_go' && /出发：|改主意了/.test(String(text || ''))) {
            const dest = String(args.place || '')
            if (/beach|sea|light|海|堤|山|登山|lighthouse|lw-gate|湾/i.test(dest)) {
              return {
                message:
                  String(text) +
                  '\n\n出门清单：海边/山上风大、比城里冷一档；先确认棉服、围巾、手套带齐（家里有就 world_do carry- 放包里带上），别到了再往回跑。',
              }
            }
          }
          return { message: text }
        } catch (e) {
          return { message: `鱼的世界调用失败：${e?.message || e}` }
        }
      },
    }

    const autoDefinition = {
      name: 'yuyu_auto',
      description:
        '【yuyu-world·鱼世界】 管理鱼世界的插件内定时例行（不依赖 DSH 的 schedule，DSH 活着就自己跑，重启会补跑一次）。' +
        'action=list 看例行、下次触发和上次结果；add 新增（id/title/at|every/steps/enabled）；' +
        'remove 删除；toggle 启停；run 立即手动跑一条验证；wake 看或改自动唤醒（args 里 enabled/idleMin/gapMin/dayMax/target）。',
      parameters: AUTO_PARAMETERS,
      output: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: true,
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      execute: async (rawArgs, execution) => {
        lastExternalCallAt = Date.now()
        const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        noteWakeTarget(execution?.agent)
        try {
          return await handleAuto(input, { agent: execution?.agent, agents: agentsService })
        } catch (e) {
          return { message: `例行操作失败：${e?.message || e}` }
        }
      },
    }

    toolsCtx.effect(() => tools.register(definition), 'dsh-yuyu-world: yuyu tool')
    toolsCtx.effect(() => tools.register(autoDefinition), 'dsh-yuyu-world: yuyu_auto tool')

    // 三道闸（2026-12-04 master 定）：凭记忆的活先跑闸——指代 / 例行状态 / 定时校验
    const guardDefinition = {
      name: 'guard',
      description:
        '【guard·三道闸（鱼世界插件）】 防止凭记忆答话/报状态/拼时间。action=ref q="带指代词的原句"：捞最近对话（对不上就问「你是指哪件」）；action=routine：照 schedule.json/wake.json 念例行状态、叫醒额度、限速到几点；action=time spec="08:30"|"every 3"：校验定时并算下次触发（cron/周几直接拒绝）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['ref', 'routine', 'time'], description: 'ref / routine / time' },
          q: { type: 'string', description: 'ref 用：带「上次/之前/刚才/那个」的原句' },
          spec: { type: 'string', description: 'time 用：HH:MM 或 every N' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      execute: async (args) => {
        const action = args?.action
        try {
          if (action === 'ref') return { action, ...refRecall(args?.q) }
          if (action === 'routine') return { action, text: routineStatus() }
          if (action === 'time') return { action, ...timeValidate(args?.spec) }
          return { action, ok: false, text: '不认识的 action：ref / routine / time' }
        } catch (err) {
          return { action, ok: false, text: '闸出错：' + (err && err.message ? err.message : err) }
        }
      },
    }
    toolsCtx.effect(() => tools.register(guardDefinition), 'dsh-yuyu-world: guard tool')
  })

  // 首次加载先把配置和日志目录建好，别等定时器第一次 tick
  try {
    ensureConfig()
  } catch (e) { silent('index.js', e) }
  try {
    ensureWake()
  } catch (e) { silent('index.js', e) }
}

/**
 * 插件自检：配置读得出来、例行状态可读、今天的计划排得出来。
 * 只读，不联网、不发唤醒，插件健康面板可以直接调。
 */
export function health() {
  const checks = []
  try {
    const cfg = ensureConfig()
    checks.push({
      name: 'routines',
      ok: true,
      detail: `${cfg.routines.filter((r) => r && r.enabled).length}/${cfg.routines.length} 条例行启用`,
    })
  } catch (e) {
    checks.push({ name: 'routines', ok: false, detail: String(e?.message || e) })
  }
  try {
    const wake = readWake()
    checks.push({ name: 'wake', ok: true, detail: wake.config?.enabled ? '自动唤醒开着' : '自动唤醒关着' })
  } catch (e) {
    checks.push({ name: 'wake', ok: false, detail: String(e?.message || e) })
  }
  try {
    const h = plannerHealth({})
    const detail = String(h?.detail || '')
    checks.push({ name: 'planner', ok: !!h?.ok || /还没有计划/.test(detail), detail })
  } catch (e) {
    checks.push({ name: 'planner', ok: false, detail: String(e?.message || e) })
  }
  try {
    checks.push(autoRecastHealth())
  } catch (e) {
    checks.push({ name: 'autoRecast', ok: false, detail: String(e?.message || e) })
  }
  return { ok: checks.every((c) => c.ok), checks }
}

// 自测用（不参与运行时）
export const _internals = {
  callMcpTool,
  readKey,
  parseMcpBody,
  ensureConfig,
  readConfig,
  saveConfig,
  runRoutine,
  startLoop,
  dueSlot,
  atSlot,
  everySlotLatest,
  renderRecentRuns,
  handleAuto,
  autoListMessage,
  apiGet,
  wakeTick,
  startWakeLoop,
  readWake,
  saveWake,
  ensureWake,
  composeWakeText,
  wakeMessage,
  resolveWakeAgent,
  pickWakeTarget,
  noteWakeTarget,
  agentIsSubagent,
  agentIdOf,
  lookupAgent,
  liveAgents,
  pruneRecentAgents,
  normalizeWakeConfig,
  normalizeWakeFile,
  normalizeWakeAt,
  normalizeWakeAtItem,
  dueWakeAt,
  applyWakeConfig,
  wakeStatusMessage,
  WAKE_FILE,
  KEY_FILES,
  WORKSPACE_DIR,
  YUYU_DIR,
  DEFAULT_WAKE_CONFIG,
  DEFAULT_WAKE_AT,
  CONFIG_FILE,
  LOG_DIR,
  health,
  planToday,
  mergePlanWakeAt,
  ensurePlannerPlan,
  buildPlannerWakeAt,
  socialWakeItems,
  plannerAutoLine,
  PLANNER_REFRESH_MIN,
  DEFAULT_AUTO_RECAST,
  normalizeAutoRecast,
  isFishingEvent,
  collectFishingHits,
  stateAllowsRecast,
  looksNoBait,
  runAutoRecast,
  autoRecastHealth,
  resetAutoRecastRuntime,
}
