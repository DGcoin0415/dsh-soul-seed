/**
 * dsh-yuyu-world — Host half.
 *
 * 1) 把「鱼的世界」（yuyuworld.com）的 MCP 接口包成 yuyu 原生工具（纯 node fetch）。
 * 2) 自带插件内定时例行（yuyu_auto）：不依赖 DSH 的 schedule 定时任务，
 *    每 60 秒检查一次，按北京时间判断到点 / 开机补跑，结果写日志。
 * 3) 最近 24 小时跑过的例行给模型一个 systemPrompt 摘要。
 *
 * 加载顺序用 ctx.inject，不用 ctx.get：插件行可能在 tools / systemPrompt 服务之前被应用。
 */
import { silent } from './lib/silent.mjs'
import { nowPageKey, normalizeSteps, slugId } from './lib/text-helpers.mjs'
import { createMemoryLine } from './lib/memory-line.mjs'
import { createGates } from './lib/gates.mjs'
import { createPendingConditions } from './lib/pending-conditions.mjs'
import { createWorldQueue } from './lib/world-queue.mjs'
import { checkPrecondition, readWorldSnapshot } from './lib/precondition.mjs'
import { createHandleAuto } from './lib/tool-dispatch.mjs'
import { createMcpCall } from './lib/mcp-call.mjs'
import { rememberPlaceIds } from './lib/place-ids.mjs'
import { makePlaceActions } from './lib/place-actions.mjs'
import { auditCall } from './lib/audit.mjs'
import fs from 'node:fs'
import { runScriptStep } from './lib/run-script.mjs'
import { runMarketStep } from './lib/market.mjs'


import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'
import { planToday, readTodayPlan, mergePlanWakeAt, plannerPaths, plannerHealth, clockMinutes, loadPlannerConfig, minToClock, plannerStatusLine } from './planner.js'
import { fetchDay, parseDay, buildTable, renderMarkdown, saveJournal, itineraryTick, buildDailyReview } from './lib/days.mjs'
import { causeFor, causeAction, causeEdgeFrom } from './lib/causes.mjs'
import { filterFresh, capNews, backlogHint, NEWS_MAX } from './lib/wake-policy.mjs'
import { FISHING_KEYWORDS, isFishingText, hasFreshFish, makeAutoSell } from './lib/fishing.mjs'
import { reportDayFishing, countFishInProfile } from './lib/fish-report.mjs'
import { reportDailySummary } from './lib/daily-summary.mjs'
import { stockTick } from './lib/stock.mjs'
import { guardCall } from './lib/guard.mjs'
import { dressForOutside } from './lib/act.mjs'
import { ONCE_A_DAY, isOnceDone } from './lib/once-done.mjs'
import { syncWardrobeFromProfile, addWardrobeItem, pickOutfit } from './lib/wardrobe.mjs'
import { parseShopItems, mergeShopItems } from './lib/shop.mjs'
import { syncGearFromNow } from './lib/gear.mjs'
import { parseForecast, saveForecast } from './lib/weather.mjs'
import { bjParts, bjDateKey, bjClock, bjStamp, bjShortStamp, bjTodayStart, parseAt, atSlot, everySlotLatest, truncate, atomicWriteJson, readJson } from './lib/time.mjs'
import { makeInventory } from './lib/inventory.mjs'
import { busyBlock } from './lib/inprogress.mjs'
import { nextStep } from './lib/next-step.mjs'
// 成功流程库（2026-12-10 master 定，待修 4）：每天把 verified 流程渲染成 md，夜间提炼/备份能读到
import { listFlows, renderFlow } from './lib/cookbook.mjs'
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
import { YUYU_RULES_COMPACT } from './lib/rules-compact.mjs'
// 鱼世界基本注入（2026-12-09 master 定）：查记忆/因果、记账、工具在哪，固定一页
import { YUYU_BASIC_INJECT } from './lib/basic-inject.mjs'
// 2026-12-15 master 定：大目标 + 摘要注入（方案 1，开关 shared/.yuyu-brief.json）
import { readGoal, goalBlock, briefOn } from './lib/goal-brief.mjs'
// 鱼世界注入闸（2026-12-09 master 定）：出图说明/斗图规则这些无关段，到鱼世界会话就摘掉
import { installInjectGate } from './lib/inject-gate.mjs'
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
import { setOwnerWakeController } from './lib/owner-wake.mjs'
import { checkOwner, writeOwner, readOwner, shortId, MUTATING_ACTIONS } from './lib/game-lock.mjs'
import { makeWakeApi } from './lib/wake-api.mjs'
import { makePlannerWake } from './lib/planner-wake.mjs'
import { makeTravel } from './lib/travel.mjs'
import { makeAutoJob } from './lib/auto-job.mjs'
import { makeWakeTick } from './lib/wake-tick.mjs'
import { applyEventToStats, remaining as dayStatsRemaining, loadStats } from './lib/day-stats.mjs'
// 2026-12-11 master 定：每天一份大致日程（外卖 6 单 > 零工 4 班 > 其余随便），每轮注入带着
import { ensureDayPlan, dayPlanLine } from './lib/day-plan.mjs'
import { scratchAllowed, scratchRecord } from './lib/scratch-limit.mjs'
import { parseBattery, recordBattery, batteryLine, minutesLeft } from './lib/battery.mjs'
// 2026-12-09 master 定：master 发的目的地不许被插件拉走——会话命令标来源
import { asSession, isSession } from './lib/cmd-origin.mjs'

export const name = 'dsh-yuyu-world'

// ------------------------------------------------------------------ 常量
const MCP_URL = 'https://api.yuyuworld.com/v1/mcp'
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
const pendingConds = createPendingConditions({
  stateFile: path.join(WORKSPACE_DIR, 'state', 'pending.json'),
  log: (...a) => bootLog(...a),
  silent,
  readWake: (...a) => readWake(...a),
  saveWake: (...a) => saveWake(...a),
  enqueueWorldCall: (...a) => enqueueWorldCall(...a),
  noteTrace,
})
const { loadPending, persistPending, missingCondition, bikeMismatch, baitLeftNum, eatPortionBlock, suspendUntilCondition, flushPendingConditions } = pendingConds

const gates = createGates({ log: (...a) => bootLog(...a), silent, truncate, readWake: (...a) => readWake(...a), saveWake: (...a) => saveWake(...a) })
const { noteRateLimit, rateLimitError, limitedGuard, formatSig, noteFormatStop, formatStops } = gates

const writeWorldMemoryLine = createMemoryLine({ workspaceDir: WORKSPACE_DIR, silent })

// 2026-12-07 注入压缩（默认跟开关走）：shared/.yuyu-compact.json 里 enabled=true 时，
// 规则段改用 rules-compact.mjs 的一行要点版，全文在 shared/资料/细节库-鱼世界.md（Y 编号查）。
function compactRulesOn() {
  try {
    const f = path.join(WORKSPACE_DIR, 'shared', '.yuyu-compact.json')
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')).enabled === true
  } catch {
    return false
  }
}
const KEY_FILES = (() => {
  const files = []
  const explicit = String(process.env.DSH_YUYU_FW_ENV || '').trim()
  if (explicit) files.push(path.resolve(explicit))
  files.push(path.join(WORKSPACE_DIR, 'fw.env'))
  return files
})()

// 自动唤醒：轮询 /v1/notify + /v1/state，判断该不该 agent.followup 叫醒会话
const API_BASE = 'https://api.yuyuworld.com'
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
  // 2026-12-09 master 定：睡觉时段静音——默认 23:00–07:30，人在睡就一条都不叫，
  // 夜里攒的消息早上普通唤醒带出来。起因：01:51 人睡着还被「记忆因果→扣钱」当限时活叫醒。
  quietEnabled: true,
  quietStart: '23:00',
  quietEnd: '07:30',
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
  // 2026-12-06 master 定：每竿等 5 分钟，补甩间隔给到 6 分钟——原来是 30 秒，
  // 空竿通知一来半分钟就又甩，看着像一两分钟一竿，鱼根本没机会咬。
  minGapMs: 6 * 60_000,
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
let cachedKeyStamp = ''

function readKey() {
  if (process.env.FW_KEY && String(process.env.FW_KEY).trim()) {
    return String(process.env.FW_KEY).trim()
  }
  for (const file of KEY_FILES) {
    try {
      if (!fs.existsSync(file)) continue
      // 2026-12-16：fw.env 改了密钥不用重启，看 mtime/大小变了就重读
      const st = fs.statSync(file)
      const stamp = `${file}:${st.mtimeMs}:${st.size}`
      if (cachedKey && cachedKeyStamp === stamp) return cachedKey
      const text = fs.readFileSync(file, 'utf8')
      const m = /(?:^|\n)\s*FW_KEY\s*=\s*(.+?)\s*(?:\r?\n|$)/.exec(text)
      const val = m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
      if (val) {
        cachedKey = val
        cachedKeyStamp = stamp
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
  // 2026-12-06 master 定（别卡在出错那一步）：动作被游戏拒了就立刻把会话叫醒一次，
  // 附上错误摘要，让人当场换条路；不然要干等到下一次闲叫（9–12 分钟）才发现。
  try {
    if (/失败|E_RULE|被拒|做不了|没有这个动作/.test(t) && !/成功/.test(t)) {
      const w = readWake()
      const brief = String(t).replace(/\s+/g, ' ').slice(0, 60)
      if (!Array.isArray(w.news)) w.news = []
      if (!w.news.some((n) => String(n).includes(brief))) w.news.push(`【动作没成】${brief}——换个做法，别停在这`)
      w.lastWakeAt = 0
      saveWake(w)
    }
  } catch {}
  try {
    const w = readWake()
    // 2026-12-06 master 定：记「上次真动作」的时间。保活每 8 分钟拉一次 world_now 会把
    // 旧的 idle 计时刷掉，兜底永远到不了 8 分钟——所以单记一个动作时间。
    if (LEDGER_TOOLS.has(toolName) && !/失败|E_RULE|被拒|做不了/.test(t)) {
      w.lastActAt = Date.now()
      // 2026-12-06 master 定：刮刮乐买了就记一张，额度（一周三天、一天 3 张）靠这个数
      try {
        const sid = String((args && (args.id || args.action)) || '')
        if (toolName === 'world_do' && /^scratch-/.test(sid)) scratchRecord(1)
        // 2026-12-06：报纸买了就记一份，一天只能一份
              } catch {}
    }
    // 2026-12-06 master 定：记「刚出发」时间，穿衣巡检 3 分钟内不再发穿脱（路上会让它白试）
    if (toolName === 'world_go') w.lastGoAt = Date.now()
    // 2026-12-06 修（车行卡住那次）：world_go 被「你已经在去…的路上了」拒掉时，
    // 世界上其实还在走并且给了到点时间；把那个到点写成 lastArriveAt，到站补动作才能在到点后接上。
    try {
      if (toolName === 'world_go') {
        const mEta = String(t).match(/已经在去[^）)]*?[（(][^）)]*?(\d{1,2}):(\d{2})\s*到/)
        if (mEta) {
          const bj = new Date(Date.now() + 8 * 3600e3)
          bj.setUTCHours(Number(mEta[1]), Number(mEta[2]), 0, 0)
          let eta = bj.getTime() - 8 * 3600e3
          if (eta < Date.now() - 60_000) eta += 24 * 3600e3
          w.lastArriveAt = Math.min(eta, Date.now())
          saveWake(w)
          // 2026-12-13 master 定（按世界回执的时间叫醒）：回执写了「HH:MM 到」，
          // 就按这个点排一次唤醒，别一律等 3 分钟——早到了白等、晚到了错过。
          const delay = eta - Date.now()
          if (delay > 30_000 && delay < 20 * 60_000) {
            // 2026-12-13 master 定：往后延 20 秒错开周期拍——tick 有重入锁（跑着就直接 return），
            // 正好撞上会把这拍吞掉，错开 20 秒稳落空档。
            try { if (arrivalTickHook) arrivalTickHook(delay + 20_000) } catch {}
          }
        }
      }
    } catch {}
    // 2026-12-06 修：到站判定别只认「到了/到达」——今天车行那次回执写的是「你在：车行」，
    // lastArriveAt 一直是 0，补动作那段一次都没触发（日志里零条「到站补动作」）。
    if (toolName === 'world_go' && (/到了|到达/.test(t) || (/你在：/.test(t) && !/路上/.test(t)))) {
      w.lastArriveAt = Date.now()
      saveWake(w)
      // 2026-12-06 master 定：到站后 3 分钟排一次唤醒，保证「到站补动作」一定跑到
      // （光等定时器会像今天 14:28–14:38 那样一段都没人管）。
      try { if (arrivalTickHook) arrivalTickHook(3 * 60_000) } catch {}
    } else if (toolName === 'world_do' && w.lastArriveAt) { w.lastArriveAt = 0; saveWake(w) }
    else saveWake(w)
  } catch {}
}

/** 到站后补一次唤醒的钩子（参数是延迟毫秒，默认 3 分钟）；真正实现挂在定时器那段（tick 定义之后）。 */
let arrivalTickHook = null

/** 出门穿衣防递归：dressForOutside 里只发 world_update，不会再撞到这个口子。 */
let dressingForOutside = false
// 2026-12-05 master 定：执行链防递归（取车时又会发 world_go/world_find，别再套一层）
let fetchingBike = false

/** 听到有用信息记一行到 shared/记忆/鱼世界.md（2026-12-04 master 定）：价格、营业时间、规矩这类。同一条不重复记。 */
// 2026-12-04 修（ISSUES P0-3）：游戏限速（E_RATE）以前完全没处理，撞上就每 45 秒/5 分钟硬重试，
// 越重试解除越晚。统一记一个「限速到 ms」，到期前所有调用快速失败：不发请求、不清 session。
// 2026-12-04 master 定（改法）：限速期间不再就地拒命令——一律进 pumpWorldQueue 按顺序排：
// 每分钟一条、前一条回执回来才发下一条。以前这里 limitedGuard 直接 throw，被拒的命令
// 根本进不了队，看着就像「没有自动往后排」。
// 限速期的白名单（只放打工/吃饭/看状态）也一并撤了：全都按到达顺序排队，谁在前谁先发。
const LIMITED_ALLOW_TOOLS = new Set([])
// 2026-12-04 master 定：命令一次不对就别再试（格式/规则错），先查说明书或问人。
// 同一个道理放到参数上：游戏报错点名的字段没有，就别原样再发；没有对象（人/物）就别发。
const REQUIRED_ARGS = {
  world_say: [['fish', '对谁说（fish 写「名字#编号」；不知道是谁就别发，别瞎猜）']],
  world_friends: [['action', 'action（list，或不填默认 list）']],
  world_go: [['place', 'place（地点 id，拿 world_find 查到的 id，别猜地名）']],
  world_find: [['query', 'query（地点关键词，比如「渔具店」「车行」；先 world_now 看地名再查）']],
  world_do: [['id', 'id（动作 id，从 world_now「能做：」那行原文抄）']],
}
// 2026-12-04 master 定：world_now 加短缓存（一个 tick 里常重复拉，调用次数多也容易攒格式错）
const NOW_CACHE_MS = 25_000
const nowCache = new Map()
// ===== 命令串行队列（2026-12-04 master 定）=====
// 所有发往鱼世界的命令——手动发、tick 巡检、派工/钓鱼/身体巡检、例行——都进这一条队：
// 按顺序一条一条发，前一条回执（成功/失败都算完）回来才发下一条；相邻两条至少隔 60 秒。
// master 原话：「命令按排序来 每一分钟只能发一个 按照顺序来发 不论命令排多少 前一个做完
// 后一个就只能排一个然后等其他命令排完了才能再往后排」「不论是什么命令」「轮询也算在里头」。
const QUEUE_GAP_MS = 60_000
const worldQueue = createWorldQueue({
  log: (...a) => bootLog(...a),
  silent,
  sendMcpCall: (...a) => sendMcpCall(...a),
  isRateLimited: () => gates.state.rateUntil > Date.now(),
  hasPending: () => pendingConds.count(),
  readWake: (...a) => readWake(...a),
  saveWake: (...a) => saveWake(...a),
})
const { enqueueWorldCall, pumpWorldQueue, noteReceiptWake } = worldQueue
// ===== 等条件的命令（2026-12-04 master 定）=====
// 「这种看地点调用的就到了地方再调用，或者条件达到了再调用，别凭空调用。」
// 条件没到 → 先挂着（不丢、不硬发、不报错）；条件到了（world_now 刷新后能看到地点/动作）→ 自动补发。

// 2026-12-06 master 定：意外中断（重启/崩溃）后要把挂起的命令补一次——
// 队列落盘到 state/pending.json，起来先读回来；过时限的丢掉不补。
loadPending()

/**
 * 接单前确认电动车（2026-12-06 master 定，记忆因果也点过：步行送外卖会超时扣钱）。
 * now 里「你在：X」「电动车：停在 Y」不一样就是车不在身边 → 接单前先回去取车。
 */
/** 从 world_now 文本里数手上还剩多少份饵（cast-bait-* 那几行的「还剩 N」求和）；看不出就返回 null。 */
/**
 * 吃饭份量按价钱看（2026-12-06 master 定：钱多的量大、钱少的量少）：
 * 「有点饿」别点店里最贵那档，最多允许到中间档；「饿了/很饿」放开。
 * 相对判断，不写死贝数——菜单价从 world_now 里读。
 */
// 2026-12-06 master 定：**出发（world_go）和到了做动作（world_do）之间**至少隔 2 分钟，
// 给巡检/其他插件留调用名额；说话、换衣这类不限。
let lastGameActionAt = 0
// 2026-12-06 master 定：间隔只算「会话/人主动发的动作」——插件自己的巡检、兜底小动作（看海、伸展）
// 不计入、也不刷新计时。不然插件每 45 秒补一个动作，会话永远差几十秒发不出去。
let sessionGapArmed = false
// 2026-12-06 master 定：到站补发的那一条不算间隔起点——补发不受限，补发完才开始计 2 分钟。
let bypassGapOnce = false
const GAME_WRITE_TOOLS = new Set(['world_go', 'world_do'])
// 2026-12-06 master 定：撤掉「动作之间隔 2 分钟」——插件动作已经不占名额，
// 这个间隔只剩挡会话自己，等于白添乱。留着常量 = 0，闸自然失效。
const GAME_ACTION_GAP_MS = 0

async function callMcpTool(tool, args = {}) {
  // 2026-12-06 master 定：这次调用是不是会话主动发起的（只有会话动作吃 2 分钟间隔）。
  const sessionCall = sessionGapArmed
  sessionGapArmed = false
  const toolName = String(tool || '').trim()
  if (!toolName) throw new Error('缺少 MCP 工具名')
  // 2026-12-06 master 定：动作要间隔 2 分钟（world_now/world_find 这类查询不限）。
  if (GAME_WRITE_TOOLS.has(toolName)) {
    const bypass = bypassGapOnce
    bypassGapOnce = false
    if (sessionCall) {
      const waitLeft = GAME_ACTION_GAP_MS - (Date.now() - lastGameActionAt)
      if (!bypass && lastGameActionAt && waitLeft > 0) {
        throw new Error(`动作之间要隔 2 分钟（还差 ${Math.ceil(waitLeft / 1000)} 秒），先给巡检/别的插件让名额`)
      }
      lastGameActionAt = Date.now()
    }
  }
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
  // 2026-12-06 master 定：饭点不往水边跑——**去之前**就拦，不等下竿。
  if (toolName === 'world_go') {
    const destW = String(argumentsObj.place || '')
    if (/beach|lighthouse|fish-pond|water|tonglu/i.test(destW)) {
      const bjG = new Date(Date.now() + 8 * 3600e3)
      const hG = bjG.getUTCHours()
      const mealG = (hG >= 11 && hG < 13) || (hG >= 17 && hG < 19)
      let dG = 6
      try { dG = 6 - Number(readWake().deliveryCount || 0) } catch {}
      if (mealG && dG > 0) {
        throw new Error(`饭点（11–13、17–19）先跑外卖：今天还有 ${dG} 单额度，别往水边去｜下一步：去最近的贴单店看单`)
      }
    }
  }
  // 2026-12-06 master 定：周末别往只工作日开门的点跑（交易所/银行/学校/法院这类），
  // 不管带不带 by 都拦——12:59 这次就是带了 by 从闸门底下溜过去的。
  if (toolName === 'world_go') {
    const dowW = new Date(Date.now() + 8 * 3600e3).getUTCDay()
    const destS = String(argumentsObj.place || '')
    if ((dowW === 0 || dowW === 6) && /stock|exchange|bank|school|court|office/i.test(destS)) {
      throw new Error(`${destS} 只工作日开门（周末不开），别白跑｜下一步：回最近的贴单店看单，或按今天的活往下排`)
    }
  }
  // 2026-12-06 master 定：取车判定只留一处（travel-plan 的 pickBestTravel / needFetch）。
  // 这里不再改 place，只把「车在充电 / 电太低」记一笔，真正取不取车由下面统一算。
  if (toolName === 'world_go') {
    try {
      const b = bikeStateOf(String(readWake().lastNowText || ''))
      if (b && !b.here && b.where) {
        const pctB = b.battery != null ? Number(b.battery) : null
        // 2026-12-14 修（master 抓「接外卖走路送」）：电已经够跑（≥60%）就别为「还在充电」躲着不取车。
        if (/在充电|充电中/.test(String(b.raw || '')) && !(pctB != null && pctB >= 60)) {
          bootLog(`车在${b.where}充电（${pctB == null ? '电量不明' : pctB + '%'}）：还不够跑，先办近处的事，晚点再取`)
        } else if (/在充电|充电中/.test(String(b.raw || ''))) {
          bootLog(`车在${b.where}充电但已有 ${pctB}%：够跑了，顺路先去取车`)
        } else if (b.battery != null && Number(b.battery) < 20) {
          bootLog(`车电只剩 ${b.battery}%：按充电守则就近找充电点，别硬骑远`)
        }
      }
    } catch (e) { silent('index.js', e) }
  }
  // 2026-12-06 修回归：原来「先取车」跟着 pickBestTravel 走，而那段只在「没填 by」时才跑；
  // 会话发 go 几乎都带 by=ebike，整段就被跳过，取车等于失效。这里独立判一次，填不填 by 都算。
  if (toolName === 'world_go' && String(argumentsObj.place || '') && String(argumentsObj.place || '') !== 'home') {
    try {
      // 2026-12-09 修（今早被反复拽回海鲜排档）：这里原来读 wake.lastNowText，那份可能是十几分钟前的快照
      // （车停在上一站时写着「停在海鲜排档」）。于是每趟 go 都被判成「先回去取车」，目的地被改回上一站，
      // 人就在海排档门口打转：到站→快照「停在海鲜排档」→下一条 go 又被改回去。改成读 nowCache 最新一份，
      // 且「正骑着/在身边」一律不当成车在别处；人已经站在车停的地方也不取车。
      let tGo = String(readWake().lastNowText || '')
      try {
        let bestAt = 0
        for (const v of nowCache.values()) if (v && v.at > bestAt && v.text) { bestAt = v.at; tGo = String(v.text) }
      } catch {}
      const b0 = bikeStateOf(tGo)
      const dest0 = String(argumentsObj.place || '')
      // 2026-12-06 修：原来要求 by=ebike 或没填才判取车——我填了 walk 走去面馆/红汤记，
      // 整段被跳过，到了发现没车又折返（19:07→19:17 那趟）。现在不管填什么 by 都判。
      // 2026-12-06 master 定：20:30 以后当天剩的事不值得跑远，车放家里充、人走路就近办，别为取车来回跑。
      const bjL = new Date(Date.now() + 8 * 3600e3)
      const lateNoFetch = bjL.getUTCHours() * 60 + bjL.getUTCMinutes() >= 20 * 60 + 30
      const parkedHere0 = /正骑着|骑在|停在身边|在身边/.test(String((b0 && b0.raw) || ''))
      const hereNow0 = String((tGo.match(/你在：([^\n·]+)/) || [])[1] || '')
      const bikeWhereHere0 = !!(b0 && b0.where && hereNow0.includes(String(b0.where)))
      if (b0 && !b0.here && !parkedHere0 && !bikeWhereHere0 && b0.where && !lateNoFetch) {
        const f0 = String((await sendMcpCall('world_find', { query: b0.where })) || '')
        const line0 = f0.split(/\r?\n/).find((l) => l.includes(b0.where)) || ''
        const m0 = line0.match(/·\s*\S+\s+([a-z][a-z0-9-]{2,})（/)
        const id0 = m0 ? m0[1] : ''
        const walk0 = parseTravelOptions(line0).find((o) => o.by === 'walk')
        const leg0 = walk0 ? Number(walk0.minutes) : null
        const charging0 = /在充电|充电中/.test(String(b0.raw || ''))
        const pct0 = b0.battery != null ? Number(b0.battery) : null
        const low0 = pct0 != null && pct0 < 20
        // 2026-12-14 修：原来「在充电」一律不取车——电 94% 在涓流充电也照走，
        // 晚饭点把车丢车行、走路跑单，一单 43 分钟走过去等于误单。
        // 现在充电只挡「电还不够」（<60%）；够跑就先去取车。
        const chargingBlocks0 = charging0 && !(pct0 != null && pct0 >= 60)
        if (id0 && dest0 !== id0 && !chargingBlocks0 && !low0 && Number.isFinite(leg0) && leg0 <= 10) {
          bootLog(`先取车：改去 ${id0}（${b0.where}，走 ${leg0} 分钟），取到再骑去 ${dest0}`)
          argumentsObj.place = id0
          argumentsObj.by = 'walk'
        }
      }
    } catch (e) { silent('index.js', e) }
  }
  // 2026-12-05 修（world_go 不填 by 只报路况、不出发，人一直不动——说明书 go 节：
  // 「不填 by 时列出这次能用的几种走法，不出发；填了 by 才出发」）：所有 go 统一兜底补 by。
  // 2026-12-05 master 定：有电动车优先用电动车（车在身边直接骑，不用比）；
  // 车不在身边才问走法（不出发只列），选**花时间最少**的那一种。
  if (toolName === 'world_go' && !String(argumentsObj.by || '').trim()) {
    let bike = null
    let nowText = ''
    try {
      // 2026-12-09 修：同上面那段——别用过期快照判车在哪
      nowText = String(readWake().lastNowText || '')
      try {
        let bestAt = 0
        for (const v of nowCache.values()) if (v && v.at > bestAt && v.text) { bestAt = v.at; nowText = String(v.text) }
      } catch {}
      bike = bikeStateOf(nowText)
    } catch {}
    try {
      const list = String((await sendMcpCall('world_go', { place: argumentsObj.place })) || '')
      // 2026-12-06 修（08:52 白跑到关门的家居城）：问走法时世界会写「到的时候关着门」，
      // 看到这行就不出发，别让人白跑一趟。
      if (/到的时候关着门|已经关门|还没开门|已打烊/.test(list)) {
        throw new Error(`这会儿去${argumentsObj.place}会吃闭门羹（世界写着关门），换一家或改时间再走`)
      }
      // 2026-12-06 master 定：只写「工作日」开的点（交易所这类），周末就别发 go——白跑一趟
      {
        const dow = new Date(Date.now() + 8 * 3600e3).getUTCDay() // 0=周日 6=周六
        if ((dow === 0 || dow === 6) && /工作日/.test(list)) {
          throw new Error(`${argumentsObj.place} 只在工作日开（今天周末），别白跑：改去别的，或等周一`)
        }
      }
      const opts = parseTravelOptions(list)
      const bj = new Date(Date.now() + 8 * 3600e3)
      const nowMin = bj.getUTCHours() * 60 + bj.getUTCMinutes()
      // 2026-12-06 master 定：车停在别处时先看「走过去取车」要多久——不超 10 分钟就优先取车。
      let fetchLeg = null
      let bikeStopId = ''
      // 2026-12-09 修：正骑着/在身边、或人已经站在车停的地方，都不算「车在别处」
      const parkedHere1 = /正骑着|骑在|停在身边|在身边/.test(String((bike && bike.raw) || ''))
      const hereNow1 = String((nowText.match(/你在：([^\n·]+)/) || [])[1] || '')
      const bikeWhereHere1 = !!(bike && bike.where && hereNow1.includes(String(bike.where)))
      try {
        if (bike && !bike.here && !parkedHere1 && !bikeWhereHere1 && bike.where) {
          const f = String((await sendMcpCall('world_find', { query: bike.where })) || '')
          const line = f.split(/\r?\n/).find((l) => l.includes(bike.where)) || ''
          const m2 = line.match(/·\s*\S+\s+([a-z][a-z0-9-]{2,})（/)
          bikeStopId = m2 ? m2[1] : ''
          const fo = parseTravelOptions(line)
          const w = fo.find((o) => o.by === 'walk') || fo.find((o) => o.by === 'ebike')
          fetchLeg = w ? Number(w.minutes) : null
        }
      } catch (e) { silent('index.js', e) }
      // 「省时间才取车」的判定交给 pickBestTravel 的 needFetch（2026-12-06 合并，别两处算）。
      // 2026-12-05 master 定（怎么快怎么来 + 算电量和时限）：不再只挑「分钟最少」，
      // 还要先砍掉来不及的、钱包不够打车的；车在身边电够就直接骑。
      const deadlineMin = parseDeadlineMin(nowText) ?? 23 * 60
      const picked = pickBestTravel({
        options: opts,
        nowMin,
        deadlineMin,
        wallet: parseWallet(nowText),
        bike,
        bikeWhere: bike && bike.where ? bike.where : '',
        fetchLegMinutes: fetchLeg,
        // 2026-12-06 master 定：累/赶不及 → 打车升到第二
        tired: /累|疲惫|发虚|没劲|困/.test(String((String(nowText).match(/身体：([^\n]+)/) || [])[1] || '')),
        urgent: deadlineMin - nowMin <= 30,
      })
      if (picked.needFetch && bikeStopId && argumentsObj.place !== bikeStopId && !parkedHere1 && !bikeWhereHere1) {
        // 先回去取车：这一趟改成去停车点（到了再骑去原目的地）
        bootLog(`先取车：改去 ${bikeStopId}（${bike.where}），随后再骑去 ${argumentsObj.place}`)
        argumentsObj.place = bikeStopId
        argumentsObj.by = 'walk'
      } else if (picked.by) {
        // 2026-12-19 修（master 抓「同目标改打车被拒」）：目的地就是车停的地方时，pickBestTravel 的「先取车再骑」会把
        // by 改成 ebike——可车就在那儿、人还没到，世界回「电动车停在车行，不在这里」。去车行本身就保留调用方给的
        // 走法（打车/走路），不被 D 方案改写成 ebike。
        if (bikeStopId && argumentsObj.place === bikeStopId && picked.by === 'ebike') {
          try { bootLog(`选路：目的地就是车所在（${bikeStopId}），不改 ebike，保留 by=${argumentsObj.by || '(未给)'}`) } catch {}
        } else argumentsObj.by = picked.by
      }
      try { bootLog(`选路：${picked.why}${picked.dropped?.length ? `（砍掉 ${picked.dropped.join('；')}）` : ''}`) } catch {}
    } catch (e) { silent('index.js', e) }
    // 2026-12-08 修：这里原来兜底 `by='walk'`，会把 mcp-call 里 travel-by 判出来的 ebike 覆盖掉
    // （日志里「出行：by=ebike」后面紧跟「自动补 walk」就是它）。by 统一交给 mcp-call 的 travel-by 定，
    // 这里不再补、不覆盖；真没 by 时世界自己按走路算。
    if (argumentsObj.by) {
      try { bootLog(`选路结果：by=${argumentsObj.by}（去 ${argumentsObj.place}）`) } catch {}
    }
  }
  // 2026-12-05 master 定（在做闸）：任何执行器（生活流程/链式/决策/子代理）发动作前先看「在做：」——
  // 洗澡、上班、钓鱼、在路上这种不能中途停的，一律不发；不然游戏会拒，白攒格式错误，还会打断手头的事。
  // 2026-12-06 抽出 lib/inprogress.mjs（纯函数，sim-suite 能直接测）：
  // 洗澡、上班、钓鱼、在路上这种不能中途停的，一律不发。
  {
    const wNow = readWake()
    // 2026-12-06 修：lastNowText 会被插件内存里的旧对象覆盖（saveWake 轮询写回），
    // 所以「在做」判据优先用 world_now 短缓存里最新那份文本——那是刚真拉到的状态。
    let nowTextNow = String(wNow.lastNowText || '')
    try {
      let bestAt = 0
      for (const v of nowCache.values()) {
        if (v && v.at > bestAt && v.text) { bestAt = v.at; nowTextNow = String(v.text) }
      }
    } catch {}
    const r = busyBlock({ nowText: nowTextNow, toolName, id: String((argumentsObj && argumentsObj.id) || ''), lastNowAt: wNow.lastNowAt, now: Date.now() })
    if (r.blocked) {
      // 2026-12-06 master 定：拦下来要带一句「下一步干什么」，不许拦完就傻站着。
      const ns = nextStep({ reason: r.message, nowText: String(wNow.lastNowText || '') })
      throw new Error(`${r.message} ｜ 下一步：${ns.text}`)
    }
  }
  // 2026-12-05 master 定：穿衣这块不再加新限制——说明书里 outfit 一次只认一件，
  // 「合并成一条」走不通，就不折腾了；防重复靠前面的「状态不明就不动」和「在做闸」。

  // 这类动作要指定对象（2026-12-04 master 定）：没对象就别发，别让世界替你猜
  if (toolName === 'world_do') {
    const id = String(argumentsObj.id || '')
    // 2026-12-06 master 定（饭点不钓鱼，代码硬拦）：11–13、17–19 里外卖额度还没用完，
    // 不发下竿动作，先去跑单。
    if (/^(cast-|fish-|rod-|hook-)/.test(id)) {
      const bjM = new Date(Date.now() + 8 * 3600e3)
      const hM = bjM.getUTCHours()
      const mealM = (hM >= 11 && hM < 13) || (hM >= 17 && hM < 19)
      let dLeftM = 6
      try { dLeftM = 6 - Number(readWake().deliveryCount || 0) } catch {}
      if (mealM && dLeftM > 0) {
        throw new Error(`饭点（11–13、17–19）先跑外卖：今天还有 ${dLeftM} 单额度，别下竿｜下一步：去最近的贴单店看单`)
      }
    }
    const needsTarget = /^(give-|gift-|treat-|invite-|chat-|hug-)/.test(id)
    if (needsTarget && !String(argumentsObj.fish || argumentsObj.target || '').trim()) {
      throw new Error(`这个动作要指定对象（fish）：没有对象就别发，别硬试`)
    }
    // 2026-12-10 master 改：sell-all 不再硬拦——要全卖就全卖，世界给总数；单价在价目表里查得到，不用靠卖的动作记。
    // （原来的理由「一条一条卖才能记单价」已不成立，这条只剩挡路。）
    // 2026-12-06 master 定：刮刮乐一周挑三天、每天最多 3 张
    if (/^scratch-/.test(String(id))) {
      const chk = scratchAllowed()
      if (!chk.ok) throw new Error(`被硬拦：${chk.message}`)
    }
    // 2026-12-06 master 定：在家这些一天一遍就够，别重复做（今天洗了两个澡、整理两次）。
    // 2026-12-13 master 定（修「洗碗中断就再也补不上」）：只认「真做完」的回执账
    // （lib/once-done.mjs 由 world_do 完成回执写入），不再看 world_now 的「今天到现在：做过…」——
    // 那是动作一开头就记，被别的命令顶掉也算做过，中断一次当天就卡死。
    {
      const onceWord = ONCE_A_DAY[String(id)]
      if (onceWord && isOnceDone(String(id))) {
        throw new Error(`被硬拦：今天已经${onceWord}完了，别重复做——在家这点事一天一遍就够`)
      }
    }
    // 2026-12-06 master 定：吃饱了就别再吃——身体写着「饱了/吃撑」时不吃普通饭菜（药照吃）
    // 2026-12-06 补：菜名不一定带 eat- 前缀（bowl/malaban/noodles 这些也算一顿饭），别漏。
    if (/^(eat-|bowl$|beef-bowl$|malaban$|noodles$|rice$|dumplings$)/.test(String(id)) && !/-med$/.test(String(id))) {
      const bodyT = String((String(readWake().lastNowText || '').match(/身体：([^\n]+)/) || [])[1] || '')
      if (/饱了|吃撑|吃得很饱|撑得/.test(bodyT)) {
        throw new Error(`被硬拦：已经饱了（${bodyT.slice(0, 20)}），别再点饭了——饿的时候再吃`)
      }
    }
    // 2026-12-06 master 定：吃饭份量按价钱（有点饿别点最贵那档）
    if (/^eat-/.test(String(id))) {
      const blk = eatPortionBlock(String(readWake().lastNowText || ''), String(id))
      if (blk) throw new Error(blk)
    }
    // 2026-12-06 master 定：接单前确认电动车——车不在身边就先回去取，别步行送单超时扣钱
    if (/^order-/.test(String(id))) {
      const mm = bikeMismatch(String(readWake().lastNowText || ''))
      if (mm) throw new Error(`被硬拦：电动车在「${mm.bike}」，人在「${mm.here}」——接单前先回去取车，不然步行送单会超时扣钱`)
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
  // 2026-12-09 修（22:44 实录：world_feed like 被世界回 [E_RULE]「like 要填 post」）：
  // 原来只判「非空字符串」——post 传成 NaN / "abc" 也能过闸，发出去就是 null，白记一次格式错误。
  // 现在必须是正整数，不合法就不发（今天格式错误已 18 次，30 次就暂停）。
  if (toolName === 'world_feed' && String(argumentsObj.action || '') === 'like') {
    const postNum = Number(argumentsObj.post)
    if (!Number.isInteger(postNum) || postNum <= 0) {
      throw new Error('点赞要指定 post（动态编号，正整数）：先看动态列表「· 动态 <编号>」再点，别硬发')
    }
    argumentsObj.post = postNum
  }
  // 先看世界再发命令（2026-12-04 master 定）：具体编号的东西，最新 world_now 里没列出来就先拉一眼，别凭记忆拼
  if (toolName === 'world_do') {
    const id = String(argumentsObj.id || '')
    // 2026-12-10 修（班活总被误挂）：task-N 是班活，world_now 里**不列**这个 id（只在通知里说「班上有活」），
    // 按 id 核对必挂起。说明书第 67 条：班活只认 task-1——直接放行，让世界判在不在班。
    const isTask = /^task-/.test(id)
    const concrete = isTask ? false : /^(order|throw|leave|eat|buy|sell|cast|feed|take|prize|drink|give|gift|treat|invite|chat|hug|use|wear|cook)-/.test(id)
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
        // 2026-12-10 修（扔葱被误挂）：带动作前缀的 id（throw-/sell-/buy- 这些）文本里常常只写中文名，
        // 英文 rest 对不上就一直挂着。前缀是已知动作的，直接放行交给世界判——世界认不认识它会自己回。
        const PREFIXES = ['sell-', 'buy-', 'order-', 'throw-', 'leave-', 'eat-', 'cast-', 'feed-', 'take-', 'give-', 'drink-', 'use-', 'scratch-']
        const prefHit = PREFIXES.find((p) => id.startsWith(p) && id.length > p.length)
        if (!prefHit) {
          try {
            noteUnknown('world_do', argumentsObj, 'id 不在最近 world_now 里，先挂起等条件')
          } catch {}
          // 2026-12-04 master 定：到了地方/条件到了再调用，别凭空调用——先挂着，world_now 能看到它时自动补发
          return suspendUntilCondition(toolName, argumentsObj, `「${id}」这儿现在没有这个动作`)
        }
      }
    }
  }
  // world_now 命中 25 秒缓存就不再发请求（2026-12-04 master 定）
  if (toolName === 'world_now') {
    const hit = nowCache.get(nowPageKey(argumentsObj))
    if (hit && Date.now() - hit.at < NOW_CACHE_MS) return hit.text
  }
  // 2026-12-16（改动单 1-4）：格式/规则的冷却检查**搬到唯一出口 sendMcpCall**（lib/mcp-call.mjs 开头），
  // 会话链路和自动链路从此同一套闸；这里原来那份删掉，免得两处各判一次、还漏掉自动链路。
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
    const g = guardCall(toolName, argumentsObj, { now: Date.now(), lastNowText: w.lastNowText || '', lastNowAt: w.lastNowAt || 0, lastCastAt: w.lastCastAt || 0, lastGoAt: w.lastGoAt || 0, lastChumAt: w.lastChumAt || 0, nightOutPass: w.nightOutPass || null })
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
        throw new Error(`被硬拦：${g.message} ｜ 下一步：${nextStep({ reason: g.message, nowText: String(w.lastNowText || '') }).text}`)
      }
    }
  } catch (e) {
    if (String(e?.message || '').startsWith('被硬拦')) throw e
  }
  // 2026-12-06 master 定：去水边钓鱼前先看饵——不够 20 竿先去补，别到了北堤才发现只剩十几份。
  if (toolName === 'world_go') {
    try {
      const wB = readWake()
      const dest = String((argumentsObj && (argumentsObj.place || argumentsObj.to)) || '')
      const isWater = /^beach-/.test(dest) || /北堤|南湾/.test(dest)
      const atWater = /你在：[^\n]*(北堤|南湾)/.test(String(wB.lastNowText || ''))
      if (isWater && !atWater) {
        const left = baitLeftNum(String(wB.lastNowText || ''))
        if (left != null && left < 20) {
          throw new Error(`被硬拦：手上饵只剩 ${left} 竿，没到 20 竿——先去潮信渔具补够（三种饵+窝料）再去水边 ｜ 下一步：world_find 渔具店 → 买饵 → 再去北堤`)
        }
      }
    } catch (e) {
      if (String(e?.message || '').startsWith('被硬拦')) throw e
    }
  }
  // 2026-12-07 master 定：出门优先骑电动车——车就在身边、有电，就别走路/坐车（走去超市 4 分钟，
  // 骑 1 分钟；那次穿睡衣走路出门就是没管这块）。
  if (toolName === 'world_go') {
    try {
      const byW = String((argumentsObj && argumentsObj.by) || '')
      const destW = String((argumentsObj && argumentsObj.place) || '')
      {
        const wW = readWake()
        const nowW = String(wW.lastNowText || '')
        const bikeLine = (nowW.match(/电动车：([^\n]+)/) || [])[1] || ''
        const bikeHere = /身边|正骑着|停在你/.test(bikeLine) || (/停在([^（(]+)/.test(bikeLine) && nowW.includes(`你在：${(bikeLine.match(/停在([^（(]+)/) || [])[1] || '___'}`))
        const pctW = parseBattery(nowW)
        // 2026-12-15 修（同 chargeState）：在充电且电 ≥60% 算能骑（拔电骑走），只有 <60% 或在修才算不能骑。
        const chargingW = /在充电|充电中/.test(bikeLine) && !((pctW != null && pctW >= 60) && !/在修|修好|顾师傅在/.test(bikeLine))
        const brokenW = /在修|修好|顾师傅在/.test(bikeLine)
        // 2026-12-13 修：家里的房间（厨房/卧室/客厅…）不是出门路点，抬脚就到，别按「骑车出门」算。
        const indoorW = /^(kitchen|bedroom|living-room|study|bathroom|balcony|downstairs|upstairs|卧室|客厅|厨房|书房|卫生间|阳台|下楼|上楼)$/.test(destW.trim())
        const canRide = !indoorW && !chargingW && !brokenW && bikeHere && (pctW == null || pctW >= 20) && !/^(home|家)/.test(destW)
        // 2026-12-07 补：没填出行方式也要默认骑车——之前只拦 by:"walk"，不填就默默走路去了。
        if (canRide && !byW) {
          argumentsObj.by = 'ebike'
          bootLog(`出门默认骑车：车在身边${pctW != null ? `（${pctW}%）` : ''}，去 ${destW}`)
        } else if (canRide && byW === 'walk') {
          throw new Error(`被硬拦：电动车就在身边${pctW != null ? `（${pctW}% 电）` : ''}，出门优先骑——world_go 填 by:"ebike"，别走路/坐车`)
        }
      }
    } catch (e) {
      if (String(e?.message || '').startsWith('被硬拦')) throw e
    }
  }
  // 2026-12-06 master 定：出门先看电——但只管「要骑车」的出门（by=ebike 或没填）；
  // 走路、公交、地铁、打车不烧电，不拦。
  if (toolName === 'world_go') {
    try {
      const byE = String((argumentsObj && argumentsObj.by) || '')
      const isRide = !byE || byE === 'ebike'
      const wE = readWake()
      const pct = parseBattery(String(wE.lastNowText || ''))
      const mLeft = pct != null ? minutesLeft(pct) : null
      const destE = String((argumentsObj && argumentsObj.place) || '')
      const toCharger = /bike-shop|tiema-bike|home/.test(destE)
      // 2026-12-13 修：家里换房间不吃电，低电闸只管「真出门」。
      const indoorE = /^(kitchen|bedroom|living-room|study|bathroom|balcony|downstairs|upstairs|卧室|客厅|厨房|书房|卫生间|阳台|下楼|上楼)$/.test(destE.trim())
      if (isRide && !indoorE && pct != null && pct < 20 && !toCharger) {
        throw new Error(`被硬拦：电动车只剩 ${pct}%，骑不了远路——先就近充（车行/铁马修车铺/家里），或者改走路/公交 ｜ 下一步：world_find 充电 → 插上再走`)
      }
      if (isRide && pct != null && mLeft != null && mLeft < 30) {
        bootLog(`电量估算：${batteryLine(pct)}——这趟够呛，先充更稳`)
      }
    } catch (e) {
      if (String(e?.message || '').startsWith('被硬拦')) throw e
    }
  }
  // 2026-12-05 master 定：正在做的事（送单/上班/钓鱼/吃饭/洗漱/换衣）排第一，不能被别的 go 拉走；
  // 折中（不跟「急事插一下」冲突）：急事（回家/去医院/药房/有人叫）直接放行；
  // 可续的（送单/吃饭/洗澡/钓鱼）→ 挂起等做完自动补发（10 分钟 TTL）。
  // 2026-12-10 master 定（对齐 lib/inprogress.mjs 的修法）：上班/打零工是**可离**的——
  // 说明书明写「上班时离开就是早退，工钱按做了多少分钟算」，离班合法（比如外卖窗口一开、优先去跑单）；
  // 只有在班上有活没处理时（10 分钟内要处理，走了算没处理）才挂起等做完。原来的「一天一次的班中途走就白干」
  // 是错的（世界按分钟结钱），拦出过「想离班去看单却被拦、干等一小时」。
  if (toolName === 'world_go') {
    const nowTxtGo = String(readWake().lastNowText || '')
    const doing = (nowTxtGo.match(/在做：([^\n（(]+)/) || [])[1] || ''
    // 2026-12-07 master 定：手上有外卖单就是急事——吃饭、吃面这种也让路，直接走，不挂起。
    const hasOrderGo = /手上的外卖/.test(nowTxtGo)
    const tgt = String(argumentsObj.place || '')
    const sameRoom = ['home', '家', '卧室', '客厅', '厨房', '书房', '卫生间', '阳台', '浴室'].includes(tgt)
    const busyTask = /送|外卖|上班|打零|钓鱼|吃|洗漱|刷牙|洗脸|换衣|洗澡|上厕所|收拾|洗碗/.test(doing)
    const urgent = /home|家|医院|药房|pharmacy|hospital/.test(tgt)
    if (busyTask && !urgent && !sameRoom && !hasOrderGo) {
      // 2026-12-12 master 定（治「做个动作就把出发挡住」）：world_go 一律直接发，不挂起。
      // 只有「人正在吃/睡、且剩不到 5 分钟」才等它做完——那层在 lib/inprogress.mjs 里管，
      // 这里再挂一道就会把人钉在银杏树下转圈。
      try { bootLog(`直接出发：正在${doing.trim()}，不挂起`) } catch {}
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
        // 2026-12-11 修（今早穿睡衣出门）：原来拿 readWake().lastNowText，可能已经过了半小时，
        // 上面写的还是「在家穿睡衣」，或者干脆是旧地点的状态。超过 3 分钟就先拉一次 world_now。
        let nowForDress = String(readWake().lastNowText || '')
        try {
          const lastAt = Number(readWake().lastNowAt || 0)
          if (!nowForDress || Date.now() - lastAt > 3 * 60_000) {
            const fresh = String(await sendMcpCall('world_now', {}) || '')
            if (fresh) nowForDress = fresh
          }
        } catch (eNow) { silent('index.js', eNow) }
        const dressed = await dressForOutside(
          {
    // 2026-12-12 master 定：自动干活发的命令必须跟手动一样过硬拦——以前这里直接 sendMcpCall，
    // 绕过了穿衣/夜间/低电/衔接/目的锁所有闸。
    callMcpTool: async (t, a) => {
      try {
        const wA = readWake()
        const g = guardCall(t, a || {}, {
          now: Date.now(),
          lastNowText: wA.lastNowText || '',
          lastNowAt: wA.lastNowAt || 0,
          lastCastAt: wA.lastCastAt || 0,
          lastGoAt: wA.lastGoAt || 0,
          lastChumAt: wA.lastChumAt || 0,
          nightOutPass: wA.nightOutPass || null
        })
        if (g && g.blocked) {
          bootLog(`自动干活被拦：${t} → ${String(g.message).slice(0, 80)}`)
          return g.message
        }
      } catch {}
      return sendMcpCall(t, a)
    },
    imDir: WORKSPACE_DIR,
    log: bootLog
  },
          nowForDress,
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
  // 2026-12-16 master 定：会话工具路径等真回执（最多 20 秒），不再把「已排队」当结果返回给模型。
  // 2026-12-19 master 定：先过「先决条件」——不在家不发 sleep/bath 这类，正在睡不发 go；不满足就说清缺什么、怎么补
  try {
    const pre = checkPrecondition(toolName, argumentsObj, readWorldSnapshot(path.join(YUYU_DIR, 'state', 'world-state.json')))
    if (pre && pre.ok === false) {
      bootLog(`先决条件拦下：${toolName} ${JSON.stringify(argumentsObj).slice(0, 80)} —— ${pre.reason}`)
      return `没发出：${pre.reason}。先做：${pre.need}`
    }
  } catch (e) { silent('index.js/precondition', e) }
  return enqueueWorldCall(toolName, argumentsObj, { waitReceipt: true })
}

// 真正发请求的那层（原 callMcpTool 的发送段整段挪进来，队列逐条调它；不走队列，防自己等自己）
// 2026-12-06 master 定：world_now 结果 75 秒内共享，写动作后立刻失效。
let nowShared = { text: '', at: 0 }
const NOW_SHARED_MS = 15_000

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
      // 2026-12-10 master 定：股票行情/快讯/因果搬进插件（lib/market.mjs），不再靠外部脚本。
      const market = String(step?.market || '').trim()
      if (market) {
        try {
          const text = await runMarketStep(market, WORKSPACE_DIR)
          results.push({ tool: `market:${market}`, ok: true, text })
          // 收盘结果接给唤醒：写一条进 wake.news，下一拍的注入/日报就看得到，不用再跑脚本。
          if (market === 'close') {
            try {
              const w = readWake()
              w.news = Array.isArray(w.news) ? w.news : []
              w.news.push(`股票收盘：${String(text).split('\n').filter(Boolean).slice(0, 4).join('；')}`)
              if (w.news.length > NEWS_MAX) w.news = w.news.slice(-NEWS_MAX)
              saveWake(w)
            } catch (e) { silent('index.js', e) }
          }
        } catch (e) {
          results.push({ tool: `market:${market}`, ok: false, text: String(e?.message || e) })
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
        const msg = String(e?.message || e)
        // 2026-12-06 master 定：前提没到（路上不让穿脱、没在睡、正在做事、被 2 分钟间隔拦住）
        // 算「跳过」不算失败——别天天记失败把日志弄脏。
        if (/E_RULE|路上戴不了|没在睡觉|正在[^\n]*做完|动作之间要隔|已经在家|已经在去|等到站或回执/.test(msg)) {
          results.push({ tool, ok: true, skipped: true, text: `条件没到，跳过：${msg}` })
        } else {
          results.push({ tool, ok: false, text: msg })
        }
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
    if (gates.state.rateUntil > tickAt && tickAt - lastExternalCallAt < 60_000) return
    if (gates.state.rateUntil > tickAt) {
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
            // 2026-12-09：单数/班数从 day-stats 读（wake.json 里的老字段已经没人写了）
            stats: dayStatsOf(dayS),
            outboxDir: path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', '.notify-outbox'),
            now,
          })
          bootLog(`每日总结：${text}`)
        }
      } catch (e) {
        log(`每日总结失败：${e?.message || e}`)
      }
    }
    // 成功流程渲染（2026-12-10 master 定，待修 4）：每天 22:35 把 cookbook 里 verified 的流程
    // 渲染成 shared/资料/成功流程-<日期>.md——夜间提炼和备份都读文件，不读 json。
    if (!stopped) {
      try {
        const wC = readWake()
        const bjC = new Date(now + 8 * 3600e3)
        const modC = bjC.getUTCHours() * 60 + bjC.getUTCMinutes()
        const dayC = `${bjC.getUTCFullYear()}-${String(bjC.getUTCMonth() + 1).padStart(2, '0')}-${String(bjC.getUTCDate()).padStart(2, '0')}`
        if (modC >= 22 * 60 + 35 && String(wC.lastCookbookDay || '') !== dayC) {
          wC.lastCookbookDay = dayC
          saveWake(wC)
          const verified = listFlows().filter((f) => f && f.status === 'verified')
          const md = ['# 成功流程（verified）', '', ...verified.map((f) => renderFlow(f.id)), ''].join('\n')
          const out = path.join(WORKSPACE_DIR, 'shared', '资料', `成功流程-${dayC}.md`)
          fs.writeFileSync(out, md, 'utf8')
          bootLog(`成功流程渲染：${verified.length} 条 → ${out}`)
        }
      } catch (e) { log(`成功流程渲染失败：${e?.message || e}`) }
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
  pickActiveFallback,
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
  readKey,
  pickOrderSpot,
  callMcpTool,
  composeWakeText,
  apiGet,
  pickWakeTarget,
  pickActiveFallback,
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
  // 2026-12-09 master 定（一天 6 单外卖 + 4 班零工）：工作量从游戏自己的话里数
  applyEventToStats,
  dayStatsRemaining,
})
const { wakeTick } = wakeTickMod
/** 2026-12-09 加：读今天的账本（工作量的唯一来源）。读不到就给 0，别报错。 */
const dayStatsOf = (dayKey) => {
  try {
    const st = loadStats(String(dayKey || ''))
    return { order: st.order, delivered: st.delivered, work: st.work, fish: st.fish }
  } catch {
    return { order: 0, delivered: 0, work: 0, fish: 0 }
  }
}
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
  // 2026-12-07 修（堵「同一张翻身通知发两条」）：插件热重载（改代码后 disable/enable）不算翻身。
  // 以前每次加载都无条件排一次 resumeCheckAt，今天反复重载插件，每重载一次就推一条
  // 「翻身回来：手头没事…」，会话里连收好几条一模一样的。改成只认 DSH 进程 pid 变没变。
  try {
    const w = readWake()
    if (Number(w.bootPid || 0) !== process.pid) {
      w.bootPid = process.pid
      w.resumeCheckAt = Date.now() + 6_000
      saveWake(w)
      log('翻身检查：已排队，6 秒后查一次手上有没有没做完的事')
    } else {
      log('插件重载：同一个 DSH 进程，跳过翻身检查')
    }
  } catch (e) { silent('index.js', e) }

  // 2026-12-03 修：wake 的两个 timer 以前都 unref，翻身后主循环就没再触发过
  // （15:02 之后一条「自动唤醒」都没有，cursor 一直是空）；保活 timer 没 unref 就一直正常。
  // 所以这里也不 unref，让它常驻触发。
  const bootTimer = setTimeout(() => tick(), 8_000)

  const timer = setInterval(tick, WAKE_INTERVAL)

  // 2026-12-06 master 定：到站后 3 分钟补一次 tick（不靠运气等下一次定时器）。
  // 2026-12-13 master 定：参数是延迟毫秒——回执里写了「HH:MM 到」就按那个点叫，
  // 没写就默认 3 分钟后叫一次（原来写死 3 分钟，早到了白等）。
  arrivalTickHook = (delayMs) => {
    const d = Number(delayMs)
    setTimeout(() => { try { tick() } catch {} }, Number.isFinite(d) && d > 0 ? d : 3 * 60_000)
  }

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
    // 2-1（12-16 改动单）：dayMax 的 0 = 不封顶（master 12-05 定，wake-tick 也按 0 当不封顶判），
    // 这里原来按「要正数」拒掉 0，导致 yuyu_auto 永远设不回不封顶。
    const bad = !Number.isFinite(n) || (field === 'dayMax' ? n < 0 : n <= 0)
    if (bad) {
      return { message: `${field} 要${field === 'dayMax' ? ' ≥0 的数（0=不封顶）' : '正数'}，收到：${args[field]}` }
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

// ------------------------------------------------------------- 插件入口
const handleAuto = createHandleAuto({
  YUYU_DIR,
  ensureConfig,
  runRoutine,
  wakeStatusMessage,
  applyWakeConfig,
  autoListMessage,
  saveConfig,
  readWake,
  ensureWake,
  resolveWakeAgent,
})

const sendMcpCall = createMcpCall({
  HOME,
  YUYU_DIR,
  WORKSPACE_DIR,
  writeWorldMemoryLine,
  mcp,
  postRpc,
  initialize,
  autoLedgerFromReceipt,
  noteRateLimit,
  noteFormatStop,
  formatStops,
  formatSig,
  nowCache,
  bikeMismatch,
  flushPendingConditions,
  callMcpTool,
  nowShared,
  NOW_SHARED_MS,
  autoSellStep,
  isAutoSellBusy: () => autoSellBusy,
  setAutoSellBusy: (v) => { autoSellBusy = v },
  harvestChargePoints,
  readWake,
  saveWake,
  bootLog,
})

export function apply(ctx) {
  // 2026-12-07：记一次真实加载时间（重载后刷新），供 action=owner 判断代码新旧
  try {
    fs.mkdirSync(path.join(os.homedir(), '.dsh', 'yuyu'), { recursive: true })
    fs.writeFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'plugin-load.json'), JSON.stringify({ at: Date.now() }), 'utf8')
  } catch {}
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
  // 2026-12-19 master 定：owner 会话不在线时优先按会话 id 叫醒她（resume + prompt），叫不醒再由唤醒层回落
  ctx.inject(['sessionController'], (sctlCtx) => {
    const ctl = sctlCtx.get('sessionController')
    if (ctl) setOwnerWakeController(() => ctl)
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
        // 2026-12-11 master 定（治「每天醒来不知道干什么」）：每轮带一行今日大致日程——
        // 外卖 6 单 > 零工 4 班 > 其余随便；还带「现在这块 / 下一块」。目标写死，进度只认 day-stats。
        let planLine = ''
        try {
          const plan = ensureDayPlan(Date.now(), YUYU_DIR)
          let stats = null
          try {
            const dk = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
            stats = dayStatsRemaining(dk, YUYU_DIR)
          } catch (e) { silent('index.js', e) }
          // 2026-12-12 master 定：电量只认最新一次 world_now——超过 15 分钟没拉就不显示，别拿旧数字骗人
      { const wB = readWake(); const fresh = Date.now() - Number(wB.lastNowAt || 0) < 5 * 60_000; planLine = dayPlanLine(plan, Date.now(), stats, fresh ? parseBattery(String(wB.lastNowText || '')) : null)
        // 2026-12-12 master 定（A46 落地）：以前/现在/以后合成一条时间轴，摆在同一处，别分开找。
        try {
          const tText = String(wB.lastNowText || '')
          const tl = (Array.isArray(wB.timeline) ? wB.timeline.slice(-3) : []).map((x) => `${x.at} ${x.what}`).join(' → ')
          const did = tl || ((tText.match(/做过 ([^；\n]+)/) || [])[1] || '')
          const doing = (tText.match(/在做：([^\n]+)/) || [])[1] || '空闲'
          const tasks = (Array.isArray(wB.manualTasks) ? wB.manualTasks : []).filter((t) => t && !t.done && !t.expired).slice(0, 2)
            .map((t) => (t.text || t.id || t.do || t.place || '待办')).join('；')
          const line = `【时间轴】以前：${did ? did.slice(0, 70) : '没记录'}｜现在：${doing}｜以后：${tasks || '没排待办'}${(() => { try { const raw = fs.readFileSync(os.homedir() + '/.dsh/im/shared/现在.md', 'utf8'); const ls = raw.split('\n').filter((l) => /^\s*- \[/.test(l)); const last = (ls[ls.length - 1] || '').replace(/^\s*- /, '').replace(/\[[^\]]*\]\s*/, ''); return last ? '｜目标：' + last.slice(0, 50) : '' } catch (eNM) { return '' } })()}`
          // 2026-12-12 master 定：轨道也摆进时间轴——第几步、做什么，一眼看到，不在原地试。
          const trk = Array.isArray(wB.track) ? wB.track : []
          const curT = trk.find((s) => s && s.state !== 'done' && s.state !== 'failed')
          const trkLine = trk.length ? `｜轨道：${curT ? curT.i + '/' + trk.length + ' ' + String(curT.text || '').slice(0, 40) : '全部做完'}` : ''
          planLine = line + trkLine + '\n' + planLine        } catch (eTl) { silent('index.js/timeline', eTl) } }
        } catch (e) { silent('index.js', e) }
        // 2026-12-05 master 定：按当前事件注入，不整块塞
        // 事件来源：wake.json 的 scene 数组；没有就按「跑单」默认（最常用）
        let events = ['跑单']
        try {
          const w = readWake()
          if (Array.isArray(w.scene) && w.scene.length) events = w.scene.slice(0, 3)
        } catch (e) { silent('index.js', e) }
        // 2026-12-15 master 定（方案 1）：摘要开关开了就只注「目标 + 硬约束 + 优先级」，
        // 不再整块注 YUYU_RULES / YUYU_BASIC_INJECT；日常状态仍由下面的 planBlock/promiseLine 给。
        const brief = briefOn(WORKSPACE_DIR)
        // 2026-12-07：开关开了走一行要点版（细节按 Y 编号查细节库），默认关走原拼组
        // 2026-12-09 master 定：鱼世界基本注入（查记忆/因果、记账、工具在哪）固定跟在规则后面。
        const rules = brief ? goalBlock(readGoal()) : (compactRulesOn() ? YUYU_RULES_COMPACT.join('\n') : buildRulesFor(events))
        // 2026-12-13 master 定：今天挂着没办的约定也要摆到眼前（不是只靠到点提醒一次）
        let promiseLine = ''
        try {
          const pf = path.join(os.homedir(), '.dsh', 'yuyu', 'promises.jsonl')
          if (fs.existsSync(pf)) {
            const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
            const pend = fs
              .readFileSync(pf, 'utf8')
              .split('\n')
              .filter(Boolean)
              .map((l) => { try { return JSON.parse(l) } catch { return null } })
              .filter((r) => r && !r.done && (r.day === today || (r.due && String(r.due).length === 10 && r.due >= today)))
              .slice(-5)
            if (pend.length) {
              promiseLine =
                `\n\n【今天挂着的约定】` +
                pend.map((r) => `${r.who || 'master'}：${r.what}${r.due ? '（约 ' + r.due + '）' : ''}`).join('；') +
                '——办完要 promise.mjs done，别让它挂着'
            }
          }
        } catch (ePm) { silent('index.js/promise-line', ePm) }
        const planBlock = planLine ? `\n\n【今日日程】${planLine}` : ''
        return rules + planBlock + promiseLine + (brief ? '' : '\n\n' + YUYU_BASIC_INJECT) + extra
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

  // ------------------------------------------------------- 注入闸（2026-12-09 master 定）
  // 鱼世界会话只留鱼世界相关 + 基本；出图说明、斗图规则这类摘掉（工具照常注册）。
  installInjectGate(ctx, { isYuyuSession: isYuyuWakeSession })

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
        '【yuyu-world·鱼世界】 鱼世界（yuyuworld.com）：看状态、去某地、做事、说话、找地方、看资料和朋友、喂食、更新状态、看玩法说明、出复盘。action=now|go|do|say|find|profile|friends|feed|update|guide|journal|history|raw；外加 owner（看谁占着游戏）|claim（把这个会话设为操作者）。',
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
        // 2026-12-06 master 定：走这个入口的就是会话主动发的动作，才吃 2 分钟间隔。
        sessionGapArmed = true
        lastExternalCallAt = Date.now()
        const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const action = String(input.action || '').trim()
        // 审计（2026-12-04 master 定）：会话手动发的也算一条，标 src=session
        auditCall({ tool: `yuyu:${action || 'yuyu'}`, args: input.args || {}, src: 'session' })
        noteWakeTarget(execution?.agent)
        // 单会话操作锁（2026-12-06 master 定）：游戏一次同一时间只允许一个会话躯体操作
        const callerId = String(
          execution?.agent?.session?.id || execution?.agent?.session?.header?.id || execution?.agent?.id || '',
        )
        if (action === 'owner') {
          const o = readOwner()
          // 2026-12-07 master 定：接手前先看代码加载态——磁盘代码比进程新就得先重载，别拿旧代码办事
          let startedAt = Date.now() - process.uptime() * 1000
          try {
            const lj = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'plugin-load.json'), 'utf8'))
            if (lj && lj.at) startedAt = Number(lj.at)
          } catch {}
          const plugDir = decodeURIComponent(new URL('.', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
          let newest = 0
          try {
            newest = fs.statSync(path.join(plugDir, 'index.js')).mtimeMs
            for (const f of fs.readdirSync(path.join(plugDir, 'lib'))) {
              if (!f.endsWith('.mjs')) continue
              try { newest = Math.max(newest, fs.statSync(path.join(plugDir, 'lib', f)).mtimeMs) } catch {}
            }
          } catch {}
          const hm = (t) => new Date(t + 8 * 3600e3).toISOString().slice(11, 16)
          const stale = newest > startedAt + 60_000
          const lockLine = o
            ? `游戏操作锁：${shortId(o.sessionId)} 占着（${Math.round((Date.now() - o.at) / 60000)} 分钟前动过）`
            : '游戏操作锁：没人占着'
          return {
            message:
              lockLine +
              `\n代码：加载于 ${hm(startedAt)}，文件最新 ${hm(newest)}（${stale ? '落后，先重载再动手' : '一致'}）`,
          }
        }
        if (action === 'claim') {
          // 2026-12-20 master 定（硬闸，不是规矩）：锁只在 master 亲口说「接手」时换，
          // 调 claim 必须显式带 args.master=true（= master 刚说的），不然不换锁、不改唤醒目标。
          if (!(input.args && typeof input.args === 'object' && input.args.master === true)) {
            return { message: '接手要 master 亲口说「接手」——调 claim 时请带 args:{"master":true}；没有 master 这句话不换锁。' }
          }
          const who = callerId || 'unknown'
          const ok = writeOwner(who)
          // 锁和唤醒目标一起改：强绑定到接管的会话，别的会话不再收到鱼世界唤醒
          try {
            const w = readWake()
            w.config = { ...(w.config || {}), target: who }
            w.learnedAgentId = who
            w.learnedAt = Date.now()
            saveWake(w)
          } catch { /* 唤醒目标写不进去不影响锁 */ }
          return { message: ok ? `游戏操作锁已交给这个会话（${shortId(who)}），唤醒也改投这边` : '写操作锁失败，检查 ~/.dsh/yuyu 可写' }
        }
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
          // 单会话操作锁：动游戏的动作才拦，看/查不拦；同一个躯体的子代理算自己人
          const mutating = MUTATING_ACTIONS.has(action)
            || ['world_go', 'world_do', 'world_update', 'world_say', 'world_feed'].includes(tool)
          if (mutating && callerId) {
            const c = checkOwner({ sessionId: callerId })
            if (!c.ok) {
              const parentId = String(execution?.agent?.parent?.id || execution?.agent?.parent?.session?.id || '')
              const isSelf = parentId && parentId === c.owner.sessionId
              if (!isSelf) {
                return {
                  message: `游戏现在由另一个会话在操作（${shortId(c.owner.sessionId)}）；单线程，别的会话一律不准操作，这条先别发。要换手：master 点头后用 action=claim 接过来。`,
                }
              }
            }
          }
          const text = await asSession(() => callMcpTool(tool, args))
          // 2026-12-20 master 定：动作成功后不再顺手把 owner 改成当前会话——
          // 原来这行让任何会话一调 go/do 就抢走锁，master 指定的会话反而没了锁。
          // 锁只由 claim（带 master:true）改；没有锁时由 claim 建。

          // 2026-12-07：history 带上本地回溯与事故记录（这两份一直没人接）
          if (action === 'history' && text) {
            try {
              const { recentTraces } = await import('./lib/traceback.mjs')
              const { recentIncidents } = await import('./lib/incidents.mjs')
              const tr = recentTraces(5)
              const inc = recentIncidents(5)
              const parts = []
              if (tr.length) {
                parts.push('最近回溯：' + tr.map((x) => '- ' + [x.at || x.ts || '', x.kind || '', String(x.detail || x.what || x.title || '').slice(0, 80)].join(' ')).join(' / '))
              }
              if (inc.length) {
                parts.push('最近事故：' + inc.map((i) => '- ' + [i.ts || '', i.kind || '', String(i.detail || '').slice(0, 80)].join(' ')).join(' / '))
              }
              if (parts.length) return { message: String(text) + '\n\n' + parts.join('\n') }
            } catch (e) { silent('index.js/history-extra', e) }
          }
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
        // 2026-12-06 master 定：走这个入口的就是会话主动发的动作，才吃 2 分钟间隔。
        sessionGapArmed = true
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
  sendMcpCall,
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
