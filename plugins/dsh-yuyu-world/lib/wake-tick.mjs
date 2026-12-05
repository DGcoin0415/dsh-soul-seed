/**
 * 鱼世界 · 唤醒主循环（wakeTick）2026-12-03 从 index.js 拆出
 * 依赖全部由 index.js 注入；这里只做「该不该叫醒 / 叫醒谁 / 叫醒后记什么」。
 */
import { silent } from './silent.mjs'
import { isHungry } from './life.mjs'
import { noteIncident } from './incidents.mjs'
import { duePromises } from './promise-due.mjs'
import { detectScene } from './scene.mjs'
import { makePlaceActions, parsePlaceCapabilities } from './place-actions.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decideNext, parsePlaces } from './decide.mjs'
import { actOnDecision, doingBusy, markDoing, planTrip } from './act.mjs'
import { loadGear, checkEventGear } from './gear.mjs'
import { loadForecast } from './weather.mjs'
import { loadShopItems } from './shop.mjs'
import { recordOngoing } from './events.mjs'
import { makePlaces } from './places.mjs'
import { readMemoryCauses, findRelevantCauses, formatCauses } from './memory-causes.mjs'
import { makeSchool } from './school.mjs'
import { makeCityLife } from './city-life.mjs'
import { makeCards } from './cards.mjs'
import { makeStockAction } from './stock.mjs'
import { makeHomeLife } from './home-life.mjs'

// 2026-12-05 master 定：叫醒判断按「不叫会错过 / 会变糟 / 会发呆卡住」重排：
// ①到点闹钟（固定点、约的事，错过就补不回）
// ②有时限的（班活 10 分钟、外卖、店要关门）
// ③有人等的（私聊、找咱、好友申请）
// ④身体会恶化的（生病、伤口、很饿、很累）
// ⑤已经出错的（失败、扣钱、卡住、异常、背包快满要丢东西）
// ⑥到达（到了不叫，会话不知道该发「到地方该做的事」，会发呆）
// ⑦发呆/该拍板（闲着没动作，游戏判发呆，事件不记）
// 吃了啥、点赞、花钱、穿衣巡检这些攒着，下次自然唤醒带出来。
export function isImportantNews(line) {
  const s = String(line || '')
  return /到了|到达|班上来活|限时|马上办|超时|会关门|快结束|到点|有人找|私聊|发消息|留言|好友申请|生病|伤口|很饿|饿得|很累|累得|失败|扣钱|卡住|异常|坏了|快满|要丢|发呆|闲着|该拍板|没动|停着/.test(s)
}

/** 接单点 id → world_now 里显示的名字（找单循环靠名字判断到没到店）。 */
const handlePlaces = makePlaces()
const handleSchool = makeSchool()
const handleCityLife = makeCityLife()
const handleCards = makeCards()
const handleStock = makeStockAction()
const { homeChores, bodyCare } = makeHomeLife()

// 2026-12-04 master 定：不再维护「现实里猜的 id → 中文名」映射；显示时直接用台账/回执里的名字
const ORDER_SPOT_NAME = {}

/**
 * tick 级 world_now 取数器（2026-12-04 master 定：少拉几次，决策仍 10 分钟一次）。
 * 规则：
 *  1) 同一 tick 内第二次调用直接复用第一次拉回来的原文；
 *  2) wake.lastNowText 够新（lastNowAt 在 maxAgeMs 以内）就复用，不发请求；
 *  3) 都不行才真拉一次，拉到就记进本 tick 的缓存。
 * maxAgeMs 由调用点按用途给：普通分支 60 秒、早晨 2 分钟、到站 3 分钟、决策 10 分钟。
 */
export function makeNowReader({ callMcpTool, wake, now = Date.now } = {}) {
  let text = ''
  let at = 0
  // 2026-12-05 master 定：有需要才拉——默认 5 分钟内复用缓存（以前 90 秒一拉太勤）；
  // 在家做屋里的事（吃饭看书洗澡）时状态变得慢，给 10 分钟；出门/到站由调用点传更短的 age。
  return async function getNow(maxAgeMs = 300_000) {
    const t0 = Number(now())
    const cached = String((wake && wake.lastNowText) || '')
    const atHome = /你在：家/.test(cached)
    const age = Math.max(maxAgeMs, atHome ? 600_000 : 0)
    if (text && t0 - at < age) return text
    const lastText = cached
    const lastAt = Number((wake && wake.lastNowAt) || 0)
    if (lastText && lastAt && t0 - lastAt < age) {
      text = lastText
      at = lastAt
      return text
    }
    const fresh = String((await callMcpTool('world_now', {})) || '')
    if (fresh) {
      text = fresh
      at = Number(now())
      // 2026-12-05：每次拿到新的 world_now 就重算场景组（按场景选规则注入用）
      try {
        if (wake) wake.scene = detectScene(fresh, new Date(at))
      } catch {}
      // 2026-12-05 master 定（台账）：到了地方就把「能做哪些动作、做不了什么、这一带哪儿能卖」记下来，
      // 以后不用凭记忆猜动作 id，也不用问 master 哪能卖鱼。
      try {
        makePlaceActions({ YUYU_DIR: yuyuDir }).recordNow(fresh)
      } catch {}
    }
    return fresh
  }
}

export function makeWakeTick({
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
  // 2026-12-03 拆分时这批依赖漏接了，从 index.js 注入（否则 tick 一到这些分支就 ReferenceError）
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
}) {
  /**
   * 现在是不是正落在日程里某条「任务」的时间段内（today-plan.json）。
   * 2026-12-05 master 定：日程到点的时候，自主决策别抢——15:00 车行那条没走，
   * 插件自己按「饿了」把人拽去榕下米粉，等于跟日程打架。有活正当时就返回那条，否则 null。
   */
  function planTaskActive(now = Date.now()) {
    try {
      const p = path.join(os.homedir(), '.dsh', 'yuyu', 'today-plan.json')
      const plan = JSON.parse(fs.readFileSync(p, 'utf8'))
      const todayKey = bjDateKey(now)
      if (!plan || String(plan.date || '') !== String(todayKey || '')) return null
      const items = Array.isArray(plan.items) ? plan.items : []
      const d = new Date(now + 8 * 3600e3)
      const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes()
      for (const it of items) {
        if (!it || String(it.kind || 'task') !== 'task') continue
        if (String(it.status || '') === 'done') continue
        const a = Number(it.startMin)
        const b = Number(it.endMin)
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue
        if (nowMin >= a && nowMin < b) return it
      }
    } catch (e) {
      silent('wake-tick', e)
    }
    return null
  }

  async function runWakeTick({ agents = null, log = bootLog, now = Date.now() } = {}) {
    const wake = ensureWake()
    // 2026-12-04 master 定：同一 tick、相邻 tick 共用一份 world_now，别各分支各拉一次。
    // 分档由调用点给：普通分支 60 秒、早晨 2 分钟、到站 3 分钟、决策 10 分钟。
    const getNow = makeNowReader({ callMcpTool, wake, now: () => now })
    const cfg = wake.config
    if (!cfg.enabled) return { ok: true, action: 'disabled' }
    // 2026-12-05 master 定：暂停/突发事件只挡「派活类」工作（外卖、零工、跑腿、钓鱼、卖东西、行程），
    // 日常生活照常跑（吃饭、睡觉、起床、洗漱、穿衣、做饭、家务）。生活是生活，工作是工作。
    let workPaused = false
    try {
      if (Number(wake.schedulePaused || 0) > Date.now()) {
        workPaused = true
        const bjHp = Number(new Date(now + 8 * 3600e3).getUTCHours())
        if (bjHp >= 22) {
          wake.schedulePaused = 0
          delete wake.resumeTarget
          delete wake.findLoop
          delete wake.tripQueue
          saveWake(wake)
          log('突发事件拖到 22 点后，清空旧安排，不排了')
          workPaused = false
        }
      }
    } catch (e) { silent('wake-tick.mjs', e) }
    // 2026-12-05 master 定：突发事情出现 → 先处理突发事件，处理完接着办原来被打断的事。
    // 被打断前要去的地方记在 wake.resumeTarget（index.js 发 world_go 改道时记的名字），这里回头接上：
    // 手头空、30 分钟内、没在找单循环/多站行程里 → 查 id 回去，别把原计划丢了。
    try {
      const rt = wake.resumeTarget
      const age = Date.now() - Number(rt?.at || 0)
      if (rt?.name && age > 60_000 && age < 30 * 60_000 && !wake.findLoop && !Array.isArray(wake.tripQueue)) {
        const t = await getNow(120_000)
        const here = (t.match(/你在：([^\n·]+)/) || [])[1] || ''
        const busy = /在做：(?!发呆|待着|看窗外)[^\n]+/.test(t) || /同时：[^\n]+/.test(t)
        if (!busy && here && !String(t).includes(String(rt.name))) {
          try {
            const findText = String((await callMcpTool('world_find', { query: rt.name })) || '')
            const pid = (findText.match(/\s([a-z0-9-]+)（/) || [])[1] || ''
            if (!pid) throw new Error(`找不到${rt.name}`)
            await callMcpTool('world_go', { place: pid })
            delete wake.resumeTarget
            saveWake(wake)
            log(`突发事件结束，回去接着办：${rt.name}`)
            return { ok: true, action: 'resume', idleMinutes: 0 }
          } catch (e) {
            silent('wake-tick.mjs', e)
            delete wake.resumeTarget
            saveWake(wake)
          }
        } else {
          delete wake.resumeTarget
          saveWake(wake)
        }
      }
    } catch (e) { silent('wake-tick.mjs', e) }
    // 2026-12-04 修（ISSUES P1-11）：YUYU_DIR 原来只在 index.js 定义，这里没注入 → 每日自检
    // 每次 ReferenceError 被吞，一天只试一次就静默失败。这里本地算一份。
    const yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')
    // 2026-12-04 修（ISSUES P1-5）：news 先保证是数组，后面 .some/.push/.length 才不会 TypeError
    if (!Array.isArray(wake.news)) wake.news = []
    // 2026-12-05 master 定：22:30 后旧通知自动清零，别半夜重投旧账（一天清一次）
    const bjHClear = Number(new Date(now + 8 * 3600e3).getUTCHours())
    const bjMClear = new Date(now + 8 * 3600e3).getUTCMinutes()
    const dayKeyClear = new Date(now + 8 * 3600e3).toISOString().slice(0, 10)
    if ((bjHClear > 22 || (bjHClear === 22 && bjMClear >= 30)) && String(wake.lastNewsClearDay || '') !== dayKeyClear) {
      wake.news = []
      wake.lastNewsClearDay = dayKeyClear
      saveWake(wake)
      log('22:30 后旧通知清零')
    }
    // 答应的事并进唤醒（2026-12-04 master 定）：不用靠模型记着跑 promise.mjs due
    try {
      const imDir = path.join(os.homedir(), '.dsh', 'im')
      for (const p of duePromises(imDir)) {
        const line = `【答应的事】${p.text}`
        if (!wake.news.includes(line)) wake.news.push(line)
      }
    } catch {}
  
    // 2026-12-05 master 定：回执叫醒后跟进重试——叫醒了没动就再叫，最多 3 次；
    // 看到确实在执行（有新动作）就停，别把任务掉地上。
    try {
      const fr = wake.followRetry
      if (fr) {
        // 2026-12-05 修（卡住误报）：光看 lastActionAt 不够——游戏里正在做（在做：吃/读/走）
        // 或者正在路上时，命令其实没丢，只是回执慢。这两种情况一律当「在动了」，清掉重试，
        // 不再攒到 3 次报「卡住」（15:30、15:39 那两条都是这么误报的）。
        const nowText = String(wake.lastNowText || '')
        const busyInGame = /在做：[^\n]/.test(nowText) || /你在：去[^\n]*的路上/.test(nowText)
        const acted = Number(wake.lastActionAt || 0) >= Number(fr.at || 0) || busyInGame
        if (acted) {
          delete wake.followRetry
          saveWake(wake)
          log(busyInGame ? '跟进重试：游戏里正在做事，算在动，停' : '跟进重试：看到在动了，停')
        } else if (Number(fr.count || 0) >= 3) {
          delete wake.followRetry
          // 2026-12-05 master 定（反过来的意见）：3 次重试没动只记日志，不再塞「卡住」告警、也不再叫醒——
          // 队列在等、回执慢都会被误判成卡，推给 master 只会添乱。
          saveWake(wake)
          log(`跟进重试：叫了 3 次还没动（只记日志，不推送、不叫醒）`)
        } else if (now - Number(fr.lastCallAt || 0) >= 30_000) {
          fr.count = Number(fr.count || 0) + 1
          fr.lastCallAt = now
          fr.at = now
          wake.lastWakeAt = 0
          saveWake(wake)
          log(`跟进重试：还没动，再叫一次（第 ${fr.count} 次）`)
        }
      }
    } catch (eFR) { silent('wake-tick.mjs', eFR) }
    let notify
    try {
      notify = await apiGet(`/v1/notify?cursor=${encodeURIComponent(wake.cursor || '')}`)
    } catch (e) {
      log(`自动唤醒：拉通知失败，下轮再试（${e?.message || e}）`)
      return { ok: false, action: 'notify-failed', error: String(e?.message || e) }
    }
  
    // 游标推进 + 相关通知进待叫队列（同一批只叫一次：叫成功才清空）
    const kindSet = new Set(cfg.kinds)
    const items = Array.isArray(notify?.items) ? notify.items : []
    // 2026-12-03：kinds 为空就全收，不再枚举事件名——之前 arrive 没订阅导致到达通知被吞
    const hit = kindSet.size > 0 ? items.filter((x) => x && kindSet.has(String(x.kind))) : items.filter(Boolean)
    // 指纹去重（2026-12-03 并入 fishworld-reminder）：kind+分钟+说话者，服务端重推旧事件不再重复进队列
    const fresh = filterFresh(hit, wake.seen)
    wake.seen = Array.from(fresh.seen).slice(-500)
    for (const { item: x } of fresh.fresh) {
      const line = `${String(x.time || '')} ${String(x.text || '')}`.trim()
      if (line) wake.news.push(line)
    }
    // 事件已经进本地队列，游标才推进；推走之后服务端不再重给，靠 news 兜着（不会丢）
    // 2026-12-04 修（ISSUES P1-7）：这批事件超过队列上限时先不推游标，下一轮重拉同一段——
    // 以前先推游标再截 30 条，超出的那部分服务端和本地都没了。
    if (!(Array.isArray(wake.news) && wake.news.length > 30) && notify && typeof notify === 'object' && notify.cursor) {
      wake.cursor = String(notify.cursor)
    }
    // 队列上限 30（20 太容易被同批事件撑满、把要紧的挤掉）
    wake.news = capNews(wake.news, 30)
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

    // 2026-12-05 master 定（优化清单①）：送到/下班这类「完成」事件一到，插件自己接下一件，
    // 不叫模型——白天才动，夜里先找地方收着。
    try {
      const doneText = fresh.fresh
        .map(({ item }) => String((item && (item.text || '')) || ''))
        .filter((t) => t && /送到|送达|结算|拿到\s*\d+\s*贝|下班|收工/.test(t))
        .join('\n')
      const bjHd = Number(new Date(now + 8 * 3600e3).getUTCHours())
      if (doneText && bjHd >= 6 && bjHd < 22 && now - Number(wake.lastOrderDoneAt || 0) > 120_000) {
        wake.lastOrderDoneAt = now
        saveWake(wake)
        log(`完成事件到，自己接下一件：${doneText.slice(0, 60).replace(/\n/g, ' / ')}`)
        const r = await autoJobCycle({ log })
        if (r) log(`完成后续上：${String(r).slice(0, 60)}`)
      }
    } catch (e) {
      silent('wake-tick.mjs', e)
    }
  
    if (stateError) return { ok: false, action: 'state-failed', error: stateError }
  
    // 2026-12-04 修：跨天按本地北京日期清零，别等世界时间的字符串。
    // 零点那几秒世界时间可能还停在昨天，dayCount 不归零，叫醒额度就白白攒到第二天
    // （今早 00:00:23 那条「今天叫醒额度用完了」就是这么来的）。
    const gameDay = String(state?.time || '').slice(0, 10)
    const day = bjDateKey(now) || gameDay
    if (day && day !== wake.day) {
      wake.day = day
      wake.dayCount = 0
      wake.fired = []
      wake.deliveryCount = 0
      wake.deliveryDone = 0
      wake.fishCount = 0
      wake.fishDayReported = false
      wake.lastOrderTipAt = 0
    }
    if (day) wake.fired = wake.fired.filter((k) => k.startsWith(`${day}|`))

    // 2026-12-05 master 定（因果数据合并）：跟 memory-index 的因果边库对齐——唤醒时查最近类似的
    // 「上次 X 就 Y」，带一句进待叫队列；过期的边（invalidAt 已到）自动不算。5 分钟最多查一次。
    try {
      if (now - Number(wake.lastMemCauseAt || 0) > 5 * 60_000) {
        wake.lastMemCauseAt = now
        const edges = readMemoryCauses({ now })
        const rel = findRelevantCauses(
          `${String(wake.lastNowText || '')}\n${(Array.isArray(wake.news) ? wake.news.slice(-6).join('\n') : '')}`,
          edges,
          { limit: 2 },
        )
        const line = formatCauses(rel)
        if (line && !(wake.news || []).some((n) => String(n).startsWith('记忆因果：'))) {
          if (!Array.isArray(wake.news)) wake.news = []
          wake.news.push(line)
        }
        saveWake(wake)
      }
    } catch (e) {
      silent('wake-tick.mjs', e)
    }
  
    // 饭点外卖检查（2026-12-03 master 定，治「只看一个点就说没单」）：
    // 饭点窗口 + 今天外卖没满 6 单 + 40 分钟没提醒 → 往队列里攒一条，提醒把附近接单点都跑一遍。
    try {
      const bjHour = Number(new Date(now + 8 * 3600e3).getUTCHours())
      // 2026-12-04 master 定：窗口加半小时缓冲（11–13 → 10:30–13:30，17–19 → 16:30–19:30），
      // 22:00–01:00 夜宵档也算；上班中也提一句「下班顺路看单」
      // 2026-12-05 master 定：早上（菜园后 08:40–09:40）、下午（14:00–15:30 吃饭前）也各看一遍
      const mod = bjHour * 60 + Number(new Date(now + 8 * 3600e3).getUTCMinutes())
      const inMeal = (mod >= 8 * 60 + 40 && mod < 9 * 60 + 40) || (mod >= 10 * 60 + 30 && mod < 13 * 60 + 30) || (mod >= 14 * 60 && mod < 15 * 60 + 30) || (mod >= 16 * 60 + 30 && mod < 19 * 60 + 30) || (mod >= 21 * 60 + 30 || mod < 60)
      if (inMeal && !workPaused) {
        const deliveries = Number(wake.deliveryCount || 0)
        const lastTip = Number(wake.lastOrderTipAt || 0)
        if (deliveries < 6 && now - lastTip > 40 * 60_000) {
          if (!Array.isArray(wake.news)) wake.news = []
          const working = /上班|打工|班次/.test(String(wake.lastNowText || ''))
          const tip = working
            ? '饭点外卖检查：今天外卖还没满 6 单，这一班下班顺路去接单点看单（小吃街/红汤记/榕下米粉/食堂/青禾超市），全没有才转下一班零工'
            : '饭点外卖检查：今天外卖还没满 6 单，附近接单点（小吃街/红汤记/榕下米粉/食堂/青禾超市）都跑一遍，全没有才转零工'
          if (!wake.news.includes(tip)) wake.news.push(tip)
          wake.lastOrderTipAt = now
          saveWake(wake)
          log(`饭点外卖检查：今天 ${deliveries} 单，已攒提醒`)
        }
      }
    } catch (e) { silent('wake-tick', e) }
  
    // 有人搭话自动拉原话（2026-12-03 master 定）：news 里有搭话类，就顺手调一次 world_friends，30 分钟最多一次
    try {
      const newsText = Array.isArray(wake.news)
        ? wake.news.map((n) => (typeof n === 'string' ? n : String((n && (n.text || n.title)) || ''))).join('\n')
        : ''
      const hasTalk = isTalkEvent(newsText)
      const lastFetch = Number(wake.friendsFetchedAt || 0)
      if (hasTalk && now - lastFetch > 30 * 60_000) {
        wake.friendsFetchedAt = now
        saveWake(wake)
        const friendsText = String((await callMcpTool('world_friends', {})) || '')
        const line = pickQuote(friendsText)
        if (line && !newsText.includes('原话')) {
          if (!Array.isArray(wake.news)) wake.news = []
          wake.news.push(`原话（world_friends）：${line.slice(0, 160)}`)
          saveWake(wake)
          log('有人搭话：已顺手拉原话')
        }
      }
    } catch (e) { silent('wake-tick', e) }
    const lastCall = state?.last_call ? Date.parse(state.last_call) : NaN
    const idleMinutes = Number.isFinite(lastCall) ? (now - lastCall) / 60_000 : Infinity
    // 因果推动（2026-12-03 master 定）：班上来活这种「不办就扣 6 贝」的，代码直接发 task-N，
    // 不等模型、不派子代理（游戏接受任一选项编号，选错不扣钱，漏处理才扣）；60 秒内不重复。
    try {
      const newsForCause = Array.isArray(wake.news)
        ? wake.news.map((n) => (typeof n === 'string' ? n : String((n && (n.text || n.title)) || ''))).join('\n')
        : ''
      const act = causeAction(newsForCause)
      const lastAutoTask = Number(wake.lastAutoTaskAt || 0)
      if (act && act.kind === 'auto-task' && now - lastAutoTask > 60_000) {
        const taskNow = await getNow(60_000)
        const taskIds = taskNow.match(/task-\d+/g) || []
        if (taskIds.length) {
          wake.lastAutoTaskAt = now
          log(`因果推动：班上来活，直接处理 ${taskIds[0]}（${act.effect}）`)
          try {
            await callMcpTool('world_do', { id: taskIds[0] })
            // 2026-12-05 master 定：班活插件自己发掉了，就不叫模型了——把这条通知从待叫队列摘掉
            // （能在 10 分钟窗口内自己办的事不需要模型出手，省一轮）。处理失败就留着，URGENT_RE 会叫。
            wake.news = (Array.isArray(wake.news) ? wake.news : [])
              .filter((n) => !/班上来活|来活了|task-\d+/.test(String(n || '')))
          } catch (e) {
            log(`班活自动处理失败，留给模型：${e?.message || e}`)
          }
          saveWake(wake)
        }
      }
      // 因果推动：电量低 → 自动充电（2026-12-03 补，含 master 定的例外）
      const lastAutoCharge = Number(wake.lastAutoChargeAt || 0)
      if (act && act.kind === 'auto-charge' && now - lastAutoCharge > 120_000) {
        const nowText = await getNow(60_000)
        const mm = nowText.match(/电量[^\d]*(\d{1,3})\s*%/)
        const pct = mm ? Number(mm[1]) : NaN
        if (Number.isFinite(pct) && pct < 20) {
          const bjH2 = Number(new Date(now + 8 * 3600e3).getUTCHours())
          const atHome = /你在：[^\n]*家/.test(nowText)
          const hasOrder = /order-\d+/.test(nowText) || /在送单/.test(nowText)
          const working = /在上班|打工中/.test(nowText)
          const fishing = /在钓鱼|正在钓/.test(nowText)
          wake.lastAutoChargeAt = now
          saveWake(wake)
          if (pct < 12) {
            // 电不够跑了，什么都不管，就近充
            const findText = String((await callMcpTool('world_find', { query: '充电' })) || '')
            const spot = (findText.match(/·\s*\S+\s+([a-z0-9-]+)（/) || [])[1]
            if (spot) {
              log(`因果推动：电量 ${pct}%，快没电了，就近去 ${spot} 充`)
              await callMcpTool('world_go', { place: spot })
              saveWake(wake)
              return { ok: true, action: 'cause-go', idleMinutes }
            } else {
              log(`因果推动：电量 ${pct}%，没找到充电点，只提醒`)
            }
          } else if (hasOrder) {
            // 手上有单，先送完再充，别半路撂下
            log(`因果推动：电量 ${pct}%，手上有单，先送完再充`)
          } else if (working) {
            // 上班中，先上完（或上班点附近充），不半路跑
            log(`因果推动：电量 ${pct}%，在上班，先上完再充`)
          } else if (fishing) {
            // 钓鱼中，收竿再去充，别把竿撂了
            log(`因果推动：电量 ${pct}%，在钓鱼，收竿再充`)
          } else if (bjH2 >= 22 && !atHome) {
            // 晚了、人在外面、电够回家 → 回家再充，不半路折返
            log(`因果推动：电量 ${pct}%，晚了先回家，到家再充`)
            await callMcpTool('world_go', { place: 'home', by: 'ebike' })
            saveWake(wake)
            return { ok: true, action: 'cause-go', idleMinutes }
          } else {
            // 一般：就近找充电点
            const findText = String((await callMcpTool('world_find', { query: '充电' })) || '')
            const spot = (findText.match(/·\s*\S+\s+([a-z0-9-]+)（/) || [])[1]
            if (spot) {
              // 充电点离家远的话，记下来：充到够回家的电就先回家充（2026-12-03 master 定）
              let homeMin = null
              try {
                const homeText = String((await callMcpTool('world_find', { query: '家' })) || '')
                const hm = homeText.match(/·\s*\S+\s+([a-z0-9-]+)（[^）]*）[^；]*?骑电动车\s*(\d+)\s*分钟/)
                if (hm) homeMin = Number(hm[2])
              } catch (e) { silent('wake-tick', e) }
              if (Number.isFinite(homeMin) && homeMin > 15) {
                wake.chargeHomeAt = { spot, homeMin, at: now }
                log(`因果推动：电量 ${pct}%，去 ${spot} 充（离家 ${homeMin} 分钟，充到 30% 就回家充）`)
              } else {
                log(`因果推动：电量 ${pct}%，就近去 ${spot} 充电`)
              }
              await callMcpTool('world_go', { place: spot })
              saveWake(wake)
              return { ok: true, action: 'cause-go', idleMinutes }
            } else {
              log(`因果推动：电量 ${pct}%，没找到充电点，只提醒`)
            }
          }
        }
      }
      // 充够回家就走（2026-12-03 master 定）：在离家远的充电点充到 30% 就先骑回家，在附近充，别等满
      const cha = wake.chargeHomeAt
      if (cha && Number(cha.homeMin) > 15 && now - Number(cha.at || 0) > 600_000) {
        const chargeText = await getNow(60_000)
        const pct2 = (chargeText.match(/电量[^\d]*(\d{1,3})\s*%/) || [])[1]
        if (Number(pct2) >= 30 && chargeText.includes(cha.spot)) {
          delete wake.chargeHomeAt
          saveWake(wake)
          log(`充电：充到 ${pct2}% 了，离家远，先骑回家再充`)
          await callMcpTool('world_go', { place: 'home', by: 'ebike' })
          saveWake(wake)
          return { ok: true, action: 'cause-go', idleMinutes }
        }
      }
      // 因果推动：22:00 后人在外面 → 自动回家（2026-12-03 补；直接按时间查，不靠 news 匹配）
      const lastAutoHome = Number(wake.lastAutoHomeAt || 0)
      const bjHour = Number(new Date(now + 8 * 3600e3).getUTCHours())
      if (bjHour >= 22 && now - lastAutoHome > 300_000) {
        const nowText2 = await getNow(60_000)
        const outside = /你在：/.test(nowText2) && !/你在：[^\n]*(家|银杏里)/.test(nowText2) && !/在去家的路上/.test(nowText2)
        const working = /在上班|打工中|正在.*(上班|打工)/.test(nowText2)
        if (outside && !working) {
          wake.lastAutoHomeAt = now
          saveWake(wake)
          log('因果推动：22 点后人在外面，自动回家')
          await callMcpTool('world_go', { place: 'home', by: 'ebike' })
          saveWake(wake)
          return { ok: true, action: 'cause-go', idleMinutes }
        }
      }
      // 一趟多站（2026-12-03 补）：到站就推下一站，走完删队列
      if (Array.isArray(wake.tripQueue) && wake.tripQueue.length) {
        const cur = wake.tripQueue[0]
        const tripText = await getNow(180_000)
        const here = (tripText.match(/你在：([^\n]+)/) || [])[1] || ''
        if (here.includes(cur.name)) {
          wake.tripQueue.shift()
          if (!Array.isArray(wake.news)) wake.news = []
          // 到站动作（2026-12-03 查说明书补）：卖鱼直接 sell-all，买的东西看货架买
          if (cur.errand === '卖鱼') {
            try {
              await callMcpTool('world_do', { id: 'sell-all' })
              wake.news.push(`到了 ${cur.name}，鱼卖了（sell-all）`)
            } catch (e4) {
              // 失败重试（2026-12-03 补）：从 profile 里找鱼的 id，单条卖
              try {
                const prof = String((await callMcpTool('world_profile', {})) || '')
                const fish = [...prof.matchAll(/([^\s、，]{1,12})\s+(fish-[a-z0-9-]+)/g)][0]
                if (fish) {
                  await callMcpTool('world_do', { id: `sell-${fish[2]}` })
                  wake.news.push(`到了 ${cur.name}，鱼卖了（sell-${fish[2]}）`)
                } else {
                  wake.news.push(`到了 ${cur.name}，卖鱼没成（${e4?.message || e4}），手动 world_do sell-<鱼的 id>`)
                }
              } catch (e5) {
                wake.news.push(`到了 ${cur.name}，卖鱼没成（${e5?.message || e5}）`)
              }
            }
          } else if (cur.errand === '买东西') {
            // 有货单又有缺口 → 直接买缺的那样（2026-12-03 补：先查 shop-items.json 和 gear.json）
            try {
              const im = path.join(os.homedir(), '.dsh', 'im')
              const gear = loadGear(im)
              const shop = loadShopItems(im)
              const item = (shop.items || []).find((s) => {
                if (!s || !s.id) return false
                return (gear.missing || []).some((m) => String(s.name || '').includes(m.item) || String(s.id).includes(m.item))
              })
              if (item) {
                await callMcpTool('world_do', { id: item.id })
                wake.news.push(`到了 ${cur.name}，买了 ${item.name}（${item.id}）`)
              } else {
                wake.news.push(`到了 ${cur.name}，看货架挑，world_do buy-<东西 id>`)
              }
            } catch (e6) {
              wake.news.push(`到了 ${cur.name}，买东西没成（${e6?.message || e6}），手动 world_do buy-<id>`)
            }
          } else {
            wake.news.push(`到了 ${cur.name}，这站办：${cur.errand}`)
          }
          if (wake.tripQueue.length) {
            const next = wake.tripQueue[0]
            log(`办完一站，去下一站 ${next.name}（${next.errand}）`)
            await callMcpTool('world_go', { place: next.place })
            saveWake(wake)
            return { ok: true, action: 'cause-go', idleMinutes }
          } else {
            delete wake.tripQueue
            log('一趟全走完了')
          }
          saveWake(wake)
        }
      }
      // 早起流程（2026-12-03 全自动）：08:00–08:40 睡醒先洗手洗脸，洗完让决策接吃饭
      const bjHour2 = Number(new Date(now + 8 * 3600e3).getUTCHours())
      const bjMin2 = new Date(now + 8 * 3600e3).getUTCMinutes()
      if (bjHour2 === 8 && bjMin2 <= 40 && now - Number(wake.lastWashAt || 0) > 3600_000) {
        try {
          const morningText = await getNow(120_000)
          const didToday2 = ((morningText.match(/做过\s*([^\n]+)/) || [])[1] || '')
          if (!/洗脸刷牙/.test(didToday2)) {
            const done = await actOnDecision({ decide: { kind: 'wash' }, atHome: true }, { callMcpTool, log, now })
            if (done) {
              wake.lastWashAt = now
              saveWake(wake)
              log(`自主执行：${done}`)
            }
          }
        } catch (e7) {
          log(`早起洗漱失败：${e7?.message || e7}`)
        }
      }
      // 接单循环（2026-12-03 master 定，当晚改）：到店没单就换一家；换哪家按所在区+电量就近挑（travel.pickOrderSpot），
      // 一个点都去不了再回落固定名字清单；world_go 没走成也当这站去过，绝不卡在同一个点上等 30 分钟。
      // 超时的循环先清掉，不然 findLoop 一直挂着，决策永远开不出新循环（2026-12-03 补）。
      // 2026-12-04 修（22:49 到家被穿回厚衣）：22 点后不找单（太晚就不出门），
      // 接单循环直接清掉；否则它会一直轮发 world_go，每次先把厚衣穿上再被硬拦。
      const bjHourLate = Number(new Date(now + 8 * 3600e3).getUTCHours())
      if (wake.findLoop && bjHourLate >= 22) {
        delete wake.findLoop
        saveWake(wake)
        log('22 点后不找单，清掉接单循环')
      }
      if (wake.findLoop && now - Number(wake.findLoop.at || 0) >= 30 * 60_000) {
        delete wake.findLoop
        saveWake(wake)
      }
      if (!workPaused && wake.findLoop && now - Number(wake.findLoop.at || 0) < 30 * 60_000) {
        try {
          const fl = wake.findLoop
          const loopText = await getNow(60_000)
          const hereNow = (loopText.match(/你在：([^\n]+)/) || [])[1] || ''
          const batNow = (loopText.match(/电还有\s*(\d+)%/) || [])[1] || ''
          if (!fl.stopName || hereNow.includes(fl.stopName)) {
            const orders = [...loopText.matchAll(/order-\d+/g)].map((m) => m[0])
            if (orders.length) {
              await callMcpTool('world_do', { id: orders[0] })
              if (!Array.isArray(wake.news)) wake.news = []
              wake.news.push(`接单：${orders[0]}（${hereNow}）`)
              delete wake.findLoop
              saveWake(wake)
            } else {
              const tried = Array.isArray(fl.tried) ? fl.tried.slice() : []
              if (hereNow && !tried.includes(hereNow)) tried.push(hereNow)
              // 就近挑点：同区池子里轮询，跳过去过的
              let next = ''
              let nextId = ''
              let cursor = Number(fl.cursor || 0)
              for (let k = 0; k < 4; k += 1) {
                const spot = pickOrderSpot({ here: hereNow, bat: batNow, cursor })
                cursor = spot.cursor
                const name = ORDER_SPOT_NAME[spot.place] || spot.place
                if (tried.some((t) => String(t).includes(name))) continue
                next = name
                nextId = spot.place
                break
              }
              // 同区池子跑完还没轮到：回落固定名字清单（榕下米粉/青禾超市这类不在区表里的）
              if (!next) {
                const stops = ['小吃街', '红汤记', '榕下米粉', '食堂', '青禾超市']
                next = stops.find((s) => !tried.some((t) => String(t).includes(s))) || ''
                nextId = ''
              }
              if (next) {
                let placeId = nextId
                if (!placeId) {
                  const findText = String((await callMcpTool('world_find', { query: next })) || '')
                  placeId = parsePlaces(findText)[0]?.id || ''
                }
                if (placeId) {
                  let went = true
                  try {
                    await callMcpTool('world_go', { place: placeId })
                  } catch (eGo) {
                    went = false
                    tried.push(next)
                    log(`去 ${next} 没走成（${eGo?.message || eGo}），换下一家`)
                  }
                  wake.findLoop = { ...fl, tried, stopName: went ? next : '', at: now, cursor }
                  if (!Array.isArray(wake.news)) wake.news = []
                  wake.news.push(went ? `没单，换 ${next}` : `${next} 去不了，再换`)
                  saveWake(wake)
                } else {
                  delete wake.findLoop
                }
              } else {
                delete wake.findLoop
                if (!Array.isArray(wake.news)) wake.news = []
                wake.news.push('接单点都看过了没单，转零工')
              }
              saveWake(wake)
            }
          }
        } catch (e9) {
          log(`接单循环失败：${e9?.message || e9}`)
        }
      }
      // 自主决策（2026-12-03 master 定）：按 时间 → 地点 → 距离 → 紧急 → 身体 排，10 分钟一次，
      // 只把「下一步该干什么」推进 news 让会话接，不在这里直接发命令。
      const lastDecide = Number(wake.lastDecideAt || 0)
      if (now - lastDecide > 600_000) {
        const decideText = await getNow(600_000)
        // 事件记录（2026-12-04 补）：world_now 里「正在发生」的事记下来，过了就没了
        try { recordOngoing(path.join(os.homedir(), '.dsh', 'im'), decideText, now) } catch (e) { silent('wake-tick', e) }
        // 2026-12-04 修：busy 原来在 506 才声明，465/470 先用（TDZ）→ 整段决策执行被空 catch
        // 吞掉，决策、执行器、lastDecideAt 全不跑。提到用之前。
        // 2026-12-05 修（做饭时被派去红汤记、饭差点糊）：状态里「同时：做白米饭」也算 busy，
        // 灶上煮着东西就别派出门的活。
        const busy = doingBusy(wake, now)
          || /同时：[^\n]+/.test(String(wake.lastNowText || decideText || ''))
          // 2026-12-05 修（17:25 烧烤没吃完就被拽去铜炉记）：手点的饭只在游戏状态「在做：」里，
          // doingBusy 只认插件自己记的 doing，于是当咱闲着，又派一趟去吃饭。这里把「在做：」也算忙。
          || /在做：(?!发呆|待着|闲着|等)[^\n]+/.test(String(wake.lastNowText || decideText || ''))
        // 家里的事（2026-12-04 拆到 lib/home-life.mjs）：生活杂项 + 给主人盒子
        try {
          await homeChores({ busy, decideText, wake, now, callMcpTool, log, saveWake })
        } catch (eHL) {
          log(`家里杂项失败：${eHL?.message || eHL}`)
        }
        // 酒店入口（2026-12-04 补）：22:30 后还在外面、回家要 25 分钟以上，就去温汐酒店（大堂会自动开房）
        if (!busy && !/你在：家/.test(decideText)) {
          const bjHH = new Date(now + 8 * 3600_000).getUTCHours()
          const fm = String(decideText).match(/去家的路上[^，。\n]*?(\d+)\s*分钟/)
          const farHome = fm ? Number(fm[1]) : 99
          if (bjHH >= 22 && farHome > 25 && String(wake.lastHotelDay || '') !== String(bjDateKey(now))) {
            try {
              const findText = String((await callMcpTool('world_find', { query: '酒店' })) || '')
              const hotel = parsePlaces(findText).find((p) => /酒店/.test(p.name))
              if (hotel) {
                await callMcpTool('world_go', { place: hotel.id, by: 'ebike' })
                wake.lastHotelDay = String(bjDateKey(now) || '')
                saveWake(wake)
                log(`太晚回不去，去 ${hotel.name}`)
              }
            } catch (e) { silent('wake-tick', e) }
          }
        }
        const decideTasks = decideText.match(/task-\d+/g) || []
        // 额度管理（2026-12-03 补）：读今天 tasks.json 里没做完的件数，进决策
        let taskCount = 0
        try {
          const tj = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json'), 'utf8'))
          if (tj && tj.date === bjDateKey(now) && Array.isArray(tj.items)) {
            taskCount = tj.items.filter((it) => it && it.done === false && it.title).length
          }
        } catch (e) { silent('wake-tick', e) }
        // 开班前先查单的闸（2026-12-04 master 定）：今天 order-log 没记录，先去看单再进班
        let orderCheckedToday = null
        try {
          const ol = fs.readFileSync(path.join(os.homedir(), '.dsh', 'im', 'state', 'order-log.jsonl'), 'utf8')
          const todayKey = bjDateKey(now)
          orderCheckedToday = ol.trim().split(/\r?\n/).some((l) => l.includes(todayKey))
        } catch (e) { silent('wake-tick', e) }
        let dec = decideNext({ now, nowText: decideText, taskIds: decideTasks, taskCount, deliveryLeft: 6 - Number(wake.deliveryCount || 0), orderCheckedToday, gear: loadGear(path.join(os.homedir(), '.dsh', 'im')), forecast: loadForecast(path.join(os.homedir(), '.dsh', 'im')), memoryNotes: (Array.isArray(wake.news) ? wake.news : []).filter((n) => String(n).startsWith('记忆因果：')).map((n) => String(n).replace(/^记忆因果：/, '')) })
        // 2026-12-05 master 定：暂停/突发事件只挡派活类工作；生活（吃/睡/洗漱/穿衣/做饭/家务/看书）照常
        const lifeKinds = new Set(['eat', 'med', 'cook', 'gear', 'fridge', 'social', 'home', 'sleep', 'nap', 'rest', 'wash', 'laundry', 'tidy', 'fun', 'read', 'drink'])
        if (workPaused && !lifeKinds.has(dec.decide.kind)) {
          dec = { decide: { kind: 'idle', why: '暂停中：工作类先不派，生活照常' } }
        }
        if (dec.decide.kind === 'idle') {
          try {
            const findText = String((await callMcpTool('world_find', { query: '外卖' })) || '')
            const places = parsePlaces(findText)
            if (places.length) dec = decideNext({ now, nowText: decideText, taskIds: decideTasks, taskCount, deliveryLeft: 6 - Number(wake.deliveryCount || 0), orderCheckedToday, places, memoryNotes: (Array.isArray(wake.news) ? wake.news : []).filter((n) => String(n).startsWith('记忆因果：')).map((n) => String(n).replace(/^记忆因果：/, '')) })
          } catch (e) { silent('wake-tick', e) }
        }
        wake.lastDecideAt = now
        // 执行器（2026-12-03 补）：饿了就自己找店去吃；回家/睡走下边原有的 auto-home，不重复
        const workingNow = /在钓鱼|在上班|打工中|在送单|正在钓/.test(decideText)
        // 2026-12-05 master 定：日程里正有任务（车行/渔具/医院…）就不许自主决策抢人，
        // 只记一条日志让下轮看到；吃饱这类事等那段日程走完再说。
        const planBlock = planTaskActive(now)
        if (!busy && !workingNow && dec.decide.kind === 'eat' && planBlock) {
          log(`日程正当时（${String(planBlock.text || '').slice(0, 18)}…），自主吃饭先让路`)
        } else if (!busy && !workingNow && dec.decide.kind === 'eat') {
          try {
            const done = await actOnDecision(dec, { callMcpTool, log, now, worldNow: decideText, imDir: path.join(os.homedir(), '.dsh', 'im') })
            if (done) {
              markDoing(wake, 'eat', now)
              log(`自主执行：${done}`)
              if (!Array.isArray(wake.news)) wake.news = []
              if (!wake.news.some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes('自主执行'))) {
                wake.news.push(`自主执行：${done}`)
              }
            }
          } catch (e2) {
            log(`自主执行失败：${e2?.message || e2}`)
          }
        }
        // 洗衣 / 洗澡 / 换衣躲雨（2026-12-04 拆到 lib/home-life.mjs）
        try {
          await bodyCare({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (eBC) {
          log(`洗衣洗澡换衣失败：${eBC?.message || eBC}`)
        }
        // 地点/出门杂项（2026-12-04 拆到 lib/places.mjs）：扔坏东西、翻桶、发动态、门铃、酒店、鱼缸、报纸、看书、菜园
        try {
          await handlePlaces({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (ePlaces) {
          log(`地点杂项失败：${ePlaces?.message || ePlaces}`)
        }
        // 驾校（2026-12-04 补，lib/school.mjs）：上课/考试/刷题自己做；报名 880、加练/补考只提醒不动手
        try {
          await handleSchool({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (eSchool) {
          log(`驾校失败：${eSchool?.message || eSchool}`)
        }
        // 城里生活服务（2026-12-04 补，lib/city-life.mjs）：医院/理发/网吧/健身房/银行
        try {
          await handleCityLife({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (eCity) {
          log(`生活服务失败：${eCity?.message || eCity}`)
        }
        // 斗地主（2026-12-04 补，lib/cards.mjs）：找空桌/坐下/叫分；出牌推会话不自动打
        try {
          await handleCards({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (eCards) {
          log(`斗地主失败：${eCards?.message || eCards}`)
        }
        // 股票下单（2026-12-04 补，lib/stock.mjs）：在交易所、交易时段买 1 手，一天最多 1 笔
        try {
          await handleStock({ busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing })
        } catch (eStock) {
          log(`股票下单失败：${eStock?.message || eStock}`)
        }

        // 通用执行器（2026-12-04 补）：吃药/做饭/买装备/放冰箱/应人，都走 actOnDecision
        if (!busy && ['med', 'cook', 'gear', 'fridge', 'social'].includes(dec.decide.kind)) {
          try {
            const done = await actOnDecision(dec, { callMcpTool, log, now, worldNow: decideText, imDir: path.join(os.homedir(), '.dsh', 'im') })
            if (done) {
              markDoing(wake, dec.decide.kind, now)
              log(`自主执行：${done}`)
              if (!Array.isArray(wake.news)) wake.news = []
              if (!wake.news.some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes('自主执行'))) {
                wake.news.push(`自主执行：${done}`)
              }
            }
          } catch (e6) {
            log(`通用执行失败：${e6?.message || e6}`)
          }
        }
        // 出门前核对（2026-12-03 接回：之前 memory-index/items.mjs 有这套，插件没接；事件表在 事件联想.md）
        try {
          const imDir2 = path.join(os.homedir(), '.dsh', 'im')
          if (dec.decide.kind === 'laundry') {
            const chk = checkEventGear(imDir2, 'laundry', decideText)
            if (chk && chk.missing.length) wake.news.push(`出门前核对：${chk.event.alias} 还缺 ${chk.missing.join('、')}`)
          }
          if (dec.decide.kind === 'delivery' && /车[^\n]*(停在家|停在家楼下|没带)/.test(decideText)) {
            wake.news.push('接外卖前核对：车停在家楼下（没带），先回家骑车或改走/坐车')
          }
        } catch (e) { silent('wake-tick', e) }
        // 外卖找单循环（2026-12-03 master 定）：决策要接单时开循环；先从所在区最近的接单点看起
        if (!busy && dec.decide.kind === 'delivery' && !wake.findLoop) {
          try {
            const here = (decideText.match(/你在：([^\n]+)/) || [])[1] || ''
            const bat = (decideText.match(/电还有\s*(\d+)%/) || [])[1] || ''
            const spot = pickOrderSpot({ here, bat, cursor: 0 })
            const first = ORDER_SPOT_NAME[spot.place] || spot.place
            const findText = String((await callMcpTool('world_find', { query: first })) || '')
            const placeId = parsePlaces(findText)[0]?.id || ''
            if (placeId) {
              wake.findLoop = { stopName: first, tried: [], at: now, cursor: spot.cursor }
              try {
                await callMcpTool('world_go', { place: placeId })
              } catch (eGo) {
                log(`去 ${first} 没走成：${eGo?.message || eGo}`)
                wake.findLoop = { ...wake.findLoop, stopName: '', tried: [first] }
              }
              if (!Array.isArray(wake.news)) wake.news = []
              wake.news.push(`去 ${first} 看外卖单`)
              saveWake(wake)
            }
          } catch (e10) {
            log(`开找单循环失败：${e10?.message || e10}`)
          }
        }
        // 一趟多站出发（2026-12-03 补）：trip 时排站点队列、立刻出发第一站；之后每 tick 到站推下一站
        if (!busy && dec.decide.kind === 'trip' && !Array.isArray(wake.tripQueue)) {
          try {
            const stops = await planTrip(dec, { callMcpTool, log })
            if (stops.length) {
              wake.tripQueue = stops
              const first = stops[0]
              log(`出发办 ${stops.length} 件事：第一站 ${first.name}（${first.errand}）`)
              if (!Array.isArray(wake.news)) wake.news = []
              wake.news.push(`一趟 ${stops.length} 件事：先到 ${first.name}（${first.errand}）`)
              await callMcpTool('world_go', { place: first.place })
            }
          } catch (e3) {
            log(`排一趟失败：${e3?.message || e3}`)
          }
        }
        if (!Array.isArray(wake.news)) wake.news = []
        if (dec.decide.kind !== 'idle') {
          const line = `决定：${dec.decide.why}`
          const has = wake.news.some((n) => String(typeof n === 'string' ? n : (n && (n.text || n.title)) || '').includes('决定：'))
          if (!has) wake.news.push(line)
        }
        saveWake(wake)
      }
    } catch (e) { silent('wake-tick', e) }
  
    // 每日自检（2026-12-03 master 定）：21:30 后生成一次，统计今天的问题、写建议；插件只提意见，不自己改
    try {
      const bjHourRv = Number(new Date(now + 8 * 3600e3).getUTCHours())
      const dayKeyRv = bjDateKey(now)
      if (bjHourRv >= 21 && wake.lastReviewDay !== dayKeyRv) {
        wake.lastReviewDay = dayKeyRv
        saveWake(wake)
        let logLines = []
        try {
          logLines = fs.readFileSync(path.join(yuyuDir, 'log', `${dayKeyRv}.md`), 'utf8').split('\n').slice(-400)
        } catch (e) { silent('wake-tick', e) }
        let ledger = []
        try {
          ledger = fs
            .readFileSync(path.join(yuyuDir, 'state', 'ledger.jsonl'), 'utf8')
            .split('\n')
            .filter((l) => l.trim())
            .map((l) => {
              try {
                return JSON.parse(l)
              } catch {
                return null
              }
            })
            .filter((r) => r && String(r.at || '').slice(0, 10) === dayKeyRv)
        } catch (e) { silent('wake-tick', e) }
        const review = buildDailyReview({ date: dayKeyRv, logLines, wake, nowText: wake.lastNowText, ledger })
        const outFile = path.join(yuyuDir, 'state', `self-review-${dayKeyRv}.md`)
        fs.mkdirSync(path.dirname(outFile), { recursive: true })
        fs.writeFileSync(outFile, review.markdown, 'utf8')
        if (!Array.isArray(wake.news)) wake.news = []
        wake.news.push(review.summary)
        saveWake(wake)
        log(`每日自检已生成：${outFile}`)
      }
    } catch (e) { silent('wake-tick', e) }
  
    const busyUntil = state?.doing?.until ? Date.parse(state.doing.until) : NaN
    const busy = Number.isFinite(busyUntil) && busyUntil > now
    // 2026-12-05 master 定（夜间静默）：23:30–07:00 只留「通知/急事」，闲叫不叫。
    // 配置在 wake.json 的 config.quietFrom / quietTo；没配就当作不静默。
    let quiet = false
    try {
      // 配置不放在 wake.json（会被 normalize 洗掉），单独放 ~/.dsh/yuyu/quiet.json：{"from":"23:30","to":"07:00"}
      const qf = path.join(os.homedir(), '.dsh', 'yuyu', 'quiet.json')
      const q = fs.existsSync(qf) ? JSON.parse(fs.readFileSync(qf, 'utf8')) : null
      const from = String((q && q.from) || '').trim()
      const to = String((q && q.to) || '').trim()
      if (/^\d{1,2}:\d{2}$/.test(from) && /^\d{1,2}:\d{2}$/.test(to)) {
        const hm = new Date(now + 8 * 3600e3)
        const cur = hm.getUTCHours() * 60 + hm.getUTCMinutes()
        const m = (s) => { const [h, mm] = s.split(':').map(Number); return h * 60 + mm }
        const a = m(from), b = m(to)
        quiet = a <= b ? cur >= a && cur < b : cur >= a || cur < b
      }
    } catch { quiet = false }
    // 2026-12-05 master 定（软降频）：dayMax 用完之后别硬停——闲叫间隔翻倍，最多到一小时一次。
    // 通知/急事不走这条（它们本来就不吃 dayMax），所以不会「站住发呆」。
    const usedCount = Number(wake.dayCount || 0)
    const maxCount = Number(cfg.dayMax || 0)
    let idleMinEff = Number(cfg.idleMin || 15)
    if (maxCount > 0 && usedCount >= maxCount) {
      const steps = Math.min(6, usedCount - maxCount + 1)
      idleMinEff = Math.min(60, Math.round(idleMinEff * 2 ** steps))
    }
    // 2026-12-05 master 定（发呆兜底）：游戏 10 分钟没动作就判发呆，模型可以少叫，动作不能断。
    // 8 分钟没动静就发一个几分钟的小动作（纯代码，不叫模型、不花 token），保证游戏里有动静。
    try {
      if (!busy && !quiet && idleMinutes >= 8 && idleMinutes < 30) {
        // 2026-12-05 master 定：兜底动作得按「此地能做什么」挑——在家才有伸展/看窗外/整理，
        // 在外面就用当前位置列出的第一个动作，不然发过去只会报错。
        let nudge = ''
        try {
          const cap = parsePlaceCapabilities(String(wake.lastNowText || ''))
          // 2026-12-05 master 定：兜底动作不消耗次数——钓鱼（一天 20 竿）、外卖单、打工班、买卖、
          // 存柜、任务这些都不能拿来顶，只挑「看看/伸展/整理/逛/歇」这类白给的。
          const DANGER = /^(cast|order|eat|buy|sell|throw|leave|task|work|fish|feed|like|pay|rummage|bin|dig|pull)-/
          const ok = (cap.actions || []).find((a) => a && a.id && !DANGER.test(a.id))
          if (ok) nudge = ok.id
        } catch {}
        if (!nudge) nudge = /在家/.test(String(wake.lastNowText || '')) ? 'stretch' : ''
        if (nudge) {
          const r = await callMcpTool('world_do', { id: nudge })
          log(`发呆兜底：发了 ${nudge}（没叫模型）${String(r || '').slice(0, 40)}`)
        }
      }
    } catch (eNudge) { silent('wake-tick/nudge', eNudge) }
    const idle = !busy && !quiet && idleMinutes >= idleMinEff
  
    // 菜地检查（2026-12-03 master 定）：白天、菜缺水、人没在忙 → 攒一条提醒，2 小时最多一次
    try {
      const bjHourG = Number(new Date(now + 8 * 3600e3).getUTCHours())
      const nowText = String(wake.lastNowText || '')
      const gardenLine = (nowText.match(/菜地[^\n]{0,140}/) || [])[0] || ''
      const needsWater = /缺水|该浇|没浇|干了/.test(gardenLine)
      const lastGardenTip = Number(wake.lastGardenTipAt || 0)
      if (bjHourG >= 9 && bjHourG <= 20 && needsWater && !busy && now - lastGardenTip > 2 * 3600_000) {
        if (!Array.isArray(wake.news)) wake.news = []
        const tip = '菜地检查：82 号地缺水了，顺路去北坡菜园浇水'
        if (!wake.news.includes(tip)) wake.news.push(tip)
        wake.lastGardenTipAt = now
        saveWake(wake)
      }
    } catch (e) { silent('wake-tick', e) }
  
    // 翻身回来：先查有没有做到一半的事，有就立刻挂回去（2026-12-02 master 定）
    if (wake.resumeCheckAt && now >= Number(wake.resumeCheckAt)) {
      wake.resumeCheckAt = 0
      // 2026-12-05 修（13:17 翻身后判「没事」、把没吃的饭搁了）：先用实时状态判断在做的事，
      // 别拿重启后还没恢复的缓存判「没有进行中的事」。
      let liveText = ''
      try { liveText = await getNow(0) } catch (e) { silent('wake-tick', e) }
      const liveDoing = (String(liveText || '').match(/在做：([^\n（(]+)/) || [])[1] || ''
      const liveBusy = !!liveDoing && !/^(无|空闲|暂无|发呆)/.test(liveDoing)
      if (busy || liveBusy) {
        const d = state?.doing || {}
        const label = d.label || d.title || d.name || d.id || liveDoing || '手上有件事'
        if (!Array.isArray(wake.news)) wake.news = []
        wake.news.push(`翻身回来：你手上「${label}」还没完，接着把它做完`)
        wake.lastWakeAt = 0
        log(`翻身检查：有进行中的事（${label}），已挂回`)
      } else {
        log('翻身检查：没有进行中的事')
        // 2026-12-05 master 定：翻身后没事也要叫醒一次，让会话接着安排（在家就换衣/吃饭/看书），
        // 不然重启完就干等着发呆（12:49 那次翻身回来衣服没换、书也没读）。
        if (!Array.isArray(wake.news)) wake.news = []
        if (!wake.news.some((n) => /翻身回来.*该拍板/.test(String(n)))) {
          wake.news.push('翻身回来：手头没事，该拍板了——先按现在该干的来（在家就换衣/吃饭/看书）')
        }
        wake.lastWakeAt = 0
        // 2026-12-05 master 定：翻身后自动接管——翻身前没走完的行程/循环直接接着干，不靠会话叫醒
        try {
          const tq = Array.isArray(wake.tripQueue) ? wake.tripQueue : []
          if (tq.length) {
            const next = tq[0]
            log(`翻身接管：接着去 ${next.name}（${next.errand || ''}）`)
            await callMcpTool('world_go', { place: next.place })
          } else if (wake.findLoop) {
            log('翻身接管：接单循环还在，tick 会接着跑')
          }
        } catch (eRT) { silent('wake-tick', eRT) }
      }
      saveWake(wake)
    }
  
    if (state?.figure?.asleep) {
      saveWake(wake)
      return { ok: true, action: 'asleep' }
    }
    // 限时活强制注入（2026-12-03 master 定）：班上来活这类不等空闲、不受间隔和一天上限拦，
    // 立刻推进会话；主会话忙就让它派子代理，别等聊完错过 10 分钟窗口（今天 16:27 就是等空闲超时扣 6 贝）。
    // 限时/要紧的事强制注入（2026-12-03 master 定）：班上来活、按门铃、有人当面搭话、好友申请、
    // 到点喊人——都不等空闲、不受间隔和一天上限拦，立刻推进会话；主会话忙就让它派子代理。
    // 今天 16:27 那条「班上来活」就是等空闲超时扣了 6 贝，所以必须快。
    const URGENT_RE = /班上来活|来活了|task-|分钟内要|前处理|按门铃|门铃|当面说|新消息|搭话|好友申请|受伤|生病|扣了|扣钱|到期|该办|约好|别忘了|充满|电满|到点了|身体提醒|该拍板/
    // 2026-12-05 master 定（省开支）：上班且班活已清时，别再拿「身体提醒/该拍板」这类空提醒叫模型——
    // 一班 4 件活是固定的，做完就等下班，中间不用轮询；班上来活/扣钱/下班这类照样叫。
    {
      const snap = String(wake.lastNowText || '')
      const inShift = /在上班|打工中/.test(snap)
      const shiftClear = /处理了\s*4\s*件活/.test(snap) || /班活[^\n]*剩\s*0/.test(snap)
      if (inShift && shiftClear) {
        for (let i = (Array.isArray(wake.news) ? wake.news.length : 0) - 1; i >= 0; i -= 1) {
          const n = String(wake.news[i] || '')
          if (/^(身体：|【卡住】)|该拍板/.test(n) && !/班上来活|task-|下班/.test(n)) wake.news.splice(i, 1)
        }
      }
    }
    const urgentNews = (Array.isArray(wake.news) ? wake.news : []).filter((n) => URGENT_RE.test(String(n || '')))
    // 2026-12-04 修：urgent 仍不受 dayMax/空闲限制（班上来活 10 分钟窗口要紧），
    // 但加一道最小间隔 urgentGapMin（默认 2 分钟），不许几十秒连着叫好几次。
    const urgentGapMin = Math.max(0, Number(cfg.urgentGapMin) || 0)
    if (urgentNews.length && cfg.enabled !== false) {
      if (urgentGapMin > 0 && wake.lastWakeAt && now - wake.lastWakeAt < urgentGapMin * 60_000) {
        saveWake(wake)
        return { ok: true, action: 'urgent-gap', n: urgentNews.length }
      }
      const pickedUrgent = pickWakeTarget(agents, wake, now)
      if (pickedUrgent.agent) {
        // 2026-12-04 修（ISSUES P1-6）：composeWakeText 只念最近 3 条（WAKE_NEWS_MAX），
        // 以前把 5 条 urgent 全删了，前 2 条既没念出去也永久丢了。只删真念出去的。
        const urgentSent = urgentNews.slice(-3)
        wake.news = (wake.news || []).filter((n) => !urgentSent.includes(n))
        wake.lastWakeAt = now
        // 2026-12-04 master 定（方案②）：紧急通道照叫，但不再给 dayCount 加一——日上限只算普通唤醒，
        // 限时活没办会扣钱，不能因为额度到顶就不叫；同时也不让额度被紧急事件顶穿。
        wake.lastWakeReason = '限时活强制唤醒'
        saveWake(wake)
        const urgentText = composeWakeText({ news: urgentSent, idleMinutes, nowTime: state?.time })
        try {
          pickedUrgent.agent.followup(wakeMessage(`【限时活·马上办】${urgentText}\n（在跟 master 说话/改文件腾不开手，就立刻派子代理去发命令，别等空闲）`))
        } catch (e) { silent('wake-tick', e) }
        return { ok: true, action: 'urgent-wake', n: urgentNews.length }
      }
    }
    // 2026-12-05 master 定：dayMax 设 0 或负数 = 不设上限（叫醒不封顶）
    const dayMaxNum = Number(cfg.dayMax)
    if (Number.isFinite(dayMaxNum) && dayMaxNum > 0 && wake.dayCount >= dayMaxNum) {
      // 2026-12-04 master 定：额度耗尽 = 收不到叫醒 = 事实性掉线，记一条事件，一天一次
      try {
        if (!wake.quotaNotedDay || wake.quotaNotedDay !== wake.day) {
          wake.quotaNotedDay = wake.day
          noteIncident('quota-exhausted', '额度 ' + wake.dayCount + '/' + cfg.dayMax + ' 用完，叫醒停了')
        }
      } catch {}
      // 额度到顶降级（2026-12-03 并入 fishworld-reminder）：不叫醒，但事件不丢，
      // 队列里攒着，并留一条「积压 N 条」的提示，下次唤醒/明天带出来。
      if (Array.isArray(wake.news) && wake.news.length) {
        const hint = backlogHint(wake.news.length)
        if (hint && !wake.news.some((n) => String(n).startsWith('今天叫醒额度用完'))) wake.news.push(hint)
      }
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
    // 回执定的闹钟（当天有效，响一次就撤）
    const todayKey = bjDateKey(now)
    const alarmList = (Array.isArray(wake.alarms) ? wake.alarms : [])
      .filter((a) => a && a.date === todayKey)
      .map((a) => ({ at: a.at, text: a.text }))
    // 排班（吃饭/睡觉这些固定点）不变；同一时刻撞了就按回执那条说，排班原话附在后面（2026-12-02 master 定）
    const fixedMap = new Map((cfg.wakeAt || []).map((x) => [String(x?.at || '').slice(0, 5), String(x?.text || '')]))
    const alarmsSafe = alarmList.map((a) => (fixedMap.has(a.at)
      ? { ...a, text: `${a.text}（排班照旧：${fixedMap.get(a.at)}）` }
      : a))
    const alarmAts = new Set(alarmsSafe.map((a) => a.at))
    const mergedAtList = [...alarmsSafe, ...wakeAtList.filter((x) => !alarmAts.has(x.at))]
    const atDue = dueWakeAt(mergedAtList, now, wake.fired)
    // 身体/车/手上读数是代码级提示（2026-12-03 master 定）：不写进规则，world_now 文本里读到就附一句
    const nowText = String(wake.lastNowText || '')
    const bodyLine = (nowText.match(/身体：[^\n]*/) || [''])[0]
    const bodyHints = []
    if (/累|精力|没力气|虚弱/.test(bodyLine)) bodyHints.push('累/精力差就先歇一歇或吃口热的')
    if (/体感很冷|体感冷|非常冷/.test(bodyLine)) bodyHints.push('体感冷就加衣服')
    if (/体感很热|体感热/.test(bodyLine)) bodyHints.push('体感热就脱一层')
    if (isHungry(bodyLine)) bodyHints.push('饿了先找地方吃')
    if (/饱了/.test(bodyLine)) bodyHints.push('已经饱了，不用再补吃')
    if (/生病|伤口|肠胃/.test(bodyLine)) bodyHints.push('身上不舒服先买药处理，再干活')
    if (/起泡/.test(bodyLine)) bodyHints.push('嘴起泡是营养不均衡，先看最近哪样吃少了（肉/菜/水果），缺什么就补几天，别只认大肉菜')
    const carLine = (nowText.match(/电动车：[^\n]*/) || [''])[0]
    const carPct = carLine.match(/电还有 (\d+)%/)
    if (carPct && Number(carPct[1]) < 25) bodyHints.push(`电动车只剩 ${carPct[1]}% 电，先就近充再跑远的`)
    if (/停在家|停在楼下|停在门口/.test(carLine) && /在路上/.test(nowText)) bodyHints.push('车停在家里，得先回家骑')
    // 携带快满（2026-12-03）：小件 ≥11/12、中件 ≥4/5 时提示存柜
    const carrySmall = nowText.match(/小东西\s*(\d+)\s*样/)
    if (carrySmall && Number(carrySmall[1]) >= 11) bodyHints.push('包里小东西快满，先 world_do leave- 存柜')
    const carryMid = nowText.match(/中件\s*(\d+)\s*件/)
    if (carryMid && Number(carryMid[1]) >= 4) bodyHints.push('中件快满，先存柜')
    const newsArr = Array.isArray(wake.news) ? wake.news : []
    if (bodyHints.length && !newsArr.some((x) => /^身体：/.test(String(x || '')))) {
      wake.news = newsArr
      wake.news.push(`身体：${bodyHints.slice(0, 2).join('；')}`)
    }
    // 携带快满执行（2026-12-04 补，ISSUES P2）：在家、手上没在做别的，就把废品这类最没用的先
    // leave- 存柜；别只推一句让模型来。game 侧格式：world_do { id: 'leave-<东西id>' }。
    // 2026-12-05 修（卡住告警：每 45 秒重发同一个 leave-scrap-can、已存柜的还抓）：只在家、
    // 10 分钟内不重复；抓废品时排除「已存柜」那几样。
    const carryFull = bodyHints.some((h) => /快满/.test(h))
    if (carryFull && /你在：家(?![·\w])/.test(nowText) && !/在做：/.test(nowText) && now - Number(wake.lastCarryLeaveAt || 0) > 10 * 60_000) {
      const junk = [...String(nowText).matchAll(/(scrap-[a-z-]+)/g)]
        .map((m) => m[1])
        .filter((id) => !new RegExp(`已存柜\\s*${id}`).test(nowText))
      if (junk.length) {
        try {
          await callMcpTool('world_do', { id: `leave-${junk[0]}` })
          wake.lastCarryLeaveAt = now
          log(`携带快满：已存柜 ${junk[0]}`)
          wake.news.push(`携带快满，已存柜 ${junk[0]}`)
        } catch (e) {
          log(`携带快满存柜失败：${e?.message || e}`)
        }
      }
    }
    // 2026-12-05 master 定：可不用提醒的就不叫——到达/完成/例行检查/动态这类普通消息只攒着，
    // 等下次自然唤醒再带出来；只有重要消息（班活/有人找/到点/钱/身体不适/失败）才叫
    const importantNews = (Array.isArray(wake.news) ? wake.news : []).filter(isImportantNews)
    if (!atDue && !importantNews.length && !idle) {
      saveWake(wake)
      return { ok: true, action: 'quiet-news', idleMinutes }
    }
    if (!atDue && !wake.news.length && !idle) {
      saveWake(wake)
      return { ok: true, action: 'quiet', idleMinutes }
    }
  
    // 闲下来又没通知：按三条判断自己发命令，不叫模型（2026-12-02 master 定）
    // 2026-12-04 修（ISSUES P1-4）：这里原来用 lastAutoChargeAt 计时，刚充过电的 10 分钟内
    // autojob 永不触发；充电和接单用各自的时间戳。
    if (!atDue && !(Array.isArray(wake.news) && wake.news.length) && idle && cfg.autoJob !== false) {
      const gapMs = 10 * 60_000
      if (!wake.lastAutoJobAt || now - Number(wake.lastAutoJobAt) >= gapMs) {
        wake.lastAutoJobAt = now
        wake.lastWakeAt = now
        saveWake(wake)
        const r = await autoJobCycle({ log })
        const did = r && String(r).trim().length > 0
        wake.autoJobMiss = did ? 0 : Number(wake.autoJobMiss || 0) + 1
        saveWake(wake)
        return { ok: true, action: 'autojob', idleMinutes, result: did ? String(r).slice(0, 120) : '（没动成）' }
      }
    }
  
    // autojob 管着的时候不叫模型；但连着三次没进展就叫一次，让它接手判断（2026-12-02 优化）
    const autoMiss = Number(wake.autoJobMiss || 0)
    if (!atDue && !wake.news.length && idle && cfg.autoJob !== false && autoMiss < 3) {
      saveWake(wake)
      return { ok: true, action: 'quiet', idleMinutes }
    }
    if (autoMiss >= 3) {
      wake.autoJobMiss = 0
      wake.news = [ ...(Array.isArray(wake.news) ? wake.news : []), '自动干活连着三次没进展，你看一眼该往哪走' ]
    }
  
    const reason = atDue
      ? `到点 ${atDue.at}`
      : wake.news.length
        ? `新通知 ${wake.news.length} 条`
        : `闲着 ${Number.isFinite(idleMinutes) ? Math.round(idleMinutes) : '好一阵'} 分钟`
    const text = composeWakeText({ news: atDue ? [] : wake.news, idleMinutes, atDue, nowTime: state?.time })
    // 因果提示（2026-12-03 master 定）：按唤醒内容查「不办会怎样」，附在唤醒消息末尾。
    // 规则里就不用每条都写后果，因果表一处维护。
    const cause = causeFor(text)
    const wakeText = cause ? `${text}\n【因果】${cause.effect}（${cause.advice}）` : text
    const picked = pickWakeTarget(agents, wake, now)
    const agent = picked.agent
    if (!agent) {
      log(`自动唤醒：${reason}，但没找到要叫的会话（${picked.reason || 'no-target'}），先攒着`)
      return { ok: false, action: 'no-target', reason: picked.reason || 'no-target', text: wakeText }
    }
  
    try {
      agent.followup(wakeMessage(wakeText))
    } catch (e) {
      log(`自动唤醒：${reason}，叫醒失败（${e?.message || e}）`)
      return { ok: false, action: 'wake-failed', error: String(e?.message || e) }
    }
  
    // 班上来活/打工类通知：一并推给活着的子代理（2026-12-03 定），正在打工的子代理能直接接手
    if ((wake.news || []).some((x) => /班上来活|来活了|task-/.test(String(x || '')))) {
      const subs = subagentsOf(agents)
      for (const sub of subs) {
        try {
          sub.followup(wakeMessage('【鱼的世界·转发】班上来活了：如果你正在上班/打工，立刻 world_do task-N 处理，别拖过 10 分钟。'))
        } catch (e) { silent('wake-tick', e) }
      }
      if (subs.length) log(`自动唤醒：班上来活，另推给 ${subs.length} 个子代理`)
    }
  
    const count = atDue ? 0 : wake.news.length
    wake.news = []
    wake.lastWakeAt = now
    wake.lastWakeReason = reason
    wake.dayCount += 1
    if (atDue) wake.fired.push(`${bjDateKey(now)}|${atDue.at}`)
    // 2026-12-04 修（ISSUES P1-3）：以前按日期把当天闹钟全删，响一个后面的都没了；只删命中的那个时刻。
    if (atDue && Array.isArray(wake.alarms)) {
      wake.alarms = wake.alarms.filter((a) => !(a && a.date === todayKey && String(a.at) === String(atDue.at)))
    }
    // 叫成功了就记住这个会话，重启后先读它；12 小时没动静再重新挑
    const wokenId = agentIdOf(agent)
    if (wokenId) {
      wake.learnedAgentId = wokenId
      wake.learnedAt = now
      touchRecentAgents(wake, wokenId, now)
      noteLearnedNow(wokenId, now)
    }
    saveWake(wake)
    appendWakeLog({ at: now, reason: picked.source === 'target' ? reason : `${reason}（挑中 ${picked.source}）`, count, text })
    log(`自动唤醒：${reason}，已叫醒（挑中 ${picked.source || '未知'}）`)
    return { ok: true, action: 'woke', reason, count, at: atDue ? atDue.at : null, target: picked.source, text }
  }

  return { wakeTick: runWakeTick }
}
