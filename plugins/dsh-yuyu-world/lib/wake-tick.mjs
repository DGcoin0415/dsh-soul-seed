/**
 * 鱼世界 · 唤醒主循环（wakeTick）2026-12-03 从 index.js 拆出
 * 依赖全部由 index.js 注入；这里只做「该不该叫醒 / 叫醒谁 / 叫醒后记什么」。
 */
import { silent } from './silent.mjs'
// 2-3（12-16 改动单）：news 队列的两条线从 wake-policy 取，别在本地再写 30/60
import { NEWS_BACKLOG, NEWS_MAX } from './wake-policy.mjs'
import { isBusyNow } from './busy-wake.mjs'
import { evaluateWakeMiss, markWoken } from './wake-miss.mjs'
import { expireStaleManual, autocloseManualByDone } from './manual-tasks.mjs'
import { runSelfHeal } from './self-heal.mjs'
import { readOwner } from './game-lock.mjs'
import { wakeOwnerSession } from './owner-wake.mjs'
import { bikeReminder, readWorldSnapshot } from './bike-resource.mjs'
import { deliveryNow } from './day-plan.mjs'
import { runDueActionPromises } from './action-promises.mjs'
import { addIntent, activeIntent, syncBridge, syncTrack } from './intent-board.mjs'
import { resumeNotice } from './resume.mjs'
import { inSpotWindow } from './delivery-window.mjs'
import { remind, PRI, textOf } from './remind.mjs'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
import { isHungry } from './life.mjs'
import { noteIncident } from './incidents.mjs'
import { duePromises } from './promise-due.mjs'
import { detectScene } from './scene.mjs'
import { shouldSync, parseGuideVersion } from './guide-sync.mjs'
import { makePlaceActions, parsePlaceCapabilities } from './place-actions.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decideNext, parsePlaces } from './decide.mjs'
import { actOnDecision, doingBusy, markDoing, planTrip } from './act.mjs'
import { loadBlocks, composeBlocks } from './track-blocks.mjs'
import { chargeState } from './travel-by.mjs'
import { hasFreshFish } from './fishing.mjs'
import { loadGear, checkEventGear } from './gear.mjs'
import { loadForecast } from './weather.mjs'
import { loadShopItems } from './shop.mjs'
import { recordOngoing } from './events.mjs'
import { makePlaces } from './places.mjs'
import { readMemoryCauses, findRelevantCauses, formatCauses } from './memory-causes.mjs'
import { makeSchool } from './school.mjs'
import { makeCards } from './cards.mjs'
import { makeStockAction } from './stock.mjs'
import { makeHomeLife } from './home-life.mjs'
import { appendTaskNote } from './task-note.mjs'
import { handoverLine, writeHandover } from './handover.mjs'
import { whoFrom, lastWordsOf, pickReply, avoidRepeat } from './reply.mjs'
import { parseFriendRequests, pickToAccept, looksNormal } from './friend-accept.mjs'
import { evolveOnce } from './evolve.mjs'
import { canSay } from './say-gate.mjs'
import { ALL_KINDS, shouldWakeFor } from './notify-kinds.mjs'
import { absorbNow } from './absorb-now.mjs'
import { pendingTasks, tasksToHandle, shiftDone } from './shift-tasks.mjs'
import { addIncome } from './ledger.mjs'
import { parseShiftPay, shiftPayKey } from './shift-pay.mjs'
import { detectVariables, writeNextDayPlan, readTomorrowPlan, planToTrack, planPullDecision, VAR_COOLDOWN_MS } from './track-vars.mjs'
import { TRACK_ONLY, buildTrack } from './track-gen.mjs'
import { advanceTrackByNow, dueTrackStep, trackStepCall } from './track.mjs'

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

/** 自愈巡检用：读 schedule.json（起床例行的 at 在里面）；读不到返回 null。 */
function readScheduleForSelfHeal() {
  try {
    const dir = String(process.env.DSH_YUYU_HOME || '').trim()
    const base = dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'yuyu')
    return JSON.parse(fs.readFileSync(path.join(base, 'schedule.json'), 'utf8'))
  } catch {
    return null
  }
}

/** 每次自愈写一行到 state/self-heal.jsonl（时间/类型/动作/结果）。 */
function appendSelfHealLine(entry) {
  try {
    const dir = String(process.env.DSH_YUYU_WORKSPACE || '').trim()
    const base = dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'im')
    const file = path.join(base, 'state', 'self-heal.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8')
  } catch (e) { silent('wake-tick/self-heal-log', e) }
}

/** 接单点 id → world_now 里显示的名字（找单循环靠名字判断到没到店）。 */
const handlePlaces = makePlaces()
const handleSchool = makeSchool()
const handleCards = makeCards()
const handleStock = makeStockAction()
const { homeChores, bodyCare } = makeHomeLife()

// 2026-12-04 master 定：不再维护「现实里猜的 id → 中文名」映射；显示时直接用台账/回执里的名字
const ORDER_SPOT_NAME = {}

// 0-7（12-16 改动单）：「排队中·未确认」「同一条命令刚发过」是队列回执，不是世界现状，
// 不能写进 lastNowText、也不能当成 world_now 的结果用。
export function isQueueNoise(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return false
  return /^(排队中·未确认|已排队·未确认|已发出：world_now|（同一条命令|（这条刚)/.test(s)
}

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
    // 0-7：队列回执（排队中/刚发过）不是世界现状，不缓存、不记账。
    if (!isQueueNoise(fresh) && fresh) {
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
  const tickMs = typeof now === "function" ? now() : Number(now)
  // 2026-12-19 回话闸执行器：回话里承诺的世界动作到期 → 这里直接补发，不经过模型（失败只报一次，不重试）
  try { await runDueActionPromises(callMcpTool, tickMs, (m) => { try { log(m) } catch {} }) } catch {}
    const wake = ensureWake()
    // 2026-12-19 统一意图台面：每拍把桥待办、今日轨道投影进台面（各自仍存原文件，台面只做统一视图与冲突判定）
    try { syncBridge({ now: tickMs }) } catch {}
    try { syncTrack(wake.track || [], { now: tickMs }) } catch {}
    // 2026-12-19 master 定：被别的会话/重启打断、好久没动 → 醒来先续上（只在真没动 + 有欠账时提醒一次，10 分钟内不重复）
    try {
      const rn = resumeNotice({ wake, tickMs, hasPending: !!wake.pendingAction })
      if (rn) {
        wake.news = Array.isArray(wake.news) ? wake.news : []
        wake.news.push(rn.text)
        wake.resumeAt = tickMs
        log(`断点续跑：${rn.text}`)
      }
    } catch {}
    // 2026-12-18 21:56 master 定：影子每拍都算（不挂 autojob 分支、不吃 token），出错写日志别吞
    // 根因：原来挂在 autojob 的 10 分钟分支里，翻身之后一次都没进过（runnerShadow 一直是 null）
    try {
      const { shadowTurn, RUNNER_CFG } = await import('./runner.mjs')
      const { buildPoolAll, buildCtx, appendShadow } = await import('./runner-pool.mjs')
      const pool = buildPoolAll(wake, tickMs)
      const ctx = buildCtx(wake, pool)
      ctx.assumeFresh = true // 2026-12-18 22:32：tick 自己每拍核状态，不再让旧的 lastCall 把整拍判成「先重拉」
      wake.runnerShadow = shadowTurn({ wake, pool, ctx, now: tickMs })
      appendShadow(wake.runnerShadow, { stage: 'tick', pool: pool.length, battery: ctx.battery, batteryKnown: ctx.batteryKnown })
      // 2026-12-18 master 定「全弄成自动的」：有候选就真发（execute），间隔 ≥6 分钟，失败自己换下一个
      const picked = wake.runnerShadow && wake.runnerShadow.picked
      const lastAct = Number(wake.lastRunnerActAt || 0)
      // 2026-12-20 master 定（治「自动伸展抢动作」）：兜底小动作发之前先看有没有正事在办——
      // 世界队列里还有命令 / 桥待办没做完 / 最近 2 分钟刚发过世界动作，这一拍就不发（让正事先走）。
      let runnerBusy = false
      try {
        const pendingMT = Array.isArray(wake.manualTasks) && wake.manualTasks.some((t) => t && !t.done)
        const recentCut = tickMs - 2 * 60_000
        const recentOther = Math.max(Number(wake.lastActionAt || 0), Number(wake.lastCall || 0), Number(wake.lastGoAt || 0), Number(wake.lastGoSend || 0)) > recentCut
        let queueBusy = false
        try { const { worldQueueBusy } = await import('./home-life.mjs'); queueBusy = worldQueueBusy() } catch {}
        runnerBusy = pendingMT || recentOther || queueBusy
        if (runnerBusy) appendShadow(wake.runnerShadow, { stage: 'skip-busy', picked: picked && picked.id, pendingMT, recentOther, queueBusy })
      } catch {}
      if (picked && picked.kind === 'do' && !runnerBusy && RUNNER_CFG.execute !== false && tickMs - lastAct >= 6 * 60_000) {
        try {
          const out = await callMcpTool('world_do', { id: picked.id })
          wake.lastRunnerActAt = tickMs
          wake.runnerLast = { id: picked.id, at: tickMs, out: String(out || '').slice(0, 120) }
        } catch (eAct) {
          wake.lastRunnerActAt = tickMs
          wake.runnerLast = { id: picked.id, at: tickMs, error: String((eAct && eAct.message) || eAct).slice(0, 160) }
        }
      }
    } catch (eSh) {
      try {
        const { appendShadow } = await import('./runner-pool.mjs')
        appendShadow({ mode: 'shadow', needNow: false, picked: null, skipped: [], nextCheckAt: 0 }, { stage: 'error', error: String((eSh && eSh.message) || eSh) })
      } catch {}
      silent('wake-tick/runner-shadow', eSh)
    }
    // 0-2（12-16 改动单）：拉通知失败熔断——上轮定了退避时刻就等，不再 45 秒硬撞。
    // 注意：这行必须放在 const wake 之后（19:05 巡检抓：放前面触发 TDZ「Cannot access 'wake' before initialization」，
    // 18:53 起每次自动唤醒都在这里报错、整拍停摆）。
    if (Number(wake.notifyNextAt || 0) > tickMs) {
      return { ok: false, action: 'notify-backoff', retryAt: Number(wake.notifyNextAt) }
    }
    // 2026-12-13 master 定：超时（>1 小时）的手动待办**每一拍都清**，不靠 autoJob 触发。
    // 原来只在 autoJob 跑的时候清，15:22 排的活到 17:18 还占着桥，把新活堵在后面。
    try {
      const nExpMT = expireStaleManual(wake, tickMs)
      if (nExpMT) { saveWake(wake); log(`手动待办超时清空：${nExpMT} 条`) }
    } catch (eMTExp) { silent('wake-tick/manual-expire', eMTExp) }
    // 2026-12-14 修（master 抓「早饭吃完了待办还挂着」）：办完的当场关，别干等 60 分钟。
    // 判据见 autocloseManualByDone：world_now 的「到过/做过」行里已经有它，就标 done。
    try {
      const nDoneMT = autocloseManualByDone(wake, String(wake.lastNowText || ''), tickMs)
      if (nDoneMT) { saveWake(wake); log(`手动待办按「今天做过」关掉：${nDoneMT} 条`) }
    } catch (eMTDone) { silent('wake-tick/manual-autoclose', eMTDone) }
    // 2026-12-04 master 定：同一 tick、相邻 tick 共用一份 world_now，别各分支各拉一次。
    // 分档由调用点给：普通分支 60 秒、早晨 2 分钟、到站 3 分钟、决策 10 分钟。
    const getNow = makeNowReader({ callMcpTool, wake, now: () => tickMs })
    const cfg = wake.config
    if (!cfg.enabled) return { ok: true, action: 'disabled' }
    // 2026-12-12 master 定（治「状态停旧快照、到点没人叫」）：每 5 分钟主动拉一次世界现状，
    // 不是只在判断里拒绝旧数据——旧数据没人拉就永远旧。拉回来就写 lastNowText/lastNowAt。
    try {
      const lastAt = Number(wake.lastNowAt || 0)
      if (!lastAt || tickMs - lastAt > 2 * 60_000) {
        const fresh = String((await callMcpTool('world_now', {})) || '')
        // 0-7：队列回执不是世界现状，别写进 lastNowText。
        if (!isQueueNoise(fresh) && fresh) {
          wake.lastNowText = fresh
          wake.lastNowAt = tickMs
          // 2026-12-19：回执（新 world_now）到了就推进轨道——之前 advance() 没人调用，步永远 pending
          try {
            const adv = advanceTrackByNow(wake.track || [], fresh)
            if (adv.advanced) { wake.track = adv.track; wake.trackCursor = adv.cursor }
            // 2026-12-20 goal ⑦（线程=轨道）：只对**显式写了 next 的步骤**做到点自动执行（老步没 next，不受影响）。
            // 闸：桥里还有没做完的 / 队列非空 / 这一步 10 分钟内刚发过 → 不发。
            try {
              const dueStep = dueTrackStep(wake.track || [], tickMs)
              const call = dueStep && dueStep.next ? trackStepCall(dueStep) : null
              if (call) {
                const pendingMT = Array.isArray(wake.manualTasks) && wake.manualTasks.some((t) => t && !t.done)
                const { worldQueueBusy } = await import('./home-life.mjs')
                const busyNow = pendingMT || worldQueueBusy()
                const stepGapOk = tickMs - Number(dueStep.lastSentAt || 0) > 10 * 60_000
                if (!busyNow && stepGapOk) {
                  await callMcpTool(call.tool, call.args)
                  const tr = wake.track || []
                  const st = tr.find((s) => s && s.i === dueStep.i)
                  if (st) { st.lastSentAt = tickMs; st.state = 'done'; st.doneAt = tickMs }
                  saveWake(wake)
                }
              }
            } catch (eAutoStep) { silent('wake-tick/track-autostep', eAutoStep) }
          } catch {}
          saveWake(wake)
        }
      }
    } catch (e5) { silent('wake-tick/now-refresh', e5) }
    // 2026-12-12 master 定：睡多久由 master 当时说，不设默认——他说「睡两小时」就两小时，
    // 没说时长就不自动叫（只记 sleepSince，等人叫或另有安排）。
    try {
      const nowTxt = String(wake.lastNowText || '')
      const sleeping = /在做：睡觉/.test(nowTxt)
      const planH = Number((wake.sleepPlan && wake.sleepPlan.hours) || 0)
      if (sleeping) {
        if (!wake.sleepSince) {
          wake.sleepSince = tickMs
          saveWake(wake)
        } else if (planH > 0 && tickMs - Number(wake.sleepSince) > planH * 3600e3) {
          const out = String((await callMcpTool('world_do', { id: 'wake' })) || '')
          log('按 master 说的睡 ' + planH + ' 小时，自动叫醒：' + out.slice(0, 40))
          wake.sleepSince = 0
          wake.sleepPlan = null
          saveWake(wake)
        }
      } else if (wake.sleepSince) {
        wake.sleepSince = 0
        saveWake(wake)
      }
    } catch (eW) { silent('wake-tick/sleep-wake', eW) }
    // 2026-12-16 master 定（最小一版自愈白名单）：每拍巡检只做白名单 1-4，
    // 白名单外的异常只写诊断、不自动动手；细节在 lib/self-heal.mjs（纯决策 + 注入 IO）。
    try {
      const probeAgent = (id) => {
        try {
          if (!agents || typeof agents.get !== 'function') return null
          const key = String(id || '').trim()
          if (!key) return null
          const bare = key.startsWith('session-') ? key.slice('session-'.length) : key
          const keys = key.startsWith('session-') ? [key, bare] : [key, `session-${key}`]
          for (const k of keys) {
            if (!k) continue
            try {
              const a = agents.get(k)
              if (a) {
                try { if (String(a?.session?.header?.origin || '') === 'subagent') return false } catch {}
                return true
              }
            } catch {}
          }
          return false
        } catch {
          return null
        }
      }
      await runSelfHeal({
        wake,
        now: () => tickMs,
        nowText: String(wake.lastNowText || ''),
        schedule: readScheduleForSelfHeal(),
        callMcpTool,
        saveWake,
        appendLog: appendSelfHealLine,
        reloadKey: typeof readKey === 'function' ? readKey : null,
        owner: readOwner(),
        probeAgent,
        log: (msg) => log(`自愈：${msg}`),
      })
    } catch (eSH) { silent('wake-tick/self-heal', eSH) }
    // 2026-12-05 master 定：暂停/突发事件只挡「派活类」工作（外卖、零工、跑腿、钓鱼、卖东西、行程），
    // 日常生活照常跑（吃饭、睡觉、起床、洗漱、穿衣、做饭、家务）。生活是生活，工作是工作。
    let workPaused = false
    try {
      if (Number(wake.schedulePaused || 0) > Date.now()) {
        workPaused = true
        const bjHp = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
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
    const bjHClear = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
    const bjMClear = new Date(tickMs + 8 * 3600e3).getUTCMinutes()
    const dayKeyClear = new Date(tickMs + 8 * 3600e3).toISOString().slice(0, 10)
    if ((bjHClear > 22 || (bjHClear === 22 && bjMClear >= 30)) && String(wake.lastNewsClearDay || '') !== dayKeyClear) {
      wake.news = []
      wake.lastNewsClearDay = dayKeyClear
      saveWake(wake)
      log('22:30 后旧通知清零')
    }
    // 答应的事并进唤醒（2026-12-04 master 定）：不用靠模型记着跑 promise.mjs due
    // 2026-12-10 修（忘性大：说了不做）：逾期承诺置顶、当天到点的排后面；每次重算前先清旧行，免得积压。
    try {
      const imDir = path.join(os.homedir(), '.dsh', 'im')
      wake.news = wake.news.filter((n) => !/^【答应的事】|^【逾期/.test(textOf(n)))
      const pend = duePromises(imDir)
      for (const p of [...pend].reverse()) {
        wake.news.unshift(`【答应的事】${p.text}`)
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
        // 2026-12-06 修：睡觉时段（23:00–07:30）或正在睡，别跟进重试——23:10 之后一直「还没动」就是这个。
        const bjF = new Date(tickMs + 8 * 3600e3)
        const minF = bjF.getUTCHours() * 60 + bjF.getUTCMinutes()
        const sleepF = minF >= 23 * 60 || minF < 7 * 60 + 30 || /在做：[^\n]*睡/.test(nowText)
        const acted = sleepF || Number(wake.lastActionAt || 0) >= Number(fr.at || 0) || busyInGame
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
        } else if (tickMs - Number(fr.lastCallAt || 0) >= 30_000) {
          fr.count = Number(fr.count || 0) + 1
          fr.lastCallAt = tickMs
          fr.at = tickMs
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
      const msg = String(e?.message || e || '')
      const status = Number(e?.status || 0)
      // 0-2（12-16 改动单）：失败熔断——连续失败按 45s→2m→5m→15m→30m 退避；
      // 401/410（密钥失效 / 接口搬走）算致命，直接停 30 分钟并记 lastFatal，别再刷 581 条。
      const fatal = status === 401 || status === 410 || /E_AUTH|E_MOVED|无效或已作废|HTTP 401|HTTP 410/.test(msg)
      const fails = Number(wake.notifyFails || 0) + 1
      const ladder = [45_000, 120_000, 300_000, 900_000, 1_800_000]
      const wait = fatal ? 1_800_000 : ladder[Math.min(fails - 1, ladder.length - 1)]
      wake.notifyFails = fails
      wake.notifyNextAt = tickMs + wait
      if (fatal) wake.lastFatal = { code: status || (/E_MOVED/.test(msg) ? 'E_MOVED' : 'E_AUTH'), at: tickMs, msg: msg.slice(0, 160) }
      try { saveWake(wake) } catch (e2) { silent('wake-tick/notify-backoff', e2) }
      log(`自动唤醒：拉通知失败（第 ${fails} 次${fatal ? '·致命' : ''}），${Math.round(wait / 1000)} 秒后再试（${msg.slice(0, 120)}）`)
      return { ok: false, action: 'notify-failed', error: msg, retryAt: wake.notifyNextAt }
    }
  
    // 0-2：接上了就把计数清零、撤掉熔断，并补一条 news（只补一次）。
    if (Number(wake.notifyFails || 0) > 0) {
      const was = Number(wake.notifyFails)
      const fatalWas = wake.lastFatal ? String(wake.lastFatal.code || '') : ''
      wake.notifyFails = 0
      delete wake.notifyNextAt
      delete wake.lastFatal
      if (!Array.isArray(wake.news)) wake.news = []
      wake.news.push(`通知恢复：连失败 ${was} 次后重新接上${fatalWas ? `（上次 ${fatalWas}）` : ''}`)
      saveWake(wake)
      log(`自动唤醒：拉通知已恢复（之前连失败 ${was} 次）`)
    }
    // 游标推进 + 相关通知进待叫队列（同一批只叫一次：叫成功才清空）
    const kindSet = new Set(cfg.kinds)
    const items = Array.isArray(notify?.items) ? notify.items : []
    // 2026-12-09：本轮通知留一份，后面按 kind 判「要不要立刻叫」要用
    try { wake.lastNotifyItems = items.slice(-20) } catch {}
    // 2026-12-03：kinds 为空就全收，不再枚举事件名——之前 arrive 没订阅导致到达通知被吞
    // 2026-12-09 按接口文档补：文档一共 13 种 kind，配置写窄了会把 talk / doorbell /
    // friend_request / board 这些「过了就没了」的漏在外面。这里用 ALL_KINDS 兜底。
    const knownKinds = new Set([...ALL_KINDS, ...kindSet])
    const hit = items.filter((x) => x && (kindSet.size === 0 || knownKinds.has(String(x.kind))))
    // 指纹去重（2026-12-03 并入 fishworld-reminder）：kind+分钟+说话者，服务端重推旧事件不再重复进队列
    const fresh = filterFresh(hit, wake.seen)
    wake.seen = Array.from(fresh.seen).slice(-500)
    for (const { item: x } of fresh.fresh) {
      const line = `${String(x.time || '')} ${String(x.text || '')}`.trim()
      if (line) wake.news.push(line)
      // 2026-12-06 修（关联没生效）：游戏通知里就有「到了 X」，之前只从 world_go 回执记到站，
      // 这条通知白收了。现在通知里的到达也写成 lastArriveAt，到站补动作才接得上。
      try {
        if (/到了|到达/.test(line) && !/路上|出发/.test(line)) wake.lastArriveAt = Date.now()
      } catch {}
      // 2026-12-06 master 定：当面搭话不走推送（只在 world_now 的「这里有鱼」里），
      // 收通知时顺手把搭话挑出来。2026-12-09 补：光塞 news 没用（从来不回），现在真回一句。
      try {
        if (/#\d+[^\n]*(说话|搭话|搭讪|问你|跟你聊)/.test(line) && !/^.*（world_say）/.test(line)) {
          remind(wake, { kind: 'social', pri: PRI.HIGH, key: 'social-talk', text: `有人搭话：${line.slice(0, 80)}（回一句 world_say，别装没看见）` })
          // 真回话：走 pickReply 挑话（不会连着说同一句），发之前过 canSay 闸
          // （不在身边又不是好友就不发，免得白撞 E_RULE——17:43 那次就是这么栽的）。
          const talkM = line.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})[^\n]*(说话|搭话|搭讪|问你|跟你聊)/)
          if (talkM) {
            const whoT = talkM[1]
            const recentT = Array.isArray(wake.recentSays) ? wake.recentSays : []
            const nowT = String(wake.lastNowText || '')
            const gateT = canSay({ nowText: nowT, who: whoT, friends: Array.isArray(wake.friendsCache) ? wake.friendsCache : [] })
            if (gateT.ok) {
              const doingT = (nowT.match(/在做：([^\n]+)/) || [])[1] || ''
              const picked = pickReply({ said: line, doing: doingT, atHome: /你在：家/.test(nowT), recent: recentT })
              const sayT = avoidRepeat(String(picked || '在呢'), recentT)
              await callMcpTool('world_say', { fish: whoT, text: sayT })
              wake.recentSays = [...recentT, sayT].slice(-8)
              log(`应人：回了 ${whoT}（${sayT}）`)
            } else {
              log(`应人略过：${gateT.why}`)
            }
          }
        }
      } catch (eTalk) { log(`应人失败：${eTalk?.message || eTalk}`) }
    }
    // 事件已经进本地队列，游标才推进；推走之后服务端不再重给，靠 news 兜着（不会丢）
    // 2026-12-04 修（ISSUES P1-7）：这批事件超过队列上限时先不推游标，下一轮重拉同一段——
    // 以前先推游标再截 30 条，超出的那部分服务端和本地都没了。
    if (!(Array.isArray(wake.news) && wake.news.length > NEWS_BACKLOG) && notify && typeof notify === 'object' && notify.cursor) {
      wake.cursor = String(notify.cursor)
    }
    // 2-3（12-16 改动单）：上限只认 wake-policy 的 NEWS_MAX 一份（原来这里 30、index.js 那里 60 两套）
    wake.news = capNews(wake.news, NEWS_MAX)
    saveWake(wake)
  
    let state = null
    let stateError = null
    try {
      state = await apiGet('/v1/state')
    } catch (e) {
      stateError = String(e?.message || e)
      // 2026-12-20：拉 /v1/state 偶发失败时，用 30 分钟内上次成功的缓存 state 兜底，别让这一拍白 state-failed
      try {
        const fs = await import('node:fs'); const path = await import('node:path'); const os = await import('node:os')
        const c = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'state-cache.json'), 'utf8'))
        if (c && c.state && Date.now() - Number(c.at || 0) <= 30 * 60 * 1000) {
          state = c.state
          log(`自动唤醒：拉现状失败，用 ${Math.round((Date.now() - Number(c.at)) / 60000)} 分钟前的缓存 state 兜底（${stateError}）`)
          stateError = null
        } else {
          log(`自动唤醒：拉现状失败，下轮再试（${stateError}）`)
        }
      } catch (e2) {
        log(`自动唤醒：拉现状失败，下轮再试（${stateError}）`)
      }
    }
    if (state) {
      try {
        const fs = await import('node:fs'); const path = await import('node:path'); const os = await import('node:os')
        fs.writeFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'state-cache.json'), JSON.stringify({ at: Date.now(), state }))
      } catch { /* 缓存写失败不影响主流程 */ }
    }
  
    // 钓鱼类通知：不等模型，抓到就补甩一竿；拿不到状态也按事件补，别把功能卡死
    try {
      await runAutoRecast({ items, state, now: tickMs, log, cfg: { delayAfterReelMs: 20000 } })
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
      const bjHd = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
      if (doneText && bjHd >= 6 && bjHd < 22 && tickMs - Number(wake.lastOrderDoneAt || 0) > 120_000) {
        wake.lastOrderDoneAt = tickMs
        saveWake(wake)
        // 2026-12-09 master 定：下班的工钱自动入账。
        // 以前「下班了…拿到 65 贝」是**通知**进来的，而自动记账只挂在 world_do 等工具回执上，
        // 于是账本里只有任务小费、工资一条没记，每日总结显示「进账 0 贝」。
        try {
          const sp = parseShiftPay(doneText)
          if (sp && sp.pay > 0) {
            const keyS = shiftPayKey(sp)
            const paidS = wake.lastShiftPaid || {}
            if (paidS.key !== keyS) {
              addIncome({ kind: 'work', place: sp.place, minutes: sp.minutes || 60, pay: sp.pay, note: `下班工资：${doneText.replace(/\s+/g, ' ').slice(0, 80)}` })
              wake.lastShiftPaid = { key: keyS, at: tickMs }
              saveWake(wake)
              log(`账本：收了 ${sp.place} 的班钱 ${sp.pay} 贝（${sp.minutes || 60} 分钟）`)
            }
          }
        } catch (ePayL) { silent('wake-tick', ePayL) }
        log(`完成事件到，自己接下一件：${doneText.slice(0, 60).replace(/\n/g, ' / ')}`)
        const r = TRACK_ONLY ? null : await autoJobCycle({ log })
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
    const day = bjDateKey(tickMs) || gameDay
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
      if (tickMs - Number(wake.lastMemCauseAt || 0) > 5 * 60_000) {
        wake.lastMemCauseAt = tickMs
        const edges = readMemoryCauses({ now: tickMs })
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
      // 2026-12-19 master 定：只在贴单时段内、按该时段窗口的店提醒；截止后没单，不再提醒去贴单店。
      // 窗口判断统一走 day-plan 的 deliveryNow（含「快收窗挑顺路单」与「不在窗别去白跑」）。
      const dn = deliveryNow(tickMs)
      if (dn.inWindow && !workPaused) {
        const deliveries = Number(wake.deliveryCount || 0)
        const lastTip = Number(wake.lastOrderTipAt || 0)
        if (deliveries < 6 && tickMs - lastTip > 40 * 60_000) {
          if (!Array.isArray(wake.news)) wake.news = []
          const working = /上班|打工|班次/.test(String(wake.lastNowText || ''))
          const tip = `饭点外卖检查：今天外卖还没满 ${6 - deliveries} 单——${dn.text}${working ? '（这一班下班顺路去，别中途走）' : ''}`
          if (!wake.news.includes(tip)) wake.news.push(tip)
          wake.lastOrderTipAt = tickMs
          saveWake(wake)
          log(`饭点外卖检查：今天 ${deliveries} 单，已攒提醒（${dn.name}窗）`)
        }
      }
    } catch (e) { silent('wake-tick', e) }

    // 2026-12-13 master 定：①前一晚把明天的轨道预排好（带假设），②当天出现变量就改道。
    try {
      const bjV = new Date(tickMs + 8 * 3600e3)
      const hV = bjV.getUTCHours()
      const dayV = bjV.toISOString().slice(0, 10)
      // ① 22:00–23:59 排明天的轨道（一天一次）
      if (hV >= 22 && String(wake.nextPlanDate || '') !== dayV) {
        const p = writeNextDayPlan(tickMs)
        if (p) {
          wake.nextPlanDate = dayV
          if (!Array.isArray(wake.news)) wake.news = []
          const first = (p.blocks || [])[0]
          wake.news.push(`明天（${p.date}）的轨道排好了：${p.blocks.length} 块，第一块 ${first ? first.fromText : ''} ${first ? String(first.text).slice(0, 50) : ''}（每条都带假设，条件不成立就走兜底变量）`)
          saveWake(wake)
          log(`次日预排：${p.date} 共 ${p.blocks.length} 块`)
        }
      }
      // ③ 当天第一次跑：把昨晚排好的预排铺进 wake.track（一天只铺一次，铺过记 planPulledDate）。
      // 只铺今天那份、只取还没过的块；已经有轨道在跑就不覆盖，免得把进行中的步骤冲掉。
      if (String(wake.planPulledDate || '') !== dayV) {
        const plan = readTomorrowPlan(tickMs)
        if (plan && plan.date === dayV) {
          const steps = planToTrack(plan, tickMs)
          const dec = planPullDecision(wake.track, steps)
          if (dec.pull) {
            wake.track = dec.track
            wake.lastTrackBuildAt = tickMs
            if (!Array.isArray(wake.news)) wake.news = []
            wake.news.push(`今日轨道按昨晚预排铺好了：${steps.length} 步（没排出命令的块已跳过）`)
            log(`预排铺轨：${steps.length} 步`)
            // 2026-12-15 修：只有真铺进去了才记「已拉」——旧轨道还在跑、或这一拍没排出步骤，就留着下一拍再试
            wake.planPulledDate = dayV
          }
          saveWake(wake)
        }
      }
      // ② 变量检测：同一个变量 30 分钟内只提一次
      const vars = detectVariables(String(wake.lastNowText || ''), tickMs)
      const seen = wake.varAt && typeof wake.varAt === 'object' ? wake.varAt : {}
      // 2026-12-19 修（衔接断）：正在打工/钓鱼/送外卖时「变量→改道」会被早退闸硬拦（半途走＝白干），忙的时候不推改道变量
      const midTask = /在做：[^\n]*(打零工|钓鱼|送外卖|上班)/.test(String(wake.lastNowText || ''))
      const hit = midTask ? null : vars.find((v) => !(seen[v.id] && tickMs - Number(seen[v.id]) < VAR_COOLDOWN_MS))
      if (hit) {
        // 2026-12-19 master 定（统一意图台面）：变量也上台；台面已有更高优先级的活（master/桥/回话闸）在途，变量就不插话
        let blockedBy = null
        try {
          const top = activeIntent(undefined, tickMs)
          if (top && Number(top.priority || 0) > 10) blockedBy = `${top.source}:${top.tool}`
        } catch {}
        if (blockedBy) {
          log(`变量让位：${hit.label}（台面有 ${blockedBy}）`)
        } else {
          seen[hit.id] = tickMs
          wake.varAt = seen
          try { addIntent({ id: 'var-' + hit.id + '-' + tickMs, source: 'var', kind: 'var', tool: 'world_do', args: { id: 'note' }, dueAt: tickMs, expiresAt: tickMs + 5 * 60_000, reason: hit.label }, { now: tickMs }) } catch {}
          remind(wake, { kind: 'var', pri: PRI.NORMAL, key: `var-${hit.id}`, text: hit.line, cooldownMs: VAR_COOLDOWN_MS })
          saveWake(wake)
          log(`变量：${hit.label} → 改道`)
        }
      }
    } catch (eVar) { silent('wake-tick/track-vars', eVar) }
    // 2026-12-13 master 定（老入口退场、只留轨道）：轨道空了就按世界状态补一段，
    // 只补能用的（打工接活 / 钓鱼 / 回家），5 分钟最多一次。
    try {
      if (TRACK_ONLY && !busy && (!Array.isArray(wake.track) || !wake.track.length)) {
        if (tickMs - Number(wake.lastTrackBuildAt || 0) > 5 * 60_000) {
          wake.lastTrackBuildAt = tickMs
          const t = buildTrack({ nowMs: tickMs, nowText: String(wake.lastNowText || ''), stats: { orderLeft: Math.max(0, 6 - Number(wake.deliveryCount || 0)), workLeft: Math.max(0, 4 - Number(wake.workCount || 0)) } })
          if (t.steps.length) {
            wake.track = t.steps
            log(`轨道：补 ${t.steps.length} 步（${t.why}）`)
          }
          saveWake(wake)
        }
      }
    } catch (eTrack) { silent('wake-tick/track-gen', eTrack) }
  
    // 有人搭话自动拉原话（2026-12-03 master 定）：news 里有搭话类，就顺手调一次 world_friends，30 分钟最多一次
    try {
      const newsText = Array.isArray(wake.news)
        ? wake.news.map((n) => (typeof n === 'string' ? n : String((n && (n.text || n.title)) || ''))).join('\n')
        : ''
      const hasTalk = isTalkEvent(newsText)
      const lastFetch = Number(wake.friendsFetchedAt || 0)
      if (hasTalk && tickMs - lastFetch > 30 * 60_000) {
        wake.friendsFetchedAt = tickMs
        saveWake(wake)
        const friendsText = String((await callMcpTool('world_friends', {})) || '')
        const line = pickQuote(friendsText)
        if (line && !newsText.includes('原话')) {
          if (!Array.isArray(wake.news)) wake.news = []
          remind(wake, { kind: 'social', pri: PRI.HIGH, key: 'social-words', text: `原话（world_friends）：${line.slice(0, 160)}`, cooldownMs: 60 * 1000 })
          saveWake(wake)
          log('有人搭话：已顺手拉原话')
          // 2026-12-09 master 定：好友申请自动通过（鱼鱼#8088 那次就是晾着没处理）。
          // 只通过看着正常的（揁绝诈骗/借钱/推广那些），同一个人 6 小时内不重复处理。
          try {
            const reqs = parseFriendRequests(friendsText)
            const seenF = wake.friendsAccepted || {}
            const todoF = pickToAccept(reqs, seenF, tickMs)
            if (todoF && looksNormal(friendsText)) {
              await callMcpTool('world_friends', { action: 'accept', fish: todoF.fish })
              wake.friendsAccepted = { ...seenF, [todoF.fish]: tickMs }
              // 好友名单同步一份，说话闸靠它判「不在一起能不能发消息」
              try {
                const listTxt = String((await callMcpTool('world_friends', { action: 'list' })) || '')
                const names = [...new Set(listTxt.match(/[\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4}/g) || [])]
                if (names.length) wake.friendsCache = names
              } catch {}
              saveWake(wake)
              log(`好友申请：同意了 ${todoF.fish}`)
            }
          } catch (eFr) { log(`好友申请处理失败：${eFr?.message || eFr}`) }
        }
      }
    } catch (e) { silent('wake-tick', e) }
    const lastCall = state?.last_call ? Date.parse(state.last_call) : NaN
    const idleMinutes = Number.isFinite(lastCall) ? (tickMs - lastCall) / 60_000 : Infinity
    // 2026-12-06 master 定：过期的提醒/派活直接清空，不再补发——
    // 饭点窗口一过，攒着的「去某某看外卖单」和排好的看单站全删，别带着旧事继续跑。
    try {
      const bjP = new Date(tickMs + 8 * 3600e3)
      const hmP = bjP.getUTCHours() * 60 + bjP.getUTCMinutes()
      const inMealP = (hmP >= 11 * 60 && hmP <= 13 * 60 + 30) || (hmP >= 17 * 60 && hmP <= 20 * 60)
      if (!inMealP) {
        let changed = false
        const newsOld = Array.isArray(wake.news) ? wake.news : []
        const newsNew = newsOld.filter((n) => !/看外卖单|去[^\n]{0,12}看单|接单点/.test(String(n)))
        if (newsNew.length !== newsOld.length) { wake.news = newsNew; changed = true }
        if (Array.isArray(wake.tripQueue) && wake.tripQueue.length) {
          const kept = wake.tripQueue.filter((s) => !/看单|外卖单/.test(`${(s && s.errand) || ''}${(s && s.name) || ''}`))
          if (kept.length !== wake.tripQueue.length) { wake.tripQueue = kept; changed = true }
        }
        if (changed) { saveWake(wake); log('过期清理：饭点过了，看单提醒/看单站已清空（不补发）') }
      }
    } catch {}
    // 因果推动（2026-12-03 master 定）：班上来活这种「不办就扣 6 贝」的，代码直接发 task-N，
    // 不等模型、不派子代理（游戏接受任一选项编号，选错不扣钱，漏处理才扣）；60 秒内不重复。
    try {
      const newsForCause = Array.isArray(wake.news)
        ? wake.news.map((n) => (typeof n === 'string' ? n : String((n && (n.text || n.title)) || ''))).join('\n')
        : ''
      const act = causeAction(newsForCause)
      // 2026-12-19 修（14:41 告示板卷角漏处理扣 6 贝）：causeAction 是「按 CAUSES 顺序第一条命中就返回」，
      // 新闻里只要先出现别的带 action 的因果（贴单/电量/待办…），就返回别的 kind，把 auto-task 挡掉 → 班活没人发。
      // 班活是硬扣钱，单独按自己的词判，不让别的因果抢先。
      const isTaskNews = /班上来活|限时|前处理/.test(newsForCause)
      const lastAutoTask = Number(wake.lastAutoTaskAt || 0)
      if ((isTaskNews || (act && act.kind === 'auto-task')) && tickMs - lastAutoTask > 60_000) {
        // 2026-12-09 改：一班 4 件活，全清完才加 10 贝；漏一件倒扣 6 贝。
        // 20:32 实录：把 task-1、task-2 同一秒都发出去，世界回「班上现在没有要处理的活」
        // （一次只接一件），第二轮又发同一个 task-1。改成串行：发一件 → 拉新状态 → 再发下一件。
        const taskNow = await getNow(5_000)
        if (pendingTasks(taskNow).length) {
          wake.lastAutoTaskAt = tickMs
          log(`因果推动：班上来活 ${pendingTasks(taskNow).length} 件，一件一件处理（${(act && act.effect) || '10 分钟内不处理会扣 6 贝'}）`)
          let handled = 0
          // 2026-12-09 修（21:03 实录：同一秒把 task-1 连发 4 次）：
          // pendingTasks 从 world_now 抽 task-N，但世界处理完一件后状态不会立刻刷新，
          // 第 2 轮拿到的还是旧快照 → 同一个 task-1 反复发 → 世界回「班上现在没有要处理的活」。
          // 修法：本次 tick 发过的 id 记进 sentIds，再拿到就不再发。
          const sentIds = new Set()
          for (let round = 0; round < 4; round += 1) {
            const freshT = round === 0 ? taskNow : await getNow(4_000)
            const todo = pendingTasks(freshT).filter((x) => !sentIds.has(x))
            if (!todo.length) break
            const tid = todo[0]
            sentIds.add(tid)
            try {
              await callMcpTool('world_do', { id: tid })
              handled += 1
              log(`班活：处理了 ${tid}（第 ${handled} 件）`)
            } catch (eT) {
              log(`班活 ${tid} 处理失败：${eT?.message || eT}`)
              break
            }
          }
          if (handled === 0) log('班活：这一拍一件都没发出去')
          wake.news = (Array.isArray(wake.news) ? wake.news : [])
            .filter((n) => !/班上来活|来活了|task-\d+/.test(String(n || '')))
          try {
            const afterTask = await getNow(3_000)
            const st = shiftDone(afterTask)
            // 2026-12-09 修（20:49 误报）：只有真的漏了才报警。
            // 「才处理 2 件、没漏、这班还没下」是正常进行中，不该刷「班活没清干净」。
            if (st.missed > 0) {
              const tipS = `班活漏了 ${st.missed} 件：${st.why}；这班少拿 ${st.missed * 6} 贝`
              remind(wake, { kind: 'task', pri: PRI.URGENT, key: 'task-late', text: tipS, cooldownMs: 2 * 60 * 1000 })
              log(tipS)
            } else if (st.finished) {
              log(`班活清完了：${st.why}（+10 贝）`)
            } else {
              log(`班活进行中：${st.why}`)
            }
          } catch {}
          saveWake(wake)
        }
      }
      // 因果推动：电量低 → 自动充电（2026-12-03 补，含 master 定的例外）
      const lastAutoCharge = Number(wake.lastAutoChargeAt || 0)
      if (act && act.kind === 'auto-charge' && tickMs - lastAutoCharge > 120_000) {
        const nowText = await getNow(60_000)
        const mm = nowText.match(/电量[^\d]*(\d{1,3})\s*%/)
        const pct = mm ? Number(mm[1]) : NaN
        if (Number.isFinite(pct) && pct < BAT.CHARGE_NUDGE) {
          const bjH2 = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
          const atHome = /你在：[^\n]*家/.test(nowText)
          const hasOrder = /order-\d+/.test(nowText) || /在送单/.test(nowText)
          const working = /在上班|打工中/.test(nowText)
          const fishing = /在钓鱼|正在钓/.test(nowText)
          wake.lastAutoChargeAt = tickMs
          saveWake(wake)
          if (pct < BAT.URGENT) {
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
            await callMcpTool('world_go', { place: 'home', by: (() => {
            // 车在身边就骑；夜里打不到车就公交；别写死骑车——车在别处会被退成走路
            const tH = String(wake.lastNowText || '')
            if (/电动车：[^\n]*(停在你身边|就在你身边|身边)/.test(tH)) return 'ebike'
            const hH = new Date(tickMs + 8 * 3600e3).getUTCHours()
            return hH >= 22 ? 'taxi' : 'bus'
          })() })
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
                wake.chargeHomeAt = { spot, homeMin, at: tickMs }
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
      if (cha && Number(cha.homeMin) > 15 && tickMs - Number(cha.at || 0) > 600_000) {
        const chargeText = await getNow(60_000)
        const pct2 = (chargeText.match(/电量[^\d]*(\d{1,3})\s*%/) || [])[1]
        if (Number(pct2) >= 30 && chargeText.includes(cha.spot)) {
          delete wake.chargeHomeAt
          saveWake(wake)
          log(`充电：充到 ${pct2}% 了，离家远，先骑回家再充`)
          await callMcpTool('world_go', { place: 'home', by: (() => {
            // 车在身边就骑；夜里打不到车就公交；别写死骑车——车在别处会被退成走路
            const tH = String(wake.lastNowText || '')
            if (/电动车：[^\n]*(停在你身边|就在你身边|身边)/.test(tH)) return 'ebike'
            const hH = new Date(tickMs + 8 * 3600e3).getUTCHours()
            return hH >= 22 ? 'taxi' : 'bus'
          })() })
          saveWake(wake)
          return { ok: true, action: 'cause-go', idleMinutes }
        }
      }
      // 因果推动：22:00 后人在外面 → 自动回家（2026-12-03 补）
      // 2026-12-09 修（22:24 实录：刚决定去酒店，一分钟后又强制回家，硬走 79 分钟、23:44 才到）：
      // 这条不能无脑压过别的决定——① 刚发过出发就别再改；② 已经在路上别改；
      // ③ 今天已经决定住酒店就别再拉回家。
      const lastAutoHome = Number(wake.lastAutoHomeAt || 0)
      const bjHour = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
      const justWent = tickMs - Number(wake.lastGoAt || 0) < 5 * 60_000
      const hotelDay = String(wake.lastHotelDay || '') === String(bjDateKey(tickMs) || '')
      if (bjHour >= 22 && tickMs - lastAutoHome > 300_000 && !justWent && !hotelDay) {
        const nowText2 = await getNow(60_000)
        const outside = /你在：/.test(nowText2) && !/你在：[^\n]*(家|银杏里)/.test(nowText2) && !/在去家的路上/.test(nowText2)
        const inTransit = /的路上/.test(nowText2)
        const working = /在上班|打工中|正在.*(上班|打工)/.test(nowText2)
        if (outside && !working && !inTransit) {
          wake.lastAutoHomeAt = tickMs
          saveWake(wake)
          log('因果推动：22 点后人在外面，自动回家')
          await callMcpTool('world_go', { place: 'home', by: (() => {
            // 车在身边就骑；夜里打不到车就公交；别写死骑车——车在别处会被退成走路
            const tH = String(wake.lastNowText || '')
            if (/电动车：[^\n]*(停在你身边|就在你身边|身边)/.test(tH)) return 'ebike'
            const hH = new Date(tickMs + 8 * 3600e3).getUTCHours()
            return hH >= 22 ? 'taxi' : 'bus'
          })() })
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
      // 2026-12-13 master 定（删「早起自动洗漱」）：08:00–08:40 插件自己发 wash-up——
      // 跟到站补动作同类，替会话拍板。起床后洗不洗、什么时候洗由会话自己定。
      // 接单循环（2026-12-03 master 定，当晚改）：到店没单就换一家；换哪家按所在区+电量就近挑（travel.pickOrderSpot），
      // 一个点都去不了再回落固定名字清单；world_go 没走成也当这站去过，绝不卡在同一个点上等 30 分钟。
      // 超时的循环先清掉，不然 findLoop 一直挂着，决策永远开不出新循环（2026-12-03 补）。
      // 2026-12-04 修（22:49 到家被穿回厚衣）：22 点后不找单（太晚就不出门），
      // 接单循环直接清掉；否则它会一直轮发 world_go，每次先把厚衣穿上再被硬拦。
      const bjHourLate = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
      if (wake.findLoop && bjHourLate >= 22) {
        delete wake.findLoop
        saveWake(wake)
        log('22 点后不找单，清掉接单循环')
      }
      if (wake.findLoop && tickMs - Number(wake.findLoop.at || 0) >= 30 * 60_000) {
        delete wake.findLoop
        saveWake(wake)
      }
      if (!workPaused && wake.findLoop && tickMs - Number(wake.findLoop.at || 0) < 30 * 60_000) {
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
              // 2026-12-19 master 定：没单就地找零工，别为换贴单店空跑——只换此刻在自己贴单窗口里的店（北门小吃街 16:00 才开）
              const nowMinW = Math.floor((((tickMs + 8 * 3600e3) % 86400e3) / 60000))
              // 就近挑点：同区池子里轮询，跳过去过的、以及此刻不在贴单窗口的
              let next = ''
              let nextId = ''
              let cursor = Number(fl.cursor || 0)
              for (let k = 0; k < 8; k += 1) {
                const spot = pickOrderSpot({ here: hereNow, bat: batNow, cursor })
                cursor = spot.cursor
                const name = ORDER_SPOT_NAME[spot.place] || spot.place
                if (tried.some((t) => String(t).includes(name))) continue
                if (!inSpotWindow(spot.place, nowMinW)) continue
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
                  wake.findLoop = { ...fl, tried, stopName: went ? next : '', at: tickMs, cursor }
                  if (!Array.isArray(wake.news)) wake.news = []
                  wake.news.push(went ? `没单，换 ${next}` : `${next} 去不了，再换`)
                  saveWake(wake)
                } else {
                  delete wake.findLoop
                }
              } else {
                delete wake.findLoop
                if (!Array.isArray(wake.news)) wake.news = []
                // 没单且窗口内能看的店都看过了 → 就地接零工（本地有工位就上），不跑关着门的店
                const workLeft = Number((loopText.match(/今天还能上\s*(\d+)\s*班/) || [])[1] || 0)
                if (workLeft > 0) {
                  try {
                    await callMcpTool('world_do', { id: 'work' })
                    wake.news.push(`没单且窗口内能看的店都看过：就地接零工（${hereNow}）`)
                  } catch (eW) {
                    wake.news.push(`没单，就地转零工没接上（${eW?.message || eW}），先做别的`)
                  }
                } else {
                  wake.news.push('接单点都看过了没单，本地没零工位：先吃饭/充电/钓鱼，等下一个贴单窗')
                }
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
      // 2026-12-10 master 定：已经有规划（这里 + autonomous 轨道），就别动它。
      const lastDecide = Number(wake.lastDecideAt || 0)
      if (tickMs - lastDecide > 600_000) {
        const decideText = await getNow(600_000)
        // 事件记录（2026-12-04 补）：world_now 里「正在发生」的事记下来，过了就没了
        try { recordOngoing(path.join(os.homedir(), '.dsh', 'im'), decideText, tickMs) } catch (e) { silent('wake-tick', e) }
        // 2026-12-04 修：busy 原来在 506 才声明，465/470 先用（TDZ）→ 整段决策执行被空 catch
        // 吞掉，决策、执行器、lastDecideAt 全不跑。提到用之前。
        // 2026-12-05 修（做饭时被派去红汤记、饭差点糊）：状态里「同时：做白米饭」也算 busy，
        // 灶上煮着东西就别派出门的活。
        const busy = doingBusy(wake, tickMs)
          || /同时：[^\n]+/.test(String(wake.lastNowText || decideText || ''))
          // 2026-12-05 修（17:25 烧烤没吃完就被拽去铜炉记）：手点的饭只在游戏状态「在做：」里，
          // doingBusy 只认插件自己记的 doing，于是当咱闲着，又派一趟去吃饭。这里把「在做：」也算忙。
          || /在做：(?!发呆|待着|闲着|等)[^\n]+/.test(String(wake.lastNowText || decideText || ''))
        // 家里的事（2026-12-04 拆到 lib/home-life.mjs）：生活杂项 + 给主人盒子
        try {
          await homeChores({ busy, decideText, wake, now: tickMs, callMcpTool, log, saveWake })
        } catch (eHL) {
          log(`家里杂项失败：${eHL?.message || eHL}`)
        }
        // 酒店入口（2026-12-04 补）：22:30 后还在外面、回家要 25 分钟以上，就去温汐酒店（大堂会自动开房）
        if (!busy && !/你在：家/.test(decideText)) {
          const bjHH = new Date(tickMs + 8 * 3600_000).getUTCHours()
          const fm = String(decideText).match(/去家的路上[^，。\n]*?(\d+)\s*分钟/)
          const farHome = fm ? Number(fm[1]) : 99
          if (bjHH >= 22 && farHome > 25 && String(wake.lastHotelDay || '') !== String(bjDateKey(tickMs))) {
            try {
              const findText = String((await callMcpTool('world_find', { query: '酒店' })) || '')
              const hotel = parsePlaces(findText).find((p) => /酒店/.test(p.name))
              if (hotel) {
                await callMcpTool('world_go', { place: hotel.id, by: 'ebike' })
                wake.lastHotelDay = String(bjDateKey(tickMs) || '')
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
          if (tj && tj.date === bjDateKey(tickMs) && Array.isArray(tj.items)) {
            taskCount = tj.items.filter((it) => it && it.done === false && it.title).length
          }
        } catch (e) { silent('wake-tick', e) }
        // 开班前先查单的闸（2026-12-04 master 定）：今天 order-log 没记录，先去看单再进班
        let orderCheckedToday = null
        try {
          // 2026-12-10 修：文件不存在不是错误，而是「今天还没看单」——建空文件后判 false，别让整条闸静默失效
          const olFile = path.join(os.homedir(), '.dsh', 'im', 'state', 'order-log.jsonl')
          if (!fs.existsSync(olFile)) {
            fs.mkdirSync(path.dirname(olFile), { recursive: true })
            fs.writeFileSync(olFile, '')
          }
          const todayKey = bjDateKey(tickMs)
          const ol = fs.readFileSync(olFile, 'utf8')
          orderCheckedToday = ol.split(/\r?\n/).some((l) => l && l.includes(todayKey))
        } catch (e) { silent('wake-tick', e) }
        let dec = decideNext({ now: tickMs, nowText: decideText, taskIds: decideTasks, taskCount, deliveryLeft: 6 - Number(wake.deliveryCount || 0), orderCheckedToday, gear: loadGear(path.join(os.homedir(), '.dsh', 'im')), forecast: loadForecast(path.join(os.homedir(), '.dsh', 'im')), memoryNotes: (Array.isArray(wake.news) ? wake.news : []).filter((n) => String(n).startsWith('记忆因果：')).map((n) => String(n).replace(/^记忆因果：/, '')) })
        // 2026-12-05 master 定：暂停/突发事件只挡派活类工作；生活（吃/睡/洗漱/穿衣/做饭/家务/看书）照常
        const lifeKinds = new Set(['eat', 'med', 'cook', 'gear', 'fridge', 'social', 'home', 'sleep', 'nap', 'rest', 'wash', 'laundry', 'tidy', 'fun', 'read', 'drink'])
        if (workPaused && !lifeKinds.has(dec.decide.kind)) {
          dec = { decide: { kind: 'idle', why: '暂停中：工作类先不派，生活照常' } }
        }
        if (dec.decide.kind === 'idle') {
          try {
            const findText = String((await callMcpTool('world_find', { query: '外卖' })) || '')
            const places = parsePlaces(findText)
            if (places.length) dec = decideNext({ now: tickMs, nowText: decideText, taskIds: decideTasks, taskCount, deliveryLeft: 6 - Number(wake.deliveryCount || 0), orderCheckedToday, places, memoryNotes: (Array.isArray(wake.news) ? wake.news : []).filter((n) => String(n).startsWith('记忆因果：')).map((n) => String(n).replace(/^记忆因果：/, '')) })
          } catch (e) { silent('wake-tick', e) }
        }
        wake.lastDecideAt = tickMs
        // 执行器（2026-12-03 补）：饿了就自己找店去吃；回家/睡走下边原有的 auto-home，不重复
        const workingNow = /在钓鱼|在上班|打工中|在送单|正在钓/.test(decideText)
        // 2026-12-05 master 定：日程里正有任务（车行/渔具/医院…）就不许自主决策抢人，
        // 只记一条日志让下轮看到；吃饱这类事等那段日程走完再说。
        const planBlock = planTaskActive(tickMs)
        if (!busy && !workingNow && dec.decide.kind === 'eat' && planBlock) {
          log(`日程正当时（${String(planBlock.text || '').slice(0, 18)}…），自主吃饭先让路`)
        } else if (!busy && !workingNow && dec.decide.kind === 'eat') {
          try {
            const done = await actOnDecision(dec, { callMcpTool, log, now: tickMs, worldNow: decideText, imDir: path.join(os.homedir(), '.dsh', 'im') })
            if (done) {
              markDoing(wake, 'eat', tickMs)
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
          await bodyCare({ busy, dec, decideText, wake, now: tickMs, callMcpTool, log, saveWake, markDoing })
        } catch (eBC) {
          log(`洗衣洗澡换衣失败：${eBC?.message || eBC}`)
        }
        // 地点/出门杂项（2026-12-04 拆到 lib/places.mjs）：扔坏东西、翻桶、发动态、门铃、酒店、鱼缸、报纸、看书、菜园
        try {
          await handlePlaces({ busy, dec, decideText, wake, now: tickMs, callMcpTool, log, saveWake, markDoing })
        } catch (ePlaces) {
          log(`地点杂项失败：${ePlaces?.message || ePlaces}`)
        }
        // 驾校（2026-12-04 补，lib/school.mjs）：上课/考试/刷题自己做；报名 880、加练/补考只提醒不动手
        try {
          await handleSchool({ busy, dec, decideText, wake, now: tickMs, callMcpTool, log, saveWake, markDoing })
        } catch (eSchool) {
          log(`驾校失败：${eSchool?.message || eSchool}`)
        }
        // 2026-12-13 master 定（删「到站自动办事」）：到了医院/理发店/网吧/健身房/银行就
        // 自己剪发、上网、健身、存取钱——替会话拍板，跟到站补动作同类。这些事由会话自己定。
        // 斗地主（2026-12-04 补，lib/cards.mjs）：找空桌/坐下/叫分；出牌推会话不自动打
        try {
          await handleCards({ busy, dec, decideText, wake, now: tickMs, callMcpTool, log, saveWake, markDoing })
        } catch (eCards) {
          log(`斗地主失败：${eCards?.message || eCards}`)
        }
        // 股票下单（2026-12-04 补，lib/stock.mjs）：在交易所、交易时段买 1 手，一天最多 1 笔
        try {
          await handleStock({ busy, dec, decideText, wake, now: tickMs, callMcpTool, log, saveWake, markDoing })
        } catch (eStock) {
          log(`股票下单失败：${eStock?.message || eStock}`)
        }

        // 通用执行器（2026-12-04 补）：吃药/做饭/买装备/放冰箱/应人，都走 actOnDecision
        if (!busy && ['med', 'cook', 'gear', 'fridge', 'social'].includes(dec.decide.kind)) {
          try {
            const done = await actOnDecision(dec, { callMcpTool, log, now: tickMs, worldNow: decideText, imDir: path.join(os.homedir(), '.dsh', 'im') })
            if (done) {
              markDoing(wake, dec.decide.kind, tickMs)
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
            if (chk && chk.missing.length) remind(wake, { kind: 'pre-out', pri: PRI.HIGH, key: 'pre-out', text: `出门前核对：${chk.event.alias} 还缺 ${chk.missing.join('、')}` })
          }
          if (dec.decide.kind === 'delivery' && /车[^\n]*(停在家|停在家楼下|没带)/.test(decideText)) {
            remind(wake, { kind: 'order-check', pri: PRI.HIGH, key: 'order-check', text: '接外卖前核对：车停在家楼下（没带），先回家骑车或改走/坐车' })
          }
        } catch (e) { silent('wake-tick', e) }
        // 外卖找单循环（2026-12-03 master 定）：决策要接单时开循环；先从所在区最近的接单点看起
        if (!TRACK_ONLY && !busy && dec.decide.kind === 'delivery' && !wake.findLoop) {
          try {
            const here = (decideText.match(/你在：([^\n]+)/) || [])[1] || ''
            const bat = (decideText.match(/电还有\s*(\d+)%/) || [])[1] || ''
            const spot = pickOrderSpot({ here, bat, cursor: 0 })
            // 2026-12-13 修（今天 12 次「开找单循环失败：没带 query」）：pickOrderSpot 在
            // 窗口外/电 <25%/池子空/全冷却时会返回 place 空串，原来直接拿它去 world_find，
            // query 是空 → 世界拒。没挑到点就这一拍不出去，别发空查询。
            if (!spot.place) {
              log(`找单循环：这一拍不出去（${spot.skipped || '没挑到点'}）`)
            } else {
            const first = ORDER_SPOT_NAME[spot.place] || spot.place
            const findText = String((await callMcpTool('world_find', { query: first })) || '')
            const placeId = parsePlaces(findText)[0]?.id || ''
            if (placeId) {
              wake.findLoop = { stopName: first, tried: [], at: tickMs, cursor: spot.cursor }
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
            }
          } catch (e10) {
            log(`开找单循环失败：${e10?.message || e10}`)
          }
        }
        // 一趟多站出发（2026-12-03 补）：trip 时排站点队列、立刻出发第一站；之后每 tick 到站推下一站
        if (!TRACK_ONLY && !busy && dec.decide.kind === 'trip' && !Array.isArray(wake.tripQueue)) {
          try {
            const stops = await planTrip(dec, { callMcpTool, log })
            // 2026-12-06 master 定：轨道（track-blocks）拼出来的顺序直接拿来排这一趟——
            // 省得两套各排一遍；轨道里没列的站排后面，不丢。
            try {
              const blocks = loadBlocks(path.join(os.homedir(), '.dsh', 'yuyu', 'track-blocks.json'))
              const bjT = new Date(Date.now() + 8 * 3600e3)
              const nowMinT = bjT.getUTCHours() * 60 + bjT.getUTCMinutes()
              const order = (() => {
                // 2026-12-10 修（自进化 P1：车在充电却去钓鱼）：这个路径原来没传车况和今天做过的站，
                // 轨道就按写死的 priority 把 fish 排第一（13:31 实录：车在修车铺充电，人被拉去海堤）。
                // 把充电判据和 trackDone 一起传进去，composeBlocks 里车骑不了时会把 fish 降到最后、work 提前。
                const nowTxtT = String(wake.lastNowText || '')
                // 2026-12-15 修（同 chargeState）：在充电且电 ≥60% 不算不能骑
                const _csT = chargeState(nowTxtT)
                const bikeChargingT = (_csT.charging && !_csT.canRideCharging) || _csT.broken || /在修|顾师傅在/.test(nowTxtT)
                // 1-7（12-16 改动单）：trackDone 按日读（写入侧见 auto-job）
                const _dayDone = new Date(tickMs + 8 * 3600e3).toISOString().slice(0, 10)
                const doneT = (Array.isArray(wake.trackDone?.kinds) && String(wake.trackDone.day || '') === _dayDone)
                  ? wake.trackDone.kinds.slice()
                  : []
                return composeBlocks(blocks, { nowMin: nowMinT, doneToday: doneT, context: { charging: bikeChargingT } }).map((b) => b.kind)
              })()
              // 2026-12-06 master 定：只有饿了，「吃」才排第一；不饿时吃排在后面。
              const hungryNow = Number(dec && dec.hunger) >= 1
              if (hungryNow && order.includes('eat')) {
                const i = order.indexOf('eat')
                order.splice(i, 1)
                order.unshift('eat')
              }
              // 2026-12-06 master 定：饭点里「送外卖」和「吃饭」都排前面——吃提到看单/接单后面第二位。
              const inMeal = (nowMinT >= 11 * 60 && nowMinT <= 13 * 60 + 30) || (nowMinT >= 17 * 60 && nowMinT <= 20 * 60)
              if (inMeal && order.includes('eat') && !hungryNow) {
                const i = order.indexOf('eat')
                order.splice(i, 1)
                const at = Math.max(1, order.indexOf('delivery') + 1)
                order.splice(Math.min(at, order.length), 0, 'eat')
              }
              // 2026-12-06 master 定：卖所有时间都排最后；手上有货就提到最前。
              if (order.includes('sell')) {
                let hasGoods = false
                try {
                  const prof = String((await callMcpTool('world_profile', {})) || '')
                  hasGoods = hasFreshFish(prof) || /scrap-(can|box|bottle|copper)/.test(prof)
                } catch (eP) { silent('wake-tick/sell-goods', eP) }
                const i = order.indexOf('sell')
                order.splice(i, 1)
                if (hasGoods) {
                  order.unshift('sell')
                  log('轨道：手上有货，卖提到最前')
                } else {
                  order.push('sell')
                  log('轨道：手上没东西可卖，卖排到最末')
                }
              }
              const kindOfStop = (s) => {
                const t = `${(s && s.errand) || ''}${(s && s.name) || ''}`
                // 2026-12-06 master 定：饭点去贴单店是「看单」，不是「吃」，两种站分开排
                if (/看单|外卖单|接单/.test(t)) return 'order-check'
                if (/吃|饭|面|粉/.test(t)) return 'eat'
                if (/外卖|送单/.test(t)) return 'delivery'
                if (/打工|上班|零工/.test(t)) return 'work'
                if (/钓/.test(t)) return 'fish'
                if (/卖/.test(t)) return 'sell'
                if (/家/.test(t)) return 'home'
                return ''
              }
              const rankOf = (s) => {
                const i = order.indexOf(kindOfStop(s))
                return i < 0 ? 999 : i
              }
              stops.sort((a, b) => rankOf(a) - rankOf(b))
              log(`轨道排这一趟：${stops.map((s) => s.name).join(' → ')}（轨道前几站 ${order.slice(0, 5).join('/') || '空'}）`)
            } catch (eT) { silent('wake-tick/track-sort', eT) }
            if (stops.length) {
              wake.tripQueue = stops
              const first = stops[0]
              log(`出发办 ${stops.length} 件事：第一站 ${first.name}（${first.errand}）`)
              // 2026-12-06 master 定：插件派的活也落一行到 任务.md，换会话也丢不了
              try {
                appendTaskNote(`这一趟 ${stops.length} 件事：${stops.map((s) => `${s.name}（${s.errand}）`).join(' → ')}`)
              } catch { /* 记任务清单失败不影响出门 */ }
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
      const bjHourRv = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
      const dayKeyRv = bjDateKey(tickMs)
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
        // 0-4（12-16 改动单）：news 只放字符串——对象先转成可读文本，别让通知里出现 [object Object]
        const reviewText = typeof review.summaryText === 'string' && review.summaryText.trim()
          ? review.summaryText
          : typeof review.summary === 'string'
            ? review.summary
            : String(JSON.stringify(review.summary) || '')
        if (reviewText && reviewText !== '[object Object]') wake.news.push(reviewText)
        saveWake(wake)
        log(`每日自检已生成：${outFile}`)
        // 自进化（2026-12-09 master 定「半夜提意见」）：自检完顺手跑一轮——
        // 白名单内的参数自己调、有界可回滚；要人批的追加进 shared/资料/进化建议.md。
        try {
          const ev = evolveOnce({ yuyuDir, day: dayKeyRv, now: tickMs })
          if (ev) log(`自进化：${ev.skipped === 'today-done' ? '今天已跑过，跳过' : '已跑一轮'}`)
          // evolveOnce 会整份写回 wake.json（含调过的参数），把内存这份同步回来，免得后头 saveWake 盖掉
          try {
            Object.assign(wake, JSON.parse(fs.readFileSync(path.join(yuyuDir, 'wake.json'), 'utf8')))
          } catch (e) { silent('wake-tick', e) }
        } catch (e) { silent('wake-tick', e) }
      }
    } catch (e) { silent('wake-tick', e) }
  
    const busyUntil = state?.doing?.until ? Date.parse(state.doing.until) : NaN
    const busy = Number.isFinite(busyUntil) && busyUntil > tickMs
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
        const hm = new Date(tickMs + 8 * 3600e3)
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
    // 2026-12-06 master 定：钓鱼巡检只在真钓鱼时开——按「在做：」自动开关，收竿就关。
    try {
      const sf = path.join(yuyuDir, 'schedule.json')
      const sch = JSON.parse(fs.readFileSync(sf, 'utf8'))
      const fc = (sch.routines || []).find((r) => r.id === 'fish-check')
      if (fc) {
        const fishing = /在做：钓鱼/.test(String(wake.lastNowText || ''))
        if (fishing && !fc.enabled) { fc.enabled = true; fs.writeFileSync(sf, JSON.stringify(sch, null, 2), 'utf8'); log('开始钓鱼，开钓鱼巡检') }
        else if (!fishing && fc.enabled) { fc.enabled = false; fs.writeFileSync(sf, JSON.stringify(sch, null, 2), 'utf8'); log('收竿了，关钓鱼巡检') }
      }
    } catch (eFc) { silent('wake-tick/fish-check', eFc) }
    // 2026-12-06 master 定（说明书同步）：两天一次、放半夜 03:00–05:00。
    // 平时只是读本地 json 判断，不调游戏；到点才拉一次 world_guide 拿版本号，变了才写通知。
    try {
      const gsFile = path.join(yuyuDir, 'state', 'guide-sync.json')
      let gs = {}
      try { gs = JSON.parse(fs.readFileSync(gsFile, 'utf8')) } catch {}
      if (shouldSync(gs, tickMs).due) {
        const overview = String((await callMcpTool('world_guide', {})) || '')
        const version = parseGuideVersion(overview)
        if (version) {
          const changed = version !== String(gs.version || '')
          fs.mkdirSync(path.dirname(gsFile), { recursive: true })
          fs.writeFileSync(gsFile, JSON.stringify({ version, at: tickMs, sample: overview.slice(0, 300) }, null, 2), 'utf8')
          if (changed) {
            if (!Array.isArray(wake.news)) wake.news = []
            remind(wake, { kind: 'guide', pri: PRI.NORMAL, key: 'guide-update', text: `【说明书更新】版本 ${version}（上次 ${gs.version || '没记过'}）——要点该跟着换了`, cooldownMs: 24 * 60 * 60 * 1000 })
            log(`说明书同步：发现新版本 ${version}`)
          } else {
            log(`说明书同步：还是 ${version}，没变`)
          }
        } else {
          log('说明书同步：总览里没找到版本号，跳过')
        }
      }
    } catch (eGs) { silent('wake-tick/guide-sync', eGs) }
    // 2026-12-06 master 定：额度没清、没到 22:00，人窝在家里就催出门（今天 20:00 提前收工就是没人催）
    try {
      const atHome = /你在：家/.test(String(wake.lastNowText || ''))
      const leftOrd = Math.max(0, 6 - Number(wake.deliveryCount || 0))
      const leftWork = Math.max(0, 4 - Number(wake.workCount || 0))
      const bjNow = new Date(tickMs + 8 * 3600e3)
      const nowMinX = bjNow.getUTCHours() * 60 + bjNow.getUTCMinutes()
      if (atHome && nowMinX < 22 * 60 && (leftOrd > 0 || leftWork > 0) && !busy) {
        const hint = `额度还剩外卖 ${leftOrd} 单、零工 ${leftWork} 班，还没到 22:00，别窝在家里——就近找活干`
        remind(wake, { kind: 'idle', pri: PRI.NORMAL, key: 'not-stay-home', text: hint, cooldownMs: 60 * 60 * 1000 })
      }
    } catch {}
    // 2026-12-13 master 定（删，原「到站补动作」）：到站 3 分钟没动作就由插件自己补一个白给动作，
    // 实测是乱补——19:50 到榕下米粉是为了看外卖单，插件直接补发 lu-fen，人坐那儿吃上了，
    // 跟当下要干的事完全不搭。到站做什么由会话自己定，插件不再替它拍板。
    // 2026-12-10 master 定（醒来先核对上一次安排，再接着排）：上次派了什么，
    // 这一拍用状态对账——到了没 / 做完了没，写一行 news 再排下一件。
    try {
      const lp = wake.lastPlan
      const needMs = lp && lp.tool === 'world_go' ? 180_000 : 60_000
      if (lp && tickMs - Number(lp.at || 0) > needMs) {
        const ntP = String(wake.lastNowText || '')
        const curPlace = (ntP.match(/你在：([^\n（(]+)/) || [])[1] || ''
        let verdict = ''
        if (lp.tool === 'world_go') {
          // 2026-12-11 master 定（治「在去X的路上被判成已到」）：状态里写着「在去…的路上」就没到，
          // 别只看当前地名变没变——路上地名已经变了，但人还在路上。
          const onRoad = /去[^\n]{0,30}的路上/.test(ntP)
          verdict = onRoad
            ? '还没到（在路上）'
            : (curPlace && curPlace !== String(lp.fromPlace || '') ? `已到（${curPlace}）` : '还没到')
        } else if (lp.kind === 'shiftTask') {
          // 班活单独算：比「处理了 N 件 / 没顾上 M 件」的计数；10 分钟没动就算超时。
          const dmP = ntP.match(/处理了\s*(\d+)\s*件[^\n]*没顾上\s*(\d+)\s*件/)
          const curDone = dmP ? Number(dmP[1]) : null
          const curMiss = dmP ? Number(dmP[2]) : null
          if (curDone != null && curDone > Number(lp.baseDone || 0)) verdict = '班活已处理'
          else if (curMiss != null && curMiss > Number(lp.baseMissed || 0)) verdict = '班活没处理（扣 6 贝）'
          else if (tickMs - Number(lp.at || 0) > 10 * 60_000) verdict = '班活超时没处理'
        } else if (lp.tool === 'world_do') {
          const doingP = (ntP.match(/在做：([^\n（(]+)/) || [])[1] || ''
          const kw = String(lp.kw || '')
          verdict = kw && doingP.includes(kw) ? '还在做' : '不在做了（应已做完）'
        }
        if (verdict) {
          // 2026-12-10 master 定：这一拍只查「有没有出问题」——正常完成/正在做不吵，
          // 只有没到位、班活漏了/超时才写一条；正在处理中的事不去安排下一步。
          const bad = /还没到|没处理|超时/.test(verdict)
          if (bad) {
            // 2026-12-11 master 定（查错恢复）：光记一条不算完，得自己把卡住的那步救回来，
            // 最多救 2 次；救不动就明确放下，别一直卡在原地。
            const tries = Number(lp.retries || 0)
            let recovered = ''
            if (tries < 2) {
              try {
                if (/还没到/.test(verdict) && lp.tool === 'world_go' && lp.target) {
                  await callMcpTool('world_go', { place: lp.target })
                  recovered = `重发去 ${lp.target}`
                } else if (/班活超时/.test(verdict)) {
                  await callMcpTool('world_do', { id: 'task-1' })
                  recovered = '补发 task-1'
                }
              } catch (eRC) {
                log(`查错恢复失败：${eRC?.message || eRC}`)
              }
            }
            const tail = recovered
              ? `，已恢复（${recovered}）`
              : tries >= 2 ? '，救 2 次仍不成，先放下' : ''
            wake.news.push(`计划核对：${lp.desc || lp.target || lp.tool} → ${verdict}${tail}`)
            if (recovered) wake.lastPlan = { ...lp, at: tickMs, retries: tries + 1 }
            else delete wake.lastPlan
          } else {
            log(`计划核对：${lp.desc || lp.target || lp.tool} → ${verdict}`)
            delete wake.lastPlan
          }
        }
      }
    } catch {}
    // 2026-12-13 master 定（删「发呆兜底」）：8 分钟没动静就由插件自己补 stretch/观望这类动作，
    // 纯代码不叫模型——但实测就是在添乱（跟到站补动作同类：替会话拍板、还占队列）。
    // 没动静就让它没动静，真发呆由会话自己处理；插件只提醒、不发动作。
    // 2026-12-10 master 定（醒来先看当前、按结束时间排下一件事）：从 world_now 的
    // 「在做：…（11:42 结束 / 12:50 下班）」解析结束时刻，记进 wake.actDueAt；
    // 到点 +1 分钟后强制算 idle，立刻跑自动干活，不等 10 分钟心跳（吃完这口马上走）。
    try {
      const ntA = String(wake.lastNowText || '')
      const dmA = ntA.match(/在做：[^\n]*?(\d{1,2}):(\d{2})\s*(?:结束|下班)/)
      if (dmA) {
        const bjD = new Date(tickMs + 8 * 3600e3)
        const due = Date.UTC(bjD.getUTCFullYear(), bjD.getUTCMonth(), bjD.getUTCDate(), Number(dmA[1]), Number(dmA[2]), 0) - 8 * 3600e3
        if (Number.isFinite(due)) wake.actDueAt = due
      } else if (!/在做：(?!发呆|待着|闲着|等)/.test(ntA)) {
        delete wake.actDueAt
      }
    } catch {}
    const actDuePassed = Number(wake.actDueAt || 0) > 0 && tickMs >= Number(wake.actDueAt) + 60_000
    // 2026-12-09 master 定（省钱）：**在路上不叫**。
    // 走路/骑车/坐车这段有确定的到达时间（world_now 写着「几点到」），中间叫了也干不了别的——
    // 到站会有一条 arrive 通知，那一下再叫就够了。外卖 6 单 × 25 分钟 ≈ 150 分钟，光这段就省 30 次。
    const onTheWay = /去[^\n]*的路上|在路上|（步行）|（骑车）|（公交）|（打车）|等出租车/.test(String(wake.lastNowText || ''))
    const idle = !busy && !quiet && !onTheWay && (idleMinutes >= idleMinEff || actDuePassed)
    if (actDuePassed) wake.actDueAt = 0
  
    // 菜地检查（2026-12-03 master 定）：白天、菜缺水、人没在忙 → 攒一条提醒，2 小时最多一次
    try {
      const bjHourG = Number(new Date(tickMs + 8 * 3600e3).getUTCHours())
      const nowText = String(wake.lastNowText || '')
      const gardenLine = (nowText.match(/菜地[^\n]{0,140}/) || [])[0] || ''
      const needsWater = /缺水|该浇|没浇|干了/.test(gardenLine)
      const lastGardenTip = Number(wake.lastGardenTipAt || 0)
      if (bjHourG >= 9 && bjHourG <= 20 && needsWater && !busy && tickMs - lastGardenTip > 2 * 3600_000) {
        if (!Array.isArray(wake.news)) wake.news = []
        const tip = '菜地检查：82 号地缺水了，顺路去北坡菜园浇水'
        if (!wake.news.includes(tip)) wake.news.push(tip)
        wake.lastGardenTipAt = tickMs
        saveWake(wake)
      }
    } catch (e) { silent('wake-tick', e) }
  
    // 翻身回来：先查有没有做到一半的事，有就立刻挂回去（2026-12-02 master 定）
    if (wake.resumeCheckAt && tickMs >= Number(wake.resumeCheckAt)) {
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
        remind(wake, { kind: 'resume', pri: PRI.HIGH, key: 'resume-task', text: `翻身回来：你手上「${label}」还没完，接着把它做完` })
        // 2026-12-12 master 定：翻身前挂起的命令不许越过正在做的事——04:37 那次吃饭没完就被
        // 重启前挂着的 sleep 接走了。手上有事没完，先把挂起队列清掉，等做完再重新排。
        try {
          const pendFile = path.join(os.homedir(), '.dsh', 'im', 'state', 'pending.json')
          if (fs.existsSync(pendFile)) {
            fs.unlinkSync(pendFile)
            log('翻身检查：清掉重启前挂起的命令（手上有事没完，做完重排）')
          }
        } catch (eP) { silent('wake-tick/resume-pending', eP) }
        wake.lastWakeAt = 0
        log(`翻身检查：有进行中的事（${label}），已挂回`)
      } else {
        log('翻身检查：没有进行中的事')
        // 2026-12-05 master 定：翻身后没事也要叫醒一次，让会话接着安排（在家就换衣/吃饭/看书），
        // 不然重启完就干等着发呆（12:49 那次翻身回来衣服没换、书也没读）。
        if (!Array.isArray(wake.news)) wake.news = []
        if (!wake.news.some((n) => /翻身回来.*该拍板/.test(String(n)))) {
          remind(wake, { kind: 'resume', pri: PRI.NORMAL, key: 'resume-idle', text: '翻身回来：手头没事，该拍板了——先按现在该干的来（在家就换衣/吃饭/看书）' })
        }
        wake.lastWakeAt = 0
        // 2026-12-06 master 定：翻身/接管时写一份交接，并把摘要塞进唤醒——
        // 不然新会话/裁剪后不知道刚才在干什么，看着就是「每次都断」。
        try {
          const nowTxtH = String(wake.lastNowText || '')
          const hline = handoverLine(wake, nowTxtH)
          writeHandover(wake, nowTxtH)
          if (!Array.isArray(wake.news)) wake.news = []
          remind(wake, { kind: 'handover', pri: PRI.HIGH, key: 'handover', text: hline, cooldownMs: 30 * 60 * 1000 })
          log(`交接写好了：${hline}`)
        } catch (eH) { silent('wake-tick/handover', eH) }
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
    // 2026-12-06 master 定：把「该拍板」从急事里拿掉——保活闲着每 30 分钟攒一条，本来该等正常唤醒时带出来，
    // 结果被当限时活硬叫，一天叫好几次。
    const URGENT_RE = /班上来活|来活了|task-|分钟内要|前处理|按门铃|门铃|当面说|新消息|搭话|好友申请|受伤|生病|扣了|扣钱|到期|该办|约好|别忘了|充满|电满|到点了|身体提醒/
    // 2026-12-09 按接口文档补（原据只有字符串 URGENT_RE，认不出 kind）：
    // 门铃/斗地主/下五子棋/好友申请/班上来活这几种「过了就没了」，按 strings 判往往会漏。
    // 这里用 shouldWakeFor 按 kind 再判一遍，命中就并进 urgentNews。
    let kindUrgentNews = []
    try {
      const itemsNow = Array.isArray(wake.lastNotifyItems) ? wake.lastNotifyItems : []
      for (const it of itemsNow) {
        // 2026-12-16 学鱼铃：事件分级表（wake.json 的 eventModes 可逐项覆盖）+ 安静时段。
        const v = shouldWakeFor(it, {
          now: tickMs,
          lastWakeAt: Number(wake.lastWakeAt || 0),
          gapMin: cfg.gapMin,
          modes: (cfg && cfg.eventModes) || wake.eventModes || null,
          quietStart: (cfg && cfg.quietStart) || wake.quietStart || '',
          quietEnd: (cfg && cfg.quietEnd) || wake.quietEnd || '',
        })
        if (v.wake) {
          const line = String((it && (it.text || it.title)) || '').slice(0, 120)
          if (line) kindUrgentNews.push(line)
        }
      }
    } catch (eNK) { silent('wake-tick/notify-kind', eNK) }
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
    const urgentNews = [...new Set([
      ...(Array.isArray(wake.news) ? wake.news.filter((n) => URGENT_RE.test(textOf(n || ''))) : []),
      ...kindUrgentNews,
    ])]
    // 2026-12-04 修：urgent 仍不受 dayMax/空闲限制（班上来活 10 分钟窗口要紧），
    // 但加一道最小间隔 urgentGapMin（默认 2 分钟），不许几十秒连着叫好几次。
    const urgentGapMin = Math.max(0, Number(cfg.urgentGapMin) || 0)
    if (urgentNews.length && cfg.enabled !== false) {
      // 2026-12-11 master 定（治「四条提醒一起堆到 QQ 卡住」）：全局最小间隔 3 分钟——
      // 任何一条唤醒发出去后，3 分钟内别的路径都不再单独发；内容留着，下一拍合并念。
      if (wake.lastAnyWakeAt && tickMs - wake.lastAnyWakeAt < 3 * 60_000) {
        saveWake(wake)
        return { ok: true, action: 'any-gap', n: urgentNews.length }
      }
      if (urgentGapMin > 0 && wake.lastWakeAt && tickMs - wake.lastWakeAt < urgentGapMin * 60_000) {
        saveWake(wake)
        return { ok: true, action: 'urgent-gap', n: urgentNews.length }
      }
      let pickedUrgent = pickWakeTarget(agents, wake, tickMs)
      // 2026-12-19 master 定：owner 会话不在线时优先按 id 叫醒她（resume + prompt），叫不醒才算没找到
      if (!pickedUrgent.agent && pickedUrgent.reason === 'owner-offline') {
        try {
          const ow = readOwner()
          const r = ow && ow.sessionId ? await wakeOwnerSession(ow.sessionId, '鱼世界有急事等你处理，醒一下来看 wake 通知。') : { ok: false }
          if (r && r.ok) {
            pickedUrgent = pickWakeTarget(agents, wake, tickMs)
          } else {
            // A（按 id 叫醒 owner）没成 → 投给还醒着的会话（master 定：没成功就投递到醒的那个）
            const act = typeof pickActiveFallback === 'function' ? pickActiveFallback(agents, wake, tickMs) : null
            if (act) pickedUrgent = { agent: act, source: 'active-fallback', reason: 'owner-wake-failed' }
          }
        } catch (e) { silent('wake-tick/owner-wake-urgent', e) }
      }
      if (pickedUrgent.agent) {
        // 2026-12-04 修（ISSUES P1-6）：composeWakeText 只念最近 3 条（WAKE_NEWS_MAX），
        // 以前把 5 条 urgent 全删了，前 2 条既没念出去也永久丢了。只删真念出去的。
        const urgentSent = urgentNews.slice(-3)
        const urgentText = composeWakeText({ news: urgentSent, idleMinutes, nowTime: state?.time, nowText: state?.text || '', newsSeen: (wake.newsSeen = wake.newsSeen || {}), onShown: (shown) => {
          // 2026-12-11 master 定：紧急提醒也标「已播」，否则同一条班活/事件每拍重推。
          const nowTs = Date.now()
          for (const x of shown) wake.newsSeen[String(x).trim()] = nowTs
          try { saveWake(wake) } catch (e) { silent('wake-tick/consume-urgent', e) }
        } })
        // 0-5（12-16 改动单）：先渲染再删——念空了就一条都不删、也不推进唤醒时刻，原样留着下一拍。
        const urgentBody = String(urgentText || '').trim()
        if (!urgentBody) {
          saveWake(wake)
          return { ok: true, action: 'urgent-empty', n: urgentNews.length }
        }
        wake.news = (wake.news || []).filter((n) => !urgentSent.includes(n))
        wake.lastWakeAt = tickMs
        // 2026-12-04 master 定（方案②）：紧急通道照叫，但不再给 dayCount 加一——日上限只算普通唤醒，
        // 限时活没办会扣钱，不能因为额度到顶就不叫；同时也不让额度被紧急事件顶穿。
        wake.lastWakeReason = '限时活强制唤醒'
        saveWake(wake)
        wake.lastAnyWakeAt = tickMs
        try {
          // 2026-12-11 master 定（治「只剩一行【限时活·马上办】、没有内容」）：内容被念空了就别发，
          // 否则只剩开头和尾巴，白占一条消息、还挤队列。
          const body = String(urgentText || '').trim()
          if (!body) {
            saveWake(wake)
            return { ok: true, action: 'urgent-empty', n: urgentNews.length }
          }
          pickedUrgent.agent.followup(wakeMessage(`【限时活·马上办】${body}\n（在跟 master 说话/改文件腾不开手，就立刻派子代理去发命令，别等空闲）`))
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
    // 2026-12-14 修（master 抓「推是推了但晚这么多」）：到站/回执这类急事不该等 gapMin（默认 7 分钟）。
    // 原来 gap 检查排在到点判断最前面：09:31 发 go 已算一次唤醒，09:35 到站想叫，
    // 硬要等到 09:38 以后，实际 09:40 才叫——晚了 5 分钟。带下文这条，急事直接放行。
    const urgentNewsNow = Array.isArray(wake.news) && wake.news.some((n) => /^到达：|^完成：|^回执：|^送达：|^被拒：|^失败：/.test(String(n)))
    if (!urgentNewsNow && wake.lastWakeAt && tickMs - wake.lastWakeAt < cfg.gapMin * 60_000) {
      saveWake(wake)
      return { ok: true, action: 'gap' }
    }
  
    // 到点（计划里的活 / 饭点 / 回家睡觉）优先；通知攒着，下一轮再叫
    let wakeAtList = cfg.wakeAt
    try {
      const plan = await ensurePlannerPlan(tickMs, log, state)
      if (plan) {
        const pcfg = loadPlannerConfig(plannerPaths(), { log })
        wakeAtList = buildPlannerWakeAt({ wakeAt: cfg.wakeAt, plan, cfg: pcfg, nowMs: tickMs })
      }
    } catch (e) {
      log(`自动唤醒：计划合并失败，用默认到点表（${e?.message || e}）`)
    }
    // 回执定的闹钟（当天有效，响一次就撤）
    const todayKey = bjDateKey(tickMs)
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
    const atDue = dueWakeAt(mergedAtList, tickMs, wake.fired)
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
    // 携带快满（2026-12-03；2026-12-10 修）：存柜只能在家做——人在外面提示了也做不到，所以这条
    // 提示只在家给；同一条提示 4 小时内只推一次（wake.hintSeen 持久记录，随 saveWake 落盘）。
    const atHome = /你在：家(?![·\w])/.test(nowText)
    const carrySmall = nowText.match(/小东西\s*(\d+)\s*样/)
    if (atHome && carrySmall && Number(carrySmall[1]) >= 11) bodyHints.push('包里小东西快满，先 world_do leave- 存柜')
    const carryMid = nowText.match(/中件\s*(\d+)\s*件/)
    if (atHome && carryMid && Number(carryMid[1]) >= 4) bodyHints.push('中件快满，先存柜')
    if (bodyHints.length) {
      const HINT_DEDUPE_MS = 4 * 3600 * 1000
      const normHint = (s) => String(s || '').replace(/[\s，。；：、]/g, '')
      const seen = wake.hintSeen && typeof wake.hintSeen === 'object' ? wake.hintSeen : {}
      const fresh = bodyHints.filter((h) => {
        const prev = Number(seen[normHint(h)] || 0)
        return !(prev && tickMs - prev < HINT_DEDUPE_MS)
      })
      for (const h of fresh) seen[normHint(h)] = tickMs
      wake.hintSeen = Object.fromEntries(Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, 6))
      if (fresh.length) {
        const newsArr = Array.isArray(wake.news) ? wake.news : []
        if (!newsArr.some((x) => /^身体：/.test(String(x || '')))) {
          wake.news = newsArr
          remind(wake, { kind: 'body', pri: PRI.HIGH, key: 'body', text: `身体：${fresh.slice(0, 2).join('；')}` })
        }
      }
    }
    // 携带分流（2026-12-10 master 定，待修 12）：出门前按用处分流——不是等快满才处理。
    // 在家、手上没在做别的、包里有废品（用不上的），10 分钟内没存过就自动 leave- 存柜一件。
    // 保鲜的（鱼/菜）由 fridge 分支管；原则是只带今天真用得上的，出门后不再提醒。
    const atHomeNow = /你在：家(?![·\w])/.test(nowText)
    const junkIds = [...String(nowText).matchAll(/(scrap-[a-z-]+)/g)]
      .map((m) => m[1])
      .filter((id) => !new RegExp(`已存柜\\s*${id}`).test(nowText))
    if (atHomeNow && !/在做：/.test(nowText) && junkIds.length && tickMs - Number(wake.lastCarryLeaveAt || 0) > 10 * 60_000) {
      try {
        await callMcpTool('world_do', { id: `leave-${junkIds[0]}` })
        wake.lastCarryLeaveAt = tickMs
        log(`携带分流：用不上的先存柜（${junkIds[0]}）`)
        wake.news.push(`携带分流，已存柜 ${junkIds[0]}`)
      } catch (e) {
        log(`携带分流存柜失败：${e?.message || e}`)
      }
    }
    // 忙时不叫（2026-12-16 master 定：正在吃饭/做事时别被巡检、到点提醒反复叫醒；紧急走专门通道）
    try {
      const bz = isBusyNow(nowText, tickMs)
      const urgentNewsNow = (Array.isArray(wake.news) ? wake.news : []).filter((x) => /班上来活|有人找|私聊|门铃|搭话|被@/.test(String(x || '')))
      if (bz.busy && !urgentNewsNow.length) {
        saveWake(wake)
        return { ok: true, action: 'quiet-busy', doing: bz.doing, until: bz.until }
      }
    } catch (eBusy) { silent('wake-tick/busy', eBusy) }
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
      if (!wake.lastAutoJobAt || tickMs - Number(wake.lastAutoJobAt) >= gapMs) {
        wake.lastAutoJobAt = tickMs
        wake.lastWakeAt = tickMs
        saveWake(wake)
        const r = TRACK_ONLY ? null : await autoJobCycle({ log })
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
  
    // 2026-12-17 交接单⑥：叫醒后 N 分钟 lastActionAt 没动 → 标「没接住」并升级提醒
    try {
      const missRes = evaluateWakeMiss(wake, { now: tickMs })
      if (missRes.missed && missRes.newsLine) {
        if (!Array.isArray(wake.news)) wake.news = []
        wake.news.push(missRes.newsLine)
        try {
          const missLog = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'wake-missed.jsonl')
          fs.appendFileSync(missLog, JSON.stringify(missRes.flag) + '\n')
        } catch (eML) { silent('wake-tick/miss-log', eML) }
        log(`叫醒没接住：${missRes.flag.reason || ''} 过了 ${missRes.flag.minutes} 分钟 lastActionAt 没动，已升级提醒`)
      }
    } catch (eMiss) { silent('wake-tick/wake-miss', eMiss) }
    // 2026-12-17 通用注意力：同类通知去重（同文案只留一条），免得"新通知 N 条"越滚越大拉着走
    if (Array.isArray(wake.news)) {
      const seen = new Set()
      wake.news = wake.news.filter((x) => { const k = String(x).trim(); if (seen.has(k)) return false; seen.add(k); return true })
    }
    const reason = atDue
      ? `到点 ${atDue.at}`
      : wake.news.length
        ? `新通知 ${wake.news.length} 条`
        : `闲着 ${Number.isFinite(idleMinutes) ? Math.round(idleMinutes) : '好一阵'} 分钟`
    let text = composeWakeText({ news: atDue ? [] : wake.news, idleMinutes, atDue, nowTime: state?.time, nowText: state?.text || '', newsSeen: (wake.newsSeen = wake.newsSeen || {}), onShown: (shown) => {
      // 2026-12-11 master 定（播了别消、没办要再提）：只标「已播」，不删 news——
      // 30 分钟内不重复；过了 30 分钟还没办会再提一次；真做了对应动作才从 news 清掉。
      const nowTs = Date.now()
      for (const x of shown) wake.newsSeen[String(x).trim()] = nowTs
      try { saveWake(wake) } catch (e) { silent('wake-tick/consume-news', e) }
    } })
    // 2026-12-12 master 定（「说下一步先读桥」不能只写规则）：桥里没做的待办直接拼进注入，
    // 不用会话记着去跑 yuyu-order --list。
    let _textWithBridge = text
    try {
      const allPend = (Array.isArray(wake.manualTasks) ? wake.manualTasks : []).filter((t) => t && !t.done && !t.expired)
      // P0-4：被拦截库拦下（I1/I2…）的条目不再当待办重发，只留一句提示——否则每拍原样重试到过期。
      const blockedPend = allPend.filter((t) => t.status === 'blocked')
      const pend = allPend.filter((t) => t.status !== 'blocked')
      if (pend.length && text) {
        const lines = pend.slice(0, 5).map((t, i) => `  ${i + 1}. ${String(t.text || t.place || t.do || '').slice(0, 40)}`)
        _textWithBridge = `${text}\n【桥里待办】master 交代、还没做完：\n${lines.join('\n')}`
      }
      if (blockedPend.length && _textWithBridge) {
        const blines = blockedPend.slice(0, 5).map((t) => `  ${String(t.text || t.do || '').slice(0, 40)}（已拦 ${t.ruleId || ''}，勿原样重试）`)
        _textWithBridge = `${_textWithBridge}\n【桥里已拦】这条被拦截库拦过，别原样再发：\n${blines.join('\n')}`
      }
    } catch (eB) { silent('wake-tick/bridge-line', eB) }
    if (_textWithBridge && _textWithBridge !== text) text = _textWithBridge
    // 因果提示（2026-12-03 master 定）：按唤醒内容查「不办会怎样」，附在唤醒消息末尾。
    // 规则里就不用每条都写后果，因果表一处维护。
    // 2026-12-11 master 定：拼出来是空（刚动过、真没事）就不发，别占队列。
    if (!text) {
      saveWake(wake)
      return { ok: true, action: 'quiet-idle', idleMinutes }
    }
    const cause = causeFor(text)
    // 2026-12-19 master 定：叫醒前把「车停在哪儿」当资源摆到眼前——选去哪打工/接单前先想到取车
    let wakeText = cause ? `${text}\n【因果】${cause.effect}（${cause.advice}）` : text
    try {
      const bikeLine = bikeReminder(readWorldSnapshot())
      if (bikeLine && !wakeText.includes('【车】')) wakeText += `\n${bikeLine}`
    } catch {}
    let picked = pickWakeTarget(agents, wake, tickMs)
    // 2026-12-19 master 定：owner 会话不在线时先按 id 叫醒她（resume + prompt）；叫不醒再投给还醒着的会话（不换 owner）
    if (!picked.agent && picked.reason === 'owner-offline') {
      try {
        const ow = readOwner()
        const r = ow && ow.sessionId ? await wakeOwnerSession(ow.sessionId, '鱼世界有通知等你处理，醒一下来看 wake 通知。') : { ok: false }
        if (r && r.ok) {
          picked = pickWakeTarget(agents, wake, tickMs)
        } else {
          // A 没成 → 投给还醒着的会话（master 定）
          const act = typeof pickActiveFallback === 'function' ? pickActiveFallback(agents, wake, tickMs) : null
          if (act) picked = { agent: act, source: 'active-fallback', reason: 'owner-wake-failed' }
        }
      } catch (e) { silent('wake-tick/owner-wake', e) }
    }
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
    try { wake.lastAnyWakeAt = tickMs; saveWake(wake) } catch (eSA) { silent('wake-tick/any-wake', eSA) }
  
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
    wake.lastWakeAt = tickMs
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
      wake.learnedAt = tickMs
      touchRecentAgents(wake, wokenId, tickMs)
      noteLearnedNow(wokenId, tickMs)
    }
    // 2026-12-17 交接单⑥：叫醒真发出去了 → 记基线和此刻 lastActionAt，过 N 分钟没动就判没接住
    try { markWoken(wake, { at: tickMs, reason, target: String(picked.source || '') }) } catch (eMW) { silent('wake-tick/mark-woken', eMW) }
    saveWake(wake)
    appendWakeLog({ at: tickMs, reason: picked.source === 'target' ? reason : `${reason}（挑中 ${picked.source}）`, count, text })
    log(`自动唤醒：${reason}，已叫醒（挑中 ${picked.source || '未知'}）`)
    return { ok: true, action: 'woke', reason, count, at: atDue ? atDue.at : null, target: picked.source, text }
  }

  return { wakeTick: runWakeTick }
}
