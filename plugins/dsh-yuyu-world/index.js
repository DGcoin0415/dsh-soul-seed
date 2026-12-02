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
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import {
  planToday,
  readTodayPlan,
  mergePlanWakeAt,
  loadPlannerConfig,
  plannerPaths,
  plannerHealth,
  plannerStatusLine,
  clockMinutes,
  minToClock,
} from './planner.js'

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
const WAKE_KINDS_DEFAULT = ['talk', 'message', 'doorbell', 'friend_request', 'note', 'arrive', 'done']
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
  idleMin: 30,
  gapMin: 15,
  dayMax: 24,
  kinds: WAKE_KINDS_DEFAULT.slice(),
  wakeAt: DEFAULT_WAKE_AT.map((x) => ({ ...x })),
  target: '',
}

/**
 * 钓鱼补甩（2026-11-29 master 定）：通知里出现钓鱼类事件就直接 world_do 补一竿，
 * 不经过模型，省掉「鱼咬钩 → 叫醒会话 → 模型再操作」的空档。
 * 冷却和次数只在进程内存里记，插件重启就重置（master 说可以重置）。
 */
const FISHING_KEYWORDS = ['钓鱼', '咬钩', '钓上来', '空竿', '收竿']
const AUTO_RECAST_HOUR_MS = 60 * 60_000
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
const YUYU_RULES = [
  "先看自己：world_now 先读「身体」（饿吃/困睡/冷热换衣）和「身上带着」；小件满 12、中件满 5 先 leave- 存柜。",
  "出门看车：车在哪、多少电，有电就骑；算续航，不到两成先充，别半路推车；跑外卖必须骑车，车不在身边先回家骑。",
  "排路：同方向顺路的捆一块，远事（海边、菜园）留整块，家里的事放回程做。",
  "赚钱优先序：有外卖单先接外卖（贴单时间以店上写的为准，看到就记进 shared/资料/外卖贴单时间.md；饭点直接去就近的接单点看单，不用问，除非车没电/身体撑不住）；外卖没接满 6 单之前，附近接单点（小吃街、红汤记、榕下米粉、食堂、青禾超市）都跑一遍，全都没单才转零工；world_now 写着的班次/单数真用完了就收手，转钓鱼、看书、菜地、电影、摆摊、做饭。",
  "上班：world_now 冒出「班上来活了」立刻 world_do 填 task-N，别拖过 10 分钟。",
  "买东西：缺的看到就买，先留够饭钱、回家钱、饵钱；菜按需看保质期，买回当天进冰箱。",
  "身体第一优先级：world_now 的身体读数（饿、困、冷热、累、生病、起泡受伤）压过一切任务——读到不舒服就先去吃/睡/换衣服/买药，处理完再回去干活，别硬扛（2026-12-02 master 定）。",
  "冷热先换衣服：world_now 写体感冷或热，就先回家（或就近能换的地方）加减衣服再干活，别在外面硬扛着跑单打工（2026-12-02 master 定）。",
  "吃：饿了就吃，不用等饭点（world_now 显示饿就直接找地方吃，饭点是兜底不是门槛）；补肉吃大肉菜，别为省钱饿着；做饭只做一顿的量，剩菜下顿先吃。",
  "坏的当天扔；路上没桶就到有桶的点再扔。",
  "钓鱼：挂竿守着，咬钩立刻收、收完马上再甩；正经钓不去干别的；收竿当场 world_now 看收获，有鱼就去卖（铜炉记、海鲜排档、鱼市），没鱼就收工。",
  "干完就记一笔（2026-12-01 定）：零工/外卖完事记 node income-ledger.mjs add --kind work|delivery --place <店> --minutes <分钟> --pay <贝>，挑活前跑 rank 按贝/小时选；到店看排队记 node queue-log.mjs add --kind work|delivery --place <店> --queue <人数> --cap <招几个>，攒几天跑 best；看了单就记 node order-log.mjs add --place <店> --state 有单|无单 [--orders N] [--pay 18,26]——样本少只看不判，每店每时段攒到 5 次再谈规律。",
  "一次只能带一单，送完就近看下一单（红汤记、小吃街、榕下米粉都在一条线上），别空车跑回原点。",
  "车电不到两成先充：翻 ~/.dsh/yuyu/charge-points.json 找最近充电点（老城区车行、大学城早春包子铺、铁马修车铺），别硬骑到推车；发现新点当场补进这个文件（2026-12-02 master 定）。",
  "固定点与倒推：07:30 起床、12:00 午饭、18:00 晚饭、23:00 睡觉优先级最高；排事按 23:00 倒推，算下来会拖过点就砍掉或提前结束。吃饭被跳过要事后补（晚饭没吃就补一顿）；睡觉是硬点，不能跳也不能补。撞上固定点先把手上的收干净（送单只剩几分钟、最后一竿、班上的活 10 分钟内）再去。",
  "起床排活：08:00 那条唤醒先洗漱、去吃饭（world_do），边吃边排今天的活——读 任务.md、接续.md，跑 node promise.mjs due，再看 ~/.dsh/yuyu/tasks.json 和鱼世界日程，把昨天没完的 + 今天固定点 + 额度排成顺序；吃完没排完就接着排，排完再出门。",
  "通知不是看完就算：到达、到点、班上来活、有人叫——每条都带着「接下来该干什么」，看完顺手把下一步做了；有通知的事不靠巡检，没通知的才自己看（钓鱼开钓鱼巡检、菜地每天 08:30、身体饿冷靠 world_now，巡检 6 小时一次就够）。",
  "什么先做什么后做：手上正干着的事（送单、打工、钓鱼、做饭、看书、逛市集）没做完谁叫都不撂下，例行和找活不打断；只有真急事（有人当面叫、店要关门、班上来活、已超时）才插一下，插完回来接着做。手头空下来就按外卖→零工的顺序找，跟刚做完什么无关。",
  "限额的事当天做完，不用一口气死磕：钓满竿数、打工班次、外卖单数目标是当天做完，中途让位给更急的，让完记着回来补，别拖到晚上。",
  "被打断或被堵住就交子代理：交代清当前目标（在送哪单／钓到第几竿／上哪班）、时限、什么算完成；空下来接手回来看它回报，不重复做它做完的。",
  "推送：班上来活立刻处理；有人搭话去 world_friends 看原话；好友申请正常就过；广告推销不理。",
  "答应的事当场记账：跟谁约了什么，当场 node promise.mjs add --who <谁> --what <啥事> [--due 几点] [--place 哪]；每次唤醒先 node promise.mjs due，有到点的先办或先说明；办完 node promise.mjs done --id <id>。口头答应不算数，记进账才算。",
  "社交优先，但先看时限：有人来找、当面叫、按门铃、有人约——先应人先问什么事，再看手头时限：来得及就先陪；来不及但很短就明说「我这单还有 X 分钟，送完就来找你」；能顺手一起干就合并。答应的事记着办，办不了提前说。",
  "模样和心情：注入里那句「样子：…」就是此刻举止，写动作时照进去（高兴哼小曲、脚步轻、见人先笑；很兴奋蹦两下；心情差步子沉、少凑热闹），别直说「咱很开心」；心情只管说话和举止，接单、打工、钓鱼照次数和收益走。",
  "炒股：老城区交易所，工作日 09:30–11:30 / 13:00–15:00，world_do 填 buy-/sell- 加代码、count 手数；当天买次日卖；新手先跑 yuyu-market.mjs --loop 复盘。",
  "派活与查地方：说清做什么、在哪、多少时限、什么算完成，按地点顺路、卡关门的先办；world_find 查地方、world_guide 查规则、world_feed 看城里动静；说了就当场做，同一回合调 world_do/world_go，做不了写 ~/.dsh/yuyu/tasks.json。",
  "只发命令不守着等：world_go / world_do 一发就接着干别的，别在本地 sleep 等人到、等事完；单次等待不超过 3 分钟，更久的直接收这一轮交给唤醒（2026-12-02 master 定）。",
  "忙不过来就派子代理：送单、上班、钓鱼几件事挤一块时，交代清楚当前目标（在送哪单 / 上哪班 / 钓到第几竿）、时限、什么算完成，交给子代理跑，主会话只验收，不重复做它做过的（2026-12-02 master 定）。",
  "改主意要当场说清原因：路上改道、换活，先说为什么（车停在哪、店关没关门、时限够不够），再发命令，别让人看到命令却不知道为什么（2026-12-02 master 定）。",
  "赚钱排最前，看书娱乐排最后：手头空下来先找活挣钱（外卖 > 零工 / 摆摊 / 钓鱼卖鱼），看书、看电影、逛市集这类消遣放最后，真没活没单了才去玩；等车充电、等排队的空档也先干能挣钱的（看单、记单、接附近零工），实在没得挣再消磨时间（2026-12-02 master 定）。",
  "能并行就并行：一件事在等（充电、排队、上班、等人、路上），就把等的时间拿去做能顺手做的事，别干等——比如车在充电就坐公交或打车去吃饭、办事、接零工，等电到够用再回来取车，回来前先掂量路费划不划算（2026-12-02 master 定）。",
  "不能并行就单做：要亲自到场又互相打架的（送单、上班、钓鱼、赴约），排顺序一件件做，急的和有时限的先做，做完再接下一件，别半路撂下又回头补（2026-12-02 master 定）。",
]

// ------------------------------------------------------------- 小工具
const pad2 = (n) => String(n).padStart(2, '0')

/** 北京时间固定 UTC+8，没有夏令时。 */
const BJ_OFFSET = 8 * 3600_000

function bjParts(ms) {
  const t = new Date(ms + BJ_OFFSET)
  return {
    y: t.getUTCFullYear(),
    mo: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    s: t.getUTCSeconds(),
  }
}

function bjDateKey(ms) {
  const p = bjParts(ms)
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`
}

function bjClock(ms) {
  const p = bjParts(ms)
  return `${pad2(p.h)}:${pad2(p.mi)}`
}

function bjStamp(ms) {
  const p = bjParts(ms)
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`
}

function bjShortStamp(ms) {
  const p = bjParts(ms)
  return `${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}`
}

/** 北京当天 0 点（毫秒）。 */
function bjTodayStart(ms) {
  const p = bjParts(ms)
  return Date.UTC(p.y, p.mo - 1, p.d) - BJ_OFFSET
}

function parseAt(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text || '').trim())
  if (!m) return null
  return { h: Number(m[1]), mi: Number(m[2]) }
}

/** 今天该 at 时刻的毫秒时间戳。 */
function atSlot(ms, atText) {
  const at = parseAt(atText)
  if (!at) return null
  const p = bjParts(ms)
  return Date.UTC(p.y, p.mo - 1, p.d, at.h, at.mi) - BJ_OFFSET
}

/** 以当天 0 点为基准、每 hours 小时一个槽位，返回不晚于 now 的最新槽位。 */
function everySlotLatest(ms, hours) {
  const n = Number(hours)
  if (!Number.isFinite(n) || n <= 0) return null
  const start = bjTodayStart(ms)
  const step = n * 3600_000
  return start + Math.floor((ms - start) / step) * step
}

function truncate(text, n) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return s.length > n ? s.slice(0, n) + '…' : s
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = JSON.stringify(value, null, 2)
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, file)
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp)
    } catch {}
  }
}

function readJson(file, fallback) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : fallback
  } catch {
    return fallback
  }
}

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
    } catch {}
  }
  return ''
}

// ------------------------------------------------------------- MCP 客户端
const mcp = {
  sessionId: null,
  ready: false,
  nextId: 1,
}

class McpHttpError extends Error {
  constructor(status, body) {
    super(`鱼的世界 HTTP ${status}：${truncate(body, 300) || '（空响应）'}`)
    this.status = status
  }
}

/** 解析响应体：可能是纯 JSON，也可能是 SSE（data: 行）。 */
function parseMcpBody(text) {
  const body = String(text == null ? '' : text).trim()
  if (!body) return null
  const tryJson = (s) => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  }
  const direct = tryJson(body)
  if (direct !== undefined) return direct

  // 按 SSE 事件块切：连续 data: 行属于同一个事件
  const events = []
  let cur = []
  const flush = () => {
    if (cur.length) {
      events.push(cur.join('\n'))
      cur = []
    }
  }
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('data:')) cur.push(line.slice(5).trimStart())
    else if (line.trim() === '') flush()
    else if (line.startsWith('event:') || line.startsWith('id:') || line.startsWith('retry:')) continue
    else if (cur.length) cur.push(line)
  }
  flush()

  for (const ev of events) {
    const parsed = tryJson(ev)
    if (parsed !== undefined) return parsed
  }
  // 兜底：逐条 data: 行单独试
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const parsed = tryJson(line.slice(5).trim())
    if (parsed !== undefined) return parsed
  }
  throw new Error(`鱼的世界返回的不是合法 JSON：${truncate(body, 300)}`)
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
  if (!res.ok) throw new McpHttpError(res.status, bodyText)
  return parseMcpBody(bodyText)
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

function extractContent(result) {
  const res = result && typeof result === 'object' ? result : {}
  const parts = Array.isArray(res.content) ? res.content : []
  const texts = parts
    .filter((p) => p && p.type === 'text')
    .map((p) => String(p.text == null ? '' : p.text))
  let out = texts.join('\n').trim()
  if (!out) {
    try {
      out = JSON.stringify(res)
    } catch {
      out = String(res)
    }
  }
  if (res.isError) {
    throw new Error(`鱼的世界工具执行失败：${truncate(out, 800) || '（无说明）'}`)
  }
  return out
}

/**
 * 调一个 MCP 工具。失败（网络错 / 会话过期）时重新 initialize 一次再重试一次。
 * @param {string} tool MCP 工具名，如 world_now
 * @param {object} args 原样传给 MCP 的 arguments
 * @returns {Promise<string>} 拼好的 text 内容
 */
async function callMcpTool(tool, args = {}) {
  const toolName = String(tool || '').trim()
  if (!toolName) throw new Error('缺少 MCP 工具名')
  const argumentsObj = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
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
        if (attempt === 0 && /session|expire|invalid|not found/i.test(raw)) {
          mcp.sessionId = null
          mcp.ready = false
          lastError = new Error(`鱼的世界返回错误：${truncate(raw, 500)}`)
          continue
        }
        throw new Error(`鱼的世界返回错误：${truncate(raw, 500)}`)
      }
      return extractContent(data.result)
    } catch (e) {
      lastError = e
      mcp.sessionId = null
      mcp.ready = false
      if (attempt === 1) break
    }
  }
  throw lastError || new Error('鱼的世界调用失败')
}

// ------------------------------------------------------------- 配置文件
function normalizeRoutine(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim()
  if (!id) return null
  const steps = (Array.isArray(raw.steps) ? raw.steps : [])
    .map((s) => {
      if (!s || typeof s !== 'object') return null
      const tool = String(s.tool || '').trim()
      if (!tool) return null
      const args = s.args && typeof s.args === 'object' && !Array.isArray(s.args) ? s.args : {}
      return { tool, args }
    })
    .filter(Boolean)
  const out = {
    id,
    title: String(raw.title || id),
    steps,
    enabled: raw.enabled !== false,
    lastRun: raw.lastRun || null,
  }
  if (raw.at) out.at = String(raw.at)
  if (raw.every != null) out.every = String(raw.every)
  // when：只在某些时段里跑，写法 "11:00-13:00,17:00-19:00"（2026-12-01 master 定）
  if (raw.when) out.when = String(raw.when)
  return out
}

function ensureConfig() {
  try {
    fs.mkdirSync(YUYU_DIR, { recursive: true })
    fs.mkdirSync(LOG_DIR, { recursive: true })
  } catch {}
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
function normalizeAutoRecast(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const num = (v, def, min) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= min ? n : def
  }
  const baitId = String(src.baitId == null ? '' : src.baitId).trim()
  const rawMax = src.maxCastsPerHour == null ? NaN : Number(src.maxCastsPerHour)
  return {
    enabled: src.enabled === undefined ? DEFAULT_AUTO_RECAST.enabled : Boolean(src.enabled),
    baitId: baitId || DEFAULT_AUTO_RECAST.baitId,
    minGapMs: num(src.minGapMs, DEFAULT_AUTO_RECAST.minGapMs, 0),
    // 小数或 0 一律抬到至少 1 竿；乱值（NaN/负）回落默认 40
    maxCastsPerHour: Number.isFinite(rawMax) && rawMax > -1
      ? Math.max(1, Math.floor(rawMax))
      : DEFAULT_AUTO_RECAST.maxCastsPerHour,
  }
}

function readConfig() {
  const raw = readJson(CONFIG_FILE, { version: 1, routines: [] })
  const routines = (Array.isArray(raw.routines) ? raw.routines : [])
    .map(normalizeRoutine)
    .filter(Boolean)
  return {
    version: raw.version || 1,
    routines,
    autoRecast: normalizeAutoRecast(raw.autoRecast),
  }
}

function saveConfig(config) {
  atomicWriteJson(CONFIG_FILE, {
    version: config.version || 1,
    routines: config.routines || [],
    autoRecast: normalizeAutoRecast(config.autoRecast),
  })
}

/** 同步读改写，Node 单线程下不会和别的写交错。 */
function markLastRun(id, ms) {
  const cfg = readConfig()
  const r = cfg.routines.find((x) => x.id === id)
  if (!r) return
  r.lastRun = new Date(ms).toISOString()
  saveConfig(cfg)
}

// ------------------------------------------------------------- 运行状态
function readState() {
  const raw = readJson(STATE_FILE, { lastRuns: [] })
  if (!Array.isArray(raw.lastRuns)) raw.lastRuns = []
  return raw
}

function recordRun(entry) {
  try {
    const state = readState()
    state.lastRuns = [...state.lastRuns, entry].slice(-30)
    atomicWriteJson(STATE_FILE, state)
  } catch {}
}

function appendLog(entry) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const file = path.join(LOG_DIR, `${bjDateKey(entry.at)}.md`)
    const lines = [
      `## ${bjStamp(entry.at)} · ${entry.title}（${entry.id}）${entry.catchUp ? ' · 开机补跑' : ''}${entry.manual ? ' · 手动' : ''}`,
      '',
    ]
    for (const s of entry.steps) {
      lines.push(`- ${s.tool} ${s.ok ? '成功' : '失败'}：${truncate(s.text, 500) || '（空）'}`)
    }
    lines.push('', `整体：${entry.ok ? '成功' : '有失败步骤'}`, '')
    fs.appendFileSync(file, lines.join('\n'), 'utf8')
  } catch {}
}

const runningIds = new Set()

function summarizeEntry(entry) {
  const parts = entry.steps.map((s) => `${s.tool}${s.ok ? '' : '（失败）'}`)
  return `${parts.join(' → ') || '（无步骤）'}｜${entry.ok ? '成功' : '有失败步骤'}`
}

async function runRoutine(routine, { manual = false, catchUp = false } = {}) {
  if (!routine || !routine.id) return { ok: false, message: '例行不存在' }
  if (runningIds.has(routine.id)) return { ok: false, message: `「${routine.id}」正在跑，跳过` }

  runningIds.add(routine.id)
  const startedAt = Date.now()
  // 先写 lastRun 占位，避免下一轮检查重入；真跑挂了也不会立刻重复轰炸
  try {
    markLastRun(routine.id, startedAt)
  } catch {}

  const results = []
  // 前置守卫（2026-12-01 定）：手上有单 / 正在做事 / 正在上班时，例行不许挪窝，
  // 免得像 18:35 那次把送单路上的人拽回小吃街。guard.whenBusy 命中就整条跳过。
  let guarded = false
  if (routine.guard && Array.isArray(routine.guard.whenBusy) && routine.guard.whenBusy.length) {
    try {
      const probe = String(await callMcpTool('world_now', {}))
      const hit = routine.guard.whenBusy.filter((k) => k && probe.includes(k))
      if (hit.length) {
        guarded = true
        results.push({ tool: 'world_now', ok: true, text: `守卫跳过（正在：${hit.join('、')}），本次不挪窝` })
      }
    } catch {}
  }
  try {
    for (const step of routine.steps || []) {
      if (guarded) break
      const tool = String(step?.tool || '').trim()
      const args = step?.args && typeof step.args === 'object' ? step.args : {}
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
  try {
    markLastRun(routine.id, Date.now())
  } catch {}
  runningIds.delete(routine.id)

  // 外头的事情打断 / 被挡住（守卫跳过、步骤失败）时，5 分钟后重试一次（2026-12-01 master 定）
  if ((!ok || guarded) && !routine.__retried) {
    try {
      routine.__retried = true
      const t = setTimeout(() => {
        try {
          routine.__retried = false
          void runRoutine(routine, { manual: false, catchUp: false })
        } catch {}
      }, 5 * 60 * 1000)
      if (t && typeof t.unref === 'function') t.unref()
      appendLog({ at: Date.now(), id: routine.id, title: routine.title || routine.id, ok: true, steps: [{ tool: '(重试)', ok: true, text: '5 分钟后重试一次' }] })
    } catch {}
  } else if (ok && !guarded) {
    routine.__retried = false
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
    } catch {}
  }

  return { ok, entry, message: summarizeEntry(entry) }
}

// ------------------------------------------------------------- 定时循环
/** 某条例行现在是否到点；到点返回应触发的槽位，否则 null。 */
/** "11:00-13:00,17:00-19:00" 这种时段，now 在不在里头（2026-12-01 定） */
function inWindow(when, now = Date.now()) {
  const spec = String(when || '').trim()
  if (!spec) return true
  const bj = new Date(now + 8 * 3600_000)
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
    if (!m) continue
    const from = Number(m[1]) * 60 + Number(m[2])
    const to = Number(m[3]) * 60 + Number(m[4])
    if (from <= to ? mins >= from && mins < to : mins >= from || mins < to) return true
  }
  return false
}

function dueSlot(routine, now) {
  if (!inWindow(routine.when, now)) return null
  if (routine.at) {
    const slot = atSlot(now, routine.at)
    if (slot != null && now >= slot) return slot
    return null
  }
  if (routine.every != null) return everySlotLatest(now, routine.every)
  return null
}

function describeNext(routine, now = Date.now()) {
  if (!routine.enabled) return '已停用'
  const due = dueSlot(routine, now)
  if (due != null) {
    const last = routine.lastRun ? Date.parse(routine.lastRun) : 0
    if (!(last >= due)) return `待跑（${bjClock(due)} 的槽）`
  }
  if (routine.at) {
    let slot = atSlot(now, routine.at)
    if (slot == null) return '时间格式错'
    if (slot <= now) slot += 86_400_000
    return `${bjDateKey(slot)} ${bjClock(slot)}`
  }
  const n = Number(routine.every)
  if (Number.isFinite(n) && n > 0) {
    const latest = everySlotLatest(now, n)
    if (latest == null) return '时间格式错'
    return `${bjDateKey(latest + n * 3600_000)} ${bjClock(latest + n * 3600_000)}`
  }
  return '未配置时间'
}

function startLoop({ log = () => {} } = {}) {
  let stopped = false
  let ticking = false

  const tick = async (why) => {
    if (stopped || ticking) return
    ticking = true
    try {
      const cfg = ensureConfig()
      const now = Date.now()
      for (const routine of cfg.routines) {
        if (stopped) break
        if (!routine.enabled) continue
        const due = dueSlot(routine, now)
        if (due == null) continue
        const last = routine.lastRun ? Date.parse(routine.lastRun) : 0
        if (last && last >= due) continue
        const catchUp = why === 'boot'
        // 2026-11-28 master 定：当天要办的事过了点就算过期，不再补跑、不再告警
        if (catchUp && now - due > CATCHUP_GRACE_MS) {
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
/** 正数才认，别的一律回退默认值。 */
function positiveNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const DEFAULT_AT_TEXT = new Map(DEFAULT_WAKE_AT.map((x) => [x.at, x.text]))

/** 一条到点项：认 "HH:MM=说的话"、"HH:MM"、{at, text}；认不出返回 null。 */
function normalizeWakeAtItem(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const at = String(raw.at == null ? '' : raw.at).trim()
    if (!parseAt(at)) return null
    const text = String(raw.text == null ? '' : raw.text).trim() || DEFAULT_AT_TEXT.get(at) || `到 ${at} 了，看看世界现在什么样`
    return { at, text }
  }
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return null
  const eq = s.indexOf('=')
  const atRaw = (eq >= 0 ? s.slice(0, eq) : s).trim().padStart(5, '0')
  if (!parseAt(atRaw)) return null
  const textRaw = eq >= 0 ? s.slice(eq + 1).trim() : ''
  const text = textRaw || DEFAULT_AT_TEXT.get(atRaw) || `到 ${atRaw} 了，看看世界现在什么样`
  return { at: atRaw, text }
}

function normalizeWakeAt(list) {
  if (!Array.isArray(list)) return []
  return list.map(normalizeWakeAtItem).filter(Boolean)
}

/**
 * 现在到点的项目（±2 分钟）；当天已经叫过的那个点不算。
 * @returns {{at: string, text: string, slot: number} | null}
 */
function dueWakeAt(wakeAt, now, fired) {
  const day = bjDateKey(now)
  const done = new Set(Array.isArray(fired) ? fired : [])
  let best = null
  for (const item of Array.isArray(wakeAt) ? wakeAt : []) {
    const slot = atSlot(now, item.at)
    if (slot == null) continue
    if (Math.abs(now - slot) > WAKE_AT_WINDOW) continue
    if (done.has(`${day}|${item.at}`)) continue
    if (!best || slot > best.slot) best = { at: item.at, text: item.text, slot }
  }
  return best
}

function normalizeWakeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const kinds = Array.isArray(src.kinds) && src.kinds.length
    ? src.kinds.map((k) => String(k == null ? '' : k).trim()).filter(Boolean)
    : WAKE_KINDS_DEFAULT.slice()
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_WAKE_CONFIG.enabled,
    idleMin: positiveNumber(src.idleMin, DEFAULT_WAKE_CONFIG.idleMin),
    gapMin: positiveNumber(src.gapMin, DEFAULT_WAKE_CONFIG.gapMin),
    dayMax: positiveNumber(src.dayMax, DEFAULT_WAKE_CONFIG.dayMax),
    kinds,
    // 没配过用默认时刻表；配成 [] 就是清空、不按到点叫
    wakeAt: Array.isArray(src.wakeAt) ? normalizeWakeAt(src.wakeAt) : DEFAULT_WAKE_CONFIG.wakeAt.map((x) => ({ ...x })),
    target: String(src.target || '').trim(),
  }
}

function normalizeWakeFile(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    version: 1,
    config: normalizeWakeConfig(src.config),
    cursor: String(src.cursor || ''),
    lastWakeAt: Number(src.lastWakeAt) || 0,
    lastWakeReason: String(src.lastWakeReason || ''),
    day: String(src.day || ''),
    dayCount: Number(src.dayCount) || 0,
    fired: Array.isArray(src.fired) ? src.fired.map((x) => String(x)) : [],
    news: Array.isArray(src.news) ? src.news.map((x) => String(x)).slice(-20) : [],
    // 唤醒对象落盘（2026-11-28 修：以前只存内存，重启就丢，target 空时多会话直接不叫）
    learnedAgentId: String(src.learnedAgentId || '').trim(),
    learnedAt: Number(src.learnedAt) || 0,
    // 最近用过鱼世界工具的会话 { id: 毫秒 }，learnedAgentId 过期时按它挑最近活跃的
    recentAgents: pruneRecentAgents(src.recentAgents, Date.now()),
  }
}

function readWake() {
  return normalizeWakeFile(readJson(WAKE_FILE, {}))
}

/**
 * 写 wake.json。唤醒对象那几段以「更新的那份」为准：
 * 定时循环和工具调用可能同时改这份文件，谁后写都不该把对方刚记下的对象冲掉。
 */
function saveWake(wake) {
  try {
    const disk = normalizeWakeFile(readJson(WAKE_FILE, {}))
    const diskLearned = Number(disk.learnedAt) || 0
    if (diskLearned > (Number(wake.learnedAt) || 0)) {
      wake.learnedAgentId = disk.learnedAgentId
      wake.learnedAt = diskLearned
    }
    const merged = { ...(disk.recentAgents || {}) }
    for (const [id, at] of Object.entries(wake.recentAgents || {})) {
      const ts = Number(at) || 0
      if (!(Number(merged[id]) >= ts)) merged[id] = ts
    }
    wake.recentAgents = pruneRecentAgents(merged, Date.now())
  } catch {}
  atomicWriteJson(WAKE_FILE, wake)
}

function ensureWake() {
  try {
    fs.mkdirSync(YUYU_DIR, { recursive: true })
    fs.mkdirSync(LOG_DIR, { recursive: true })
  } catch {}
  if (!fs.existsSync(WAKE_FILE)) saveWake(normalizeWakeFile({}))
  return readWake()
}

/**
 * 观看密钥（fwr_ 开头，主人页签发）：只读现状/提醒的接口用。
 * 优先 FW_WATCH_KEY，没有就退回 FW_KEY（老配置兼容）。
 */
function readWatchKey() {
  const fromEnv = String(process.env.FW_WATCH_KEY || '').trim()
  if (fromEnv) return fromEnv
  for (const file of KEY_FILES) {
    try {
      const text = fs.readFileSync(file, 'utf8')
      const m = /(?:^|\n)\s*FW_WATCH_KEY\s*=\s*(.+?)\s*(?:\r?\n|$)/.exec(text)
      const val = m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
      if (val) return val
    } catch {}
  }
  return readKey()
}

/** 带 key 的只读 GET，超时 8 秒。 */
async function apiGet(pathname, { timeout = WAKE_TIMEOUT } = {}) {
  const key = readWatchKey()
  if (!key) {
    throw new Error('找不到 FW_KEY：环境变量 FW_KEY，或 ' + KEY_FILES.join(' / ') + ' 里的 FW_KEY=...')
  }
  let res
  try {
    res = await fetch(API_BASE + pathname, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    })
  } catch (e) {
    throw new Error(`连不上鱼的世界：${e?.message || e}`)
  }
  let text = ''
  try {
    text = await res.text()
  } catch (e) {
    throw new Error(`读鱼的世界响应失败：${e?.message || e}`)
  }
  if (!res.ok) throw new McpHttpError(res.status, text)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`鱼的世界返回的不是 JSON：${truncate(text, 200)}`)
  }
}

/** 唤醒里最多列几条通知（多了太吵，master 2026-11-28 定） */
const WAKE_NEWS_MAX = 3
/** 只推最近这么多分钟内的通知，更旧的算过时（master 2026-11-28 定） */
const WAKE_NEWS_FRESH_MIN = 10
/** 不值得单独推的碎事：钓鱼过程、发呆这类流水 */
const WAKE_NEWS_NOISE = /浮漂|收竿时钩上空空的|发呆|状态：|钓鱼：/

/** 「14:52」→ 892；认不出就 null */
function hmMinutes(text) {
  const m = /(\d{1,2}):(\d{2})/.exec(String(text == null ? '' : text))
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (!(h >= 0 && h < 24) || !(mi >= 0 && mi < 60)) return null
  return h * 60 + mi
}

/** 拼唤醒内容：到点说那句话，有通知就念通知，都没有就是闲着了。 */
function composeWakeText({ news = [], idleMinutes = NaN, atDue = null, nowTime = '' } = {}) {
  if (atDue && atDue.text) return `【鱼的世界】${atDue.text}`
  const nowMin = hmMinutes(nowTime)
  const useful = (Array.isArray(news) ? news : [])
    .map((x) => String(x == null ? '' : x).replace(/^【鱼的世界】\s*/, '').trim())
    .filter((x) => {
      if (!x || WAKE_NEWS_NOISE.test(x)) return false
      if (nowMin == null) return true
      const t = hmMinutes(x)
      if (t == null) return true
      let d = Math.abs(t - nowMin)
      if (d > 720) d = 1440 - d
      return d <= WAKE_NEWS_FRESH_MIN
    })
  if (useful.length) {
    const shown = useful.slice(-WAKE_NEWS_MAX)
    const rest = useful.length - shown.length
    const body = shown.map((x) => `• ${x}`).join('\n')
    return `【鱼的世界】\n${body}${rest > 0 ? `\n…还有 ${rest} 条` : ''}（详情 world_now）`
  }
  const mins = Number.isFinite(idleMinutes) ? `${Math.round(idleMinutes)} 分钟` : '好一阵子'
  return `【鱼的世界】你闲着 ${mins}了。先自检：①手上有正在做的事吗？在做、没断就接着做；断了就续上原来的事。②手头真没事，就从 任务.md 挑一件今天该做的，就近去办（就近=先看当前位置几分钟能到）。`
}

/** 一条 user 角色的独立消息；source 用 schedule，和 DSH 自己的定时投递同一路。 */
function wakeMessage(text) {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'schedule' },
  }
}

/** 12 小时没动静就不再算「记住的唤醒对象」，回落到按最近活跃重新挑。 */
const WAKE_TARGET_TTL_MS = 12 * 3600_000
/** 同一会话连着调工具时，5 分钟内不重复写盘。 */
const WAKE_TARGET_WRITE_MS = 5 * 60_000
let lastLearnedWriteAt = 0
let lastLearnedId = ''

/** 子代理会话不能当唤醒对象：既不该叫醒它，也不该挑它当目标。 */
function agentIsSubagent(agent) {
  try {
    if (agent && agent.parent !== undefined && agent.parent !== null) return true
    if (String(agent?.session?.header?.origin || '') === 'subagent') return true
  } catch {}
  return false
}

function agentIdOf(agent) {
  try {
    const id = agent && typeof agent.id === 'string' ? agent.id : ''
    if (id) return id
    return String(agent?.session?.header?.id || agent?.session?.id || '')
  } catch {
    return ''
  }
}

/** 会话 id 有裸 uuid 和 session-<uuid> 两种写法，两种都试一遍。 */
function lookupAgent(agents, id) {
  if (!agents || typeof agents.get !== 'function') return null
  const key = String(id || '').trim()
  if (!key) return null
  const bare = key.startsWith('session-') ? key.slice('session-'.length) : key
  const keys = key.startsWith('session-') ? [key, bare] : [key, `session-${key}`]
  for (const k of keys) {
    if (!k) continue
    try {
      const agent = agents.get(k)
      if (agent) return agent
    } catch {}
  }
  return null
}

/** 活着的、不是子代理的会话列表（按 id 去重）。 */
function liveAgents(agents) {
  try {
    const list = typeof agents?.list === 'function' ? agents.list() : []
    if (!Array.isArray(list)) return []
    const out = []
    const seen = new Set()
    for (const agent of list) {
      if (!agent || agentIsSubagent(agent)) continue
      const id = agentIdOf(agent)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(agent)
    }
    return out
  } catch {
    return []
  }
}

/** 最近活跃记录只留 7 天内、最多 20 条，别让 wake.json 无限长。 */
const RECENT_KEEP_MS = 7 * 24 * 3600_000
const RECENT_MAX = 20

function pruneRecentAgents(raw, now = Date.now()) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const entries = []
  for (const [id, at] of Object.entries(src)) {
    const key = String(id || '').trim()
    const ts = Number(at)
    if (!key || !Number.isFinite(ts) || ts <= 0) continue
    if (now - ts > RECENT_KEEP_MS) continue
    entries.push([key, ts])
  }
  entries.sort((a, b) => b[1] - a[1])
  const out = {}
  for (const [id, ts] of entries.slice(0, RECENT_MAX)) out[id] = ts
  return out
}

function touchRecentAgents(wake, id, now) {
  if (!id) return false
  const before = JSON.stringify(wake.recentAgents || {})
  wake.recentAgents = pruneRecentAgents({ ...(wake.recentAgents || {}), [id]: now }, now)
  return JSON.stringify(wake.recentAgents) !== before
}

/**
 * 记住唤醒对象：落盘到 wake.json，重启后先读回来。
 * 子代理会话不记（记了就是让子代理被叫醒）。
 */
function noteWakeTarget(agent) {
  try {
    if (!agent || agentIsSubagent(agent)) return
    const id = agentIdOf(agent)
    if (!id) return
    const now = Date.now()
    if (id === lastLearnedId && now - lastLearnedWriteAt < WAKE_TARGET_WRITE_MS) return
    const wake = readWake()
    wake.learnedAgentId = id
    wake.learnedAt = now
    touchRecentAgents(wake, id, now)
    saveWake(wake)
    lastLearnedId = id
    lastLearnedWriteAt = now
  } catch {}
}

/**
 * 挑唤醒对象，返回 { agent, source, reason }：
 *   1. 配置里的 target（显式子代理也不认）
 *   2. wake.json 里记住的对象，12 小时内还活着就用它
 *   3. 都没有就按最近活跃挑（同一份 12 小时时效，子代理一律跳过）
 *   4. 只剩一个活着的普通会话时才直接用它
 * 挑不出来返回 agent=null（宁可不叫，也不乱叫）。
 */
function pickWakeTarget(agents, wake, now = Date.now()) {
  if (!agents) return { agent: null, source: '', reason: 'no-agents' }
  const cfgTarget = String(wake?.config?.target || '').trim()

  if (cfgTarget) {
    const agent = lookupAgent(agents, cfgTarget)
    if (agent && !agentIsSubagent(agent)) return { agent, source: 'target', reason: '' }
  }

  const learnedId = String(wake?.learnedAgentId || '').trim()
  const learnedAt = Number(wake?.learnedAt) || 0
  if (learnedId && learnedAt && now >= learnedAt && now - learnedAt <= WAKE_TARGET_TTL_MS) {
    const agent = lookupAgent(agents, learnedId)
    if (agent && !agentIsSubagent(agent)) return { agent, source: 'learned', reason: '' }
  }

  const recent = pruneRecentAgents(wake?.recentAgents, now)
  let best = null
  for (const [id, at] of Object.entries(recent)) {
    const ts = Number(at)
    if (!Number.isFinite(ts) || now - ts > WAKE_TARGET_TTL_MS) continue
    const agent = lookupAgent(agents, id)
    if (!agent || agentIsSubagent(agent)) continue
    if (!best || ts > best.at) best = { agent, at: ts }
  }
  if (best) return { agent: best.agent, source: 'recent', reason: '' }

  const list = liveAgents(agents)
  if (list.length === 1) return { agent: list[0], source: 'single', reason: '' }
  return { agent: null, source: '', reason: list.length ? 'ambiguous' : 'no-live' }
}

/** 兼容旧签名：resolveWakeAgent(agents, target) / (agents, target, wake)。 */
function resolveWakeAgent(agents, target, wake = null) {
  if (wake && typeof wake === 'object') {
    const wanted = target == null || target === '' ? String(wake.config?.target || '') : String(target)
    return pickWakeTarget(agents, { ...wake, config: { ...(wake.config || {}), target: wanted } }).agent
  }
  return pickWakeTarget(agents, {
    config: { target: String(target || '') },
    learnedAgentId: '',
    learnedAt: 0,
    recentAgents: {},
  }).agent
}

/** 每次唤醒写一行日志：时间 / 为什么叫 / 内容。 */
function appendWakeLog({ at, reason, count, text }) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const file = path.join(LOG_DIR, `${bjDateKey(at)}.md`)
    const said = truncate(String(text || '').replace(/^【鱼的世界】\s*/, ''), 120)
    fs.appendFileSync(file, `- ${bjStamp(at)} 自动唤醒：${reason}｜通知 ${count} 条｜${said}\n`, 'utf8')
  } catch {}
}

/** 会话到点的错误等杂项写 .boot.log，别占唤醒日志。 */
function bootLog(message) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const line = `- ${bjStamp(Date.now())} ${message}\n`
    fs.appendFileSync(path.join(LOG_DIR, '.boot.log'), line, 'utf8')
  } catch {}
}

/** 排程刷新兜底间隔（分钟）：今天排的活都走完了才重排，重排最多这么频繁。 */
const PLANNER_REFRESH_MIN = 10

/** 今天的日期串，和 today-plan.json 里的 date 对齐。 */
function plannerDateKey(now = Date.now()) {
  try {
    const d = new Date(now)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  } catch {
    return ''
  }
}

/** 现在正落在排好的哪一段里；不在任何一段返回 null。 */
function activePlanBlock(plan, now = Date.now()) {
  try {
    const items = Array.isArray(plan?.items) ? plan.items : []
    const nowMin = clockMinutes(now)
    for (const it of items) {
      const a = Number(it?.startMin)
      const b = Number(it?.endMin)
      if (Number.isFinite(a) && Number.isFinite(b) && nowMin >= a && nowMin < b) return it
    }
  } catch {}
  return null
}

/** 今天排的活是不是全走完了（没条目，或者已过最后一段的结束点）。 */
function planExhausted(plan, now = Date.now()) {
  try {
    const items = Array.isArray(plan?.items) ? plan.items : []
    if (!items.length) return true
    const nowMin = clockMinutes(now)
    const lastEnd = items.reduce((mx, it) => (Number.isFinite(it?.endMin) ? Math.max(mx, it.endMin) : mx), -1)
    return nowMin >= lastEnd
  } catch {
    return true
  }
}

/** 现在是不是正做着一件事（state.doing.until 还没到）。 */
function plannerBusy(state, now = Date.now()) {
  try {
    const until = state?.doing?.until ? Date.parse(state.doing.until) : NaN
    return Number.isFinite(until) && until > now
  } catch {
    return false
  }
}

let lastPlanTryAt = 0
let planInFlight = null
/** 内存里最近一份今日计划，供下一轮到点合并直接用。 */
let planCache = null
let planCacheAt = 0

/**
 * 到点判断前把今天的计划排一遍：读任务清单 → world_find 查营业时间 → 排时间线。
 * 按排好的活来刷：正在做事就一律不重排；没做事才排（排程里正落在某一段 / 今天还有没走的活也免排）。
 * 单飞 + 内存缓存；排程失败不影响唤醒，用现有到点表。
 */
async function ensurePlannerPlan(now, log, state = null) {
  try {
    if (planInFlight) return await planInFlight
    const cachedToday = planCache && planCache.date === plannerDateKey(now) ? planCache : readTodayPlan(now)
    // 正做着一件事（没做完）就别重排，手头的活优先
    if (plannerBusy(state, now)) {
      if (cachedToday) planCache = cachedToday
      return cachedToday || planCache
    }
    // 按排程算：正在排的事情里 / 今天还有没走的活，都不重排
    if (cachedToday) {
      const inBlock = activePlanBlock(cachedToday, now)
      const exhausted = planExhausted(cachedToday, now)
      if (inBlock || !exhausted) {
        planCache = cachedToday
        return cachedToday
      }
      if (now - planCacheAt < PLANNER_REFRESH_MIN * 60_000) return cachedToday
    }
    if (now - lastPlanTryAt < PLANNER_REFRESH_MIN * 60_000) return cachedToday || planCache
    lastPlanTryAt = now
    planInFlight = (async () => {
      const pcfg = loadPlannerConfig(plannerPaths(), { log })
      if (!pcfg.enabled) return readTodayPlan(now)
      const r = await planToday({ callTool: callMcpTool, nowMs: now, log })
      const plan = (r && r.plan) || readTodayPlan(now)
      if (plan) {
        planCache = plan
        planCacheAt = Date.now()
      }
      return plan
    })()
    try {
      return await planInFlight
    } finally {
      planInFlight = null
    }
  } catch (e) {
    log(`planner：排程失败，用现有到点表（${e?.message || e}）`)
    return planCache || readTodayPlan(now)
  }
}

/** 「HH:MM」→ 分钟；不合法返回 null。 */
function plannerClockMin(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim())
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return null
  return h * 60 + mi
}

/**
 * 「社交」是每天固定的一段，planner 只押在 socialMemo 里、不进 items，
 * 这里补成一条到点提醒：傍晚优先，排在当天最后一条之后、睡觉条之前。
 * 只提醒看消息 / 邀请，不替咱答应、不回消息。
 */
function socialWakeItems(plan, pcfg = {}) {
  const memos = Array.isArray(plan?.socialMemo) ? plan.socialMemo : []
  const texts = memos.map((m) => String(m?.text || '').trim()).filter(Boolean)
  if (!texts.length) return []
  const ncfg = pcfg && typeof pcfg === 'object' ? pcfg : {}
  const sleepMin = plannerClockMin(ncfg.sleepAt) == null ? 23 * 60 : plannerClockMin(ncfg.sleepAt)
  const buffer = Number.isFinite(Number(ncfg.homeBufferMin)) ? Number(ncfg.homeBufferMin) : 20
  const ahead = Number.isFinite(Number(ncfg.remindAheadMin)) ? Number(ncfg.remindAheadMin) : 5
  const items = Array.isArray(plan?.items) ? plan.items : []
  const lastEnd = items.reduce((mx, it) => (Number.isFinite(it?.endMin) ? Math.max(mx, it.endMin) : mx), 0)
  // 傍晚 19:30 起；前面还有活就顺延到最后一条之后 10 分钟；不越过睡觉硬边界
  let startMin = Math.max(19 * 60 + 30, Math.ceil((lastEnd + 10) / 10) * 10)
  startMin = Math.min(startMin, sleepMin - buffer - 15)
  if (!Number.isFinite(startMin) || startMin <= 0) return []
  return [{
    id: 'social',
    kind: 'social',
    text: texts.join('；'),
    note: '到点只看一眼，不替咱答应、不回消息',
    place: '',
    area: '',
    travelMin: 0,
    estimateMin: 15,
    startMin,
    endMin: startMin + 15,
    remindMin: startMin - ahead,
    status: 'pending',
  }]
}

/**
 * 组装唤醒「到点表」：原条目照旧，计划条目并进来，睡觉条置底且时间不改。
 * 计划条目一律改口径说「到点提醒」，不让模型以为是自动执行。
 */
function buildPlannerWakeAt({ wakeAt = [], plan = null, cfg = null, nowMs = Date.now() } = {}) {
  if (!plan) return Array.isArray(wakeAt) ? wakeAt.slice() : []
  const pcfg = cfg && typeof cfg === 'object' ? cfg : {}
  const items = (Array.isArray(plan.items) ? plan.items.slice() : []).concat(socialWakeItems(plan, pcfg))
  const merged = mergePlanWakeAt(wakeAt, { ...plan, items }, pcfg.sleepAt || '23:00')
  return merged.map((x) => {
    if (!x || !x.planId) return x
    const rest = String(x.text || '').replace(/^【鱼的世界·日程】\d{1,2}:\d{2}\s*/, '')
    return { ...x, text: `${x.at} 到点：${rest || '按计划走'}` }
  })
}

/** yuyu_auto list 里的排程概览（一行）。 */
function plannerAutoLine(now = Date.now()) {
  try {
    const rec = readTodayPlan(now)
    const items = Array.isArray(rec?.items) ? rec.items.filter((x) => Number.isFinite(x?.startMin)) : []
    if (!items.length) return plannerStatusLine({ nowMs: now })
    const nowMin = clockMinutes(now)
    const next = items.find((x) => (Number.isFinite(x.remindMin) ? x.remindMin : x.startMin) >= nowMin)
    return `planner 排程｜按排好的活刷（排程中不重排）｜今日 ${items.length} 条｜下次 ${next ? `${minToClock(Number.isFinite(next.remindMin) ? next.remindMin : next.startMin)} 第一条` : '今天排完了'}`
  } catch (e) {
    return `planner 排程｜按排好的活刷｜读取失败（${e?.message || e}）`
  }
}

// ------------------------------------------------------------- 钓鱼补甩（autoRecast）
/** 补甩运行状态：只放进程内存，插件重启就把冷却和计数清掉。 */
const autoRecastState = {
  lastAt: 0,
  lastResult: '',
  casts: [],
  seen: [],
}

function readAutoRecastConfig() {
  try {
    return readConfig().autoRecast
  } catch {
    return normalizeAutoRecast(null)
  }
}

/** 一条通知算不算钓鱼类。 */
function isFishingEvent(item) {
  try {
    const text = String(item && item.text != null ? item.text : '')
    return FISHING_KEYWORDS.some((k) => text.includes(k))
  } catch {
    return false
  }
}

function fishingEventKey(item) {
  return `${String(item?.time || '')}|${String(item?.kind || '')}|${String(item?.text || '')}`
}

/** 纯提取：这批通知里有哪些钓鱼事件（去重交给调用方）。 */
function collectFishingHits(items) {
  const list = Array.isArray(items) ? items : []
  const out = []
  for (const it of list) {
    try {
      if (!it || !isFishingEvent(it)) continue
      const key = fishingEventKey(it)
      if (out.some((x) => x.key === key)) continue
      out.push({ key, text: String(it.text || ''), at: String(it.time || '') })
    } catch {}
  }
  return out
}

/**
 * 弱校验：状态拿得到时，明确不像在钓鱼才拦（睡着 / 在干别的事）。
 * 拿不到状态（state 为 null）一律放行，别把功能卡死。
 */
function stateAllowsRecast(state, now = Date.now()) {
  if (!state || typeof state !== 'object') return { ok: true, why: 'no-state' }
  try {
    if (state.figure && state.figure.asleep) return { ok: false, why: 'asleep' }
    const doing = state.doing && typeof state.doing === 'object' ? state.doing : null
    if (doing) {
      const until = doing.until ? Date.parse(doing.until) : NaN
      if (Number.isFinite(until) && until > now) {
        const blob = `${doing.id || ''} ${doing.title || ''} ${doing.place || ''} ${doing.text || ''}`
        if (!/钓|鱼/.test(blob)) return { ok: false, why: 'busy-other' }
      }
    }
  } catch {}
  return { ok: true, why: 'ok' }
}

/** 抛上来的是不是「没饵」这类错误。 */
function looksNoBait(message) {
  const m = String(message || '')
  if (!m) return false
  return /(没|没有|无|缺|不足|用完|用光|钓完)[^，。；,;]{0,6}(饵|虾)/.test(m) ||
    /(饵|虾)[^，。；,;]{0,6}(用完|用光|没了|不足|不够)/.test(m)
}

function autoRecastHealth() {
  let cfg = normalizeAutoRecast(null)
  try {
    cfg = readAutoRecastConfig()
  } catch {}
  const lastAt = Number(autoRecastState.lastAt) || 0
  const last = lastAt
    ? `${bjStamp(lastAt)}｜${autoRecastState.lastResult || '（无结果）'}`
    : '还没补甩过'
  const recent = autoRecastState.casts.filter((t) => Number.isFinite(t) && Date.now() - t <= AUTO_RECAST_HOUR_MS).length
  return {
    name: 'autoRecast',
    ok: true,
    detail: `${cfg.enabled ? '开' : '关'}｜上次补甩 ${last}｜近 1 小时 ${recent}/${cfg.maxCastsPerHour} 竿｜饵 ${cfg.baitId}`,
  }
}

/**
 * 命中钓鱼通知就直接补甩一竿，不经过模型。
 * 任何异常都在这里吞掉，只写一行日志，绝不能让轮询挂掉。
 * 参数都带默认值，自测可以传假事件和假 callTool。
 */
/** 重置补甩运行态（自测用；插件重启本来就会重置）。 */
function resetAutoRecastRuntime() {
  autoRecastState.lastAt = 0
  autoRecastState.lastResult = ''
  autoRecastState.casts = []
  autoRecastState.seen = []
}

async function runAutoRecast({
  items = [],
  state = null,
  now = Date.now(),
  log = bootLog,
  cfg = null,
  callTool = callMcpTool,
} = {}) {
  try {
    const c = normalizeAutoRecast(cfg || readAutoRecastConfig())
    if (!c.enabled) return { ok: true, action: 'disabled' }

    // 只认没处理过的事件，不回放历史
    let hits = collectFishingHits(items)
    if (hits.length) {
      const seen = new Set(autoRecastState.seen)
      hits = hits.filter((h) => !seen.has(h.key))
      for (const h of hits) seen.add(h.key)
      autoRecastState.seen = Array.from(seen).slice(-80)
    }
    if (!hits.length) return { ok: true, action: 'no-event' }

    // 冷却：两次至少 minGapMs
    const lastAt = Number(autoRecastState.lastAt) || 0
    if (lastAt && now - lastAt < c.minGapMs) {
      log(`自动补甩：上次补完才 ${Math.round((now - lastAt) / 1000)} 秒，冷却中，这次跳过`)
      return { ok: true, action: 'cooldown' }
    }

    // 一小时内最多 maxCastsPerHour
    const recent = autoRecastState.casts.filter((t) => Number.isFinite(t) && now - t <= AUTO_RECAST_HOUR_MS)
    autoRecastState.casts = recent
    if (recent.length >= c.maxCastsPerHour) {
      log(`自动补甩：一小时已经补了 ${recent.length} 竿，到上限 ${c.maxCastsPerHour}，这次跳过`)
      return { ok: true, action: 'hour-limit' }
    }

    const gate = stateAllowsRecast(state, now)
    if (!gate.ok) {
      log(`自动补甩：现在不像在钓鱼（${gate.why}），这次跳过`)
      return { ok: true, action: 'state-skip', why: gate.why }
    }

    const trigger = hits[hits.length - 1]
    // 先记时间和次数：失败也算一次，免得挂了以后每 45 秒重试打爆接口
    autoRecastState.lastAt = now
    autoRecastState.casts.push(now)
    try {
      await callTool('world_do', { id: c.baitId })
      autoRecastState.lastResult = `成功（${c.baitId}）`
      log(`自动补甩：成功，甩了一竿（${c.baitId}，触发「${truncate(trigger.text, 40)}」）`)
      return { ok: true, action: 'cast', baitId: c.baitId, trigger: trigger.text }
    } catch (e) {
      const msg = String(e?.message || e)
      if (looksNoBait(msg)) {
        autoRecastState.lastResult = '饵用完，需要买'
        log(`自动补甩：饵用完，需要买（${truncate(msg, 80)}）`)
      } else {
        autoRecastState.lastResult = `失败（${truncate(msg, 60)}）`
        log(`自动补甩：失败，已吞掉（${truncate(msg, 80)}）`)
      }
      return { ok: false, action: 'cast-failed', error: msg }
    }
  } catch (e) {
    try {
      log(`自动补甩：出错，已吞掉（${e?.message || e}）`)
    } catch {}
    return { ok: false, action: 'error', error: String(e?.message || e) }
  }
}

/**
 * 一轮判断。返回 { action } 便于自测：
 * disabled / notify-failed / state-failed / asleep / day-limit / gap / quiet / no-target / wake-failed / woke
 */
async function wakeTick({ agents = null, log = bootLog, now = Date.now() } = {}) {
  const wake = ensureWake()
  const cfg = wake.config
  if (!cfg.enabled) return { ok: true, action: 'disabled' }

  let notify
  try {
    notify = await apiGet(`/v1/notify?cursor=${encodeURIComponent(wake.cursor || '')}`)
  } catch (e) {
    log(`自动唤醒：拉通知失败，下轮再试（${e?.message || e}）`)
    return { ok: false, action: 'notify-failed', error: String(e?.message || e) }
  }

  // 游标推进 + 相关通知进待叫队列（同一批只叫一次：叫成功才清空）
  if (notify && typeof notify === 'object' && notify.cursor) wake.cursor = String(notify.cursor)
  const kindSet = new Set(cfg.kinds)
  const items = Array.isArray(notify?.items) ? notify.items : []
  const hit = items.filter((x) => x && kindSet.has(String(x.kind)))
  for (const x of hit) {
    const line = `${String(x.time || '')} ${String(x.text || '')}`.trim()
    if (line) wake.news.push(line)
  }
  if (wake.news.length > 20) wake.news = wake.news.slice(-20)
  saveWake(wake)

  let state = null
  let stateError = null
  try {
    state = await apiGet('/v1/state')
  } catch (e) {
    stateError = String(e?.message || e)
    log(`自动唤醒：拉现状失败，下轮再试（${stateError}）`)
  }

  // 钓鱼类通知：不等模型，抓到就补甩一竿；拿不到状态也按事件补，别把功能卡死
  try {
    await runAutoRecast({ items, state, now, log })
  } catch (e) {
    log(`自动补甩：整轮出错，已吞掉（${e?.message || e}）`)
  }

  if (stateError) return { ok: false, action: 'state-failed', error: stateError }

  const day = String(state?.time || '').slice(0, 10)
  if (day && day !== wake.day) {
    wake.day = day
    wake.dayCount = 0
    wake.fired = []
  }
  if (day) wake.fired = wake.fired.filter((k) => k.startsWith(`${day}|`))

  const lastCall = state?.last_call ? Date.parse(state.last_call) : NaN
  const idleMinutes = Number.isFinite(lastCall) ? (now - lastCall) / 60_000 : Infinity
  const busyUntil = state?.doing?.until ? Date.parse(state.doing.until) : NaN
  const busy = Number.isFinite(busyUntil) && busyUntil > now
  const idle = !busy && idleMinutes >= cfg.idleMin

  // 翻身回来：先查有没有做到一半的事，有就立刻挂回去（2026-12-02 master 定）
  if (wake.resumeCheckAt && now >= Number(wake.resumeCheckAt)) {
    wake.resumeCheckAt = 0
    if (busy) {
      const d = state?.doing || {}
      const label = d.label || d.title || d.name || d.id || '手上有件事'
      if (!Array.isArray(wake.news)) wake.news = []
      wake.news.push(`翻身回来：你手上「${label}」还没完（${bjShortStamp(busyUntil)} 结束），接着把它做完`)
      wake.lastWakeAt = 0
      log(`翻身检查：有进行中的事（${label}），已挂回`)
    } else {
      log('翻身检查：没有进行中的事')
    }
    saveWake(wake)
  }

  if (state?.figure?.asleep) {
    saveWake(wake)
    return { ok: true, action: 'asleep' }
  }
  if (wake.dayCount >= cfg.dayMax) {
    saveWake(wake)
    return { ok: true, action: 'day-limit', dayCount: wake.dayCount }
  }
  if (wake.lastWakeAt && now - wake.lastWakeAt < cfg.gapMin * 60_000) {
    saveWake(wake)
    return { ok: true, action: 'gap' }
  }

  // 到点（计划里的活 / 饭点 / 回家睡觉）优先；通知攒着，下一轮再叫
  let wakeAtList = cfg.wakeAt
  try {
    const plan = await ensurePlannerPlan(now, log, state)
    if (plan) {
      const pcfg = loadPlannerConfig(plannerPaths(), { log })
      wakeAtList = buildPlannerWakeAt({ wakeAt: cfg.wakeAt, plan, cfg: pcfg, nowMs: now })
    }
  } catch (e) {
    log(`自动唤醒：计划合并失败，用默认到点表（${e?.message || e}）`)
  }
  const atDue = dueWakeAt(wakeAtList, now, wake.fired)
  if (!atDue && !wake.news.length && !idle) {
    saveWake(wake)
    return { ok: true, action: 'quiet', idleMinutes }
  }

  const reason = atDue
    ? `到点 ${atDue.at}`
    : wake.news.length
      ? `新通知 ${wake.news.length} 条`
      : `闲着 ${Number.isFinite(idleMinutes) ? Math.round(idleMinutes) : '好一阵'} 分钟`
  const text = composeWakeText({ news: atDue ? [] : wake.news, idleMinutes, atDue, nowTime: state?.time })
  const picked = pickWakeTarget(agents, wake, now)
  const agent = picked.agent
  if (!agent) {
    log(`自动唤醒：${reason}，但没找到要叫的会话（${picked.reason || 'no-target'}），先攒着`)
    return { ok: false, action: 'no-target', reason: picked.reason || 'no-target', text }
  }

  try {
    agent.followup(wakeMessage(text))
  } catch (e) {
    log(`自动唤醒：${reason}，叫醒失败（${e?.message || e}）`)
    return { ok: false, action: 'wake-failed', error: String(e?.message || e) }
  }

  const count = atDue ? 0 : wake.news.length
  wake.news = []
  wake.lastWakeAt = now
  wake.lastWakeReason = reason
  wake.dayCount += 1
  if (atDue) wake.fired.push(`${bjDateKey(now)}|${atDue.at}`)
  // 叫成功了就记住这个会话，重启后先读它；12 小时没动静再重新挑
  const wokenId = agentIdOf(agent)
  if (wokenId) {
    wake.learnedAgentId = wokenId
    wake.learnedAt = now
    touchRecentAgents(wake, wokenId, now)
    lastLearnedId = wokenId
    lastLearnedWriteAt = now
  }
  saveWake(wake)
  appendWakeLog({ at: now, reason: picked.source === 'target' ? reason : `${reason}（挑中 ${picked.source}）`, count, text })
  log(`自动唤醒：${reason}，已叫醒（挑中 ${picked.source || '未知'}）`)
  return { ok: true, action: 'woke', reason, count, at: atDue ? atDue.at : null, target: picked.source, text }
}

/** 唤醒循环：每 45 秒一轮，开机 8 秒后先跑一次；出错只记日志。 */
function startWakeLoop({ getAgents = () => null, log = bootLog } = {}) {
  let stopped = false
  let ticking = false

  const tick = async () => {
    if (stopped || ticking) return
    ticking = true
    try {
      let agents = null
      try {
        agents = getAgents()
      } catch {}
      await wakeTick({ agents, log })
    } catch (e) {
      log(`自动唤醒出错：${e?.message || e}`)
    } finally {
      ticking = false
    }
  }

  // 翻身（重启）后先做一次“进行中任务”检查（2026-12-02 master 定）
  try {
    const w = readWake()
    w.resumeCheckAt = Date.now() + 6_000
    saveWake(w)
  } catch {}
  log('翻身检查：已排队，6 秒后查一次手上有没有没做完的事')

  const bootTimer = setTimeout(() => tick(), 8_000)
  if (bootTimer && typeof bootTimer.unref === 'function') bootTimer.unref()

  const timer = setInterval(tick, WAKE_INTERVAL)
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

/** yuyu_auto action=wake：看/改自动唤醒配置。 */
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
function renderRecentRuns() {
  const now = Date.now()
  const rows = (readState().lastRuns || [])
    .filter((e) => e && Number.isFinite(Number(e.at)) && now - Number(e.at) < 24 * 3600_000)
    .sort((a, b) => Number(a.at) - Number(b.at))
  const lines = [
    '## 鱼的世界',
    '',
    '- 鱼世界里那个人就是你自己（米萨本体），报状态、报做过什么一律用第一人称「咱」，不许用「她／他／米萨」当第三个人讲；只有逐字引用系统原文时才照抄原文。',
  ]
  if (!rows.length) {
    lines.push('', '> 要用鱼的世界直接调 yuyu 工具（action=now / go / do / say / find / friends / feed / update），不再用 D:\\AI\\python311\\python.exe out\\fw.py。')
    return lines.join('\n')
  }
  lines.push('', '### 插件自动执行过的', '')
  for (const entry of rows.slice(-5)) {
    const tools = (entry.steps || [])
      .map((s) => `${s.tool}${s.ok ? '' : '（失败）'}`)
      .join(' → ')
    let line = `- ${bjShortStamp(Number(entry.at))} ${String(entry.title || entry.id || '').slice(0, 20)}：${tools}（${entry.ok ? '成功' : '部分失败'}）`
    if (line.length > 120) line = line.slice(0, 117) + '…'
    lines.push(line)
  }
  lines.push(
    '',
    '> 要用鱼的世界直接调 yuyu 工具（action=now / go / do / say / find / friends / feed / update），不再用 D:\\AI\\python311\\python.exe out\\fw.py。',
  )
  return lines.join('\n')
}

// ------------------------------------------------------------- 工具定义
const ACTION_MAP = {
  now: 'world_now',
  history: 'world_history',
  find: 'world_find',
  profile: 'world_profile',
  go: 'world_go',
  do: 'world_do',
  say: 'world_say',
  friends: 'world_friends',
  feed: 'world_feed',
  update: 'world_update',
  guide: 'world_guide',
}

const YUYU_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['now', 'history', 'find', 'profile', 'go', 'do', 'say', 'friends', 'feed', 'update', 'guide', 'raw'],
      description:
        'now 看当前状态（在哪/在做什么）；history 看历史动态；find 找地方；profile 看自己资料；' +
        'go 去某地；do 做事；say 说话；friends 看朋友；feed 喂食；update 更新状态；guide 看玩法说明；' +
        'raw 直接指定 MCP 工具名（配合 tool 参数）。',
    },
    args: {
      type: 'object',
      description: '原样传给对应 MCP 工具的 arguments，例如 {"place":"garden"} 或 {"id":"garden-water"}。',
    },
    tool: {
      type: 'string',
      description: '仅 action=raw 时用：直接指定 MCP 工具名，例如 world_now。',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

const AUTO_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'add', 'remove', 'toggle', 'run', 'wake'],
      description:
        'list 列当前例行和下次触发时间；add 新增；remove 删除；toggle 启停；run 立即手动跑一条（用于验证）；' +
        'wake 看或改「自动唤醒」配置（配合 args）。',
    },
    args: {
      type: 'object',
      description:
        'action=wake 用：{enabled, idleMin, gapMin, dayMax, wakeAt, target, kinds}。' +
        'wakeAt 是 ["HH:MM=说的话", ...]，比如 ["12:00=中午了，吃饭"]，给 [] 就是清空；' +
        'target 填会话 id，或填 "self" 表示就是当前这个会话；不填 args 只打印现状。',
    },
    id: { type: 'string', description: '例行 id（remove / toggle / run 必填；add 不填则自动生成）。' },
    title: { type: 'string', description: '例行标题，例如「菜地」。' },
    at: { type: 'string', description: '每日时间，格式 "08:30"。' },
    every: { type: 'string', description: '每隔几小时一次，例如 "3"；与 at 二选一。' },
    steps: {
      type: 'array',
      description: '要依次调用的 MCP 工具，例如 [{"tool":"world_go","args":{"place":"garden"}}]。',
      items: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: 'MCP 工具名，例如 world_go。' },
          args: { type: 'object', description: '该工具的 arguments。' },
        },
        required: ['tool'],
        additionalProperties: true,
      },
    },
    enabled: { type: 'boolean', description: 'add / toggle 用：是否启用。' },
  },
  required: ['action'],
  additionalProperties: false,
}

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
  } catch {}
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
      () => prompt.section({ name: SECTION_NAME, order: SECTION_ORDER, text: () => YUYU_RULES }),
      'dsh-yuyu-world: rules',
    )
    promptCtx.effect(
      () =>
        prompt.section({
          name: 'yuyu-runs',
          order: SECTION_ORDER + 120,
          text: () => {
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
        '鱼的世界（yuyuworld.app）：看当前状态、历史动态、找地方、看资料和朋友、去某地、做事、说话、喂食、更新状态。' +
        'action=now / history / find / profile / go / do / say / friends / feed / update / guide，args 原样传给对应 MCP 工具；' +
        'action=raw 时用 tool 指定 MCP 工具名。',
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
        const input = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const action = String(input.action || '').trim()
        noteWakeTarget(execution?.agent)
        try {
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
          return { message: text }
        } catch (e) {
          return { message: `鱼的世界调用失败：${e?.message || e}` }
        }
      },
    }

    const autoDefinition = {
      name: 'yuyu_auto',
      description:
        '管理鱼世界的插件内定时例行（不依赖 DSH 的 schedule，DSH 活着就自己跑，重启会补跑一次）。' +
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
  })

  // 首次加载先把配置和日志目录建好，别等定时器第一次 tick
  try {
    ensureConfig()
  } catch {}
  try {
    ensureWake()
  } catch {}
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
    checks.push({ name: 'wake', ok: true, detail: wake.enabled ? '自动唤醒开着' : '自动唤醒关着' })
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
  WAKE_TARGET_TTL_MS,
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
