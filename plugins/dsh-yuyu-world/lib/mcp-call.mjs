// 世界命令主调用（2026-12-07 从 index.js 拆出）：参数闸、限速/格式闸、挂起、记账、回执
import path from 'node:path'
import fs from 'node:fs'
import { silent } from './silent.mjs'
import { countIntercept } from './intercept-count.mjs'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
import { nowPageKey } from './text-helpers.mjs'
import { rememberPlaceIds, loadPlaceIds } from './place-ids.mjs'
import { makePlaceActions } from './place-actions.mjs'
import { causeEdgeFrom, causeFor } from './causes.mjs'
import { reportDayFishing, countFishInProfile } from './fish-report.mjs'
import { addWardrobeItem } from './wardrobe.mjs'
import { parseShopItems, mergeShopItems } from './shop.mjs'
import { syncGearFromNow } from './gear.mjs'
import { parseForecast, saveForecast } from './weather.mjs'
import { truncate } from './time.mjs'
import { extractContent } from './mcp.mjs'
import { classifyWorkEvent } from './work.mjs'
import { recordTheyTreat } from './social-ledger.mjs'
import { noteTrace } from './traceback.mjs'
import { resolveTravelBy, chargeState } from './travel-by.mjs'
import { judgeDestLock } from './receipt-judge.mjs'
import { recordPlaceLesson, findPlaceCauses } from './memory-causes.mjs'
import { planTransport } from './transport-pick.mjs'
import { stateCheckTick } from './wardrobe.mjs'
import { noteIncident } from './incidents.mjs'
import { makePlaceHours } from './place-hours.mjs'
import { makePlaceGate } from './place-gate.mjs'
import { detectTripLoop, pushTrip } from './trip-loop.mjs'
import { pauseActive } from './pause.mjs'
import { markBridgeBlocked } from './bridge-block.mjs'
import { noteUnknown } from './unknown.mjs'
import { parseBattery, recordBattery } from './battery.mjs'
import { decideGo } from './decide-go.mjs'
import { isSession } from './cmd-origin.mjs'
import { causalGuard } from './causal-guard.mjs'
import { applyEventToStats } from './day-stats.mjs'
import { alreadyDoing, busyReasonOf } from './doing-gate.mjs'
import { normalizeArgs } from './arg-normalize.mjs'
import { canSay } from './say-gate.mjs'
import { canInterrupt } from './interrupt-cost.mjs'
import { RATE_LIMITS, makeCounter, canSend, markSent } from './rate-gate.mjs'
import { recordGo } from './absorb-now.mjs'
import { catchOf } from './fishing-guide.mjs'
import { absorbNow } from './absorb-now.mjs'
import { checkAndMarkGo, lastGo, GO_LOCK_MS } from './go-lock.mjs'
import { inSpotWindow, inDeliveryWindow } from './delivery-window.mjs'
import { loadPlaceTable as loadTimeTable, openAt as timeOpenAt, minutesLeft as timeMinutesLeft, deliveringAt } from './place-table.mjs'
import { recordOnceFromReceipt } from './once-done.mjs'
import { resolvePlace } from './place-alias.mjs'
import { loadPlaceTable, checkPlaceId, suggestPlaces, learnPlace } from './place-id-guard.mjs'
import { escalate } from './escalation.mjs'
import { indoorActionOf } from './arg-normalize.mjs'
import { needAskMaster, lotteryAllowed, shouldWorkNow } from './task-gates.mjs'
import { workGateYields } from './priority.mjs'
import { readSnapshot } from './world-state.mjs'
import { readLottery, noteLottery } from './lottery-store.mjs'
// 通用拦截闸（2026-12-15 master 定「拦截库通用的，不分这些」）：鱼世界自动链路发的动作也过同一套规则
import { evaluateAction, recordActionResult } from '../../dsh-claim-check/lib/intercepts.mjs'
// 回执三次握手（2026-12-17 交接单第 2 条）：发 SYN → 回执 ACK → world_now 核到才 CONFIRMED
import {
  HS_STATE,
  isHandshakeTool,
  receiptLooksOk,
  createHandshake,
  recordAck,
  reconcileAll,
} from './receipt-handshake.mjs'

export function createMcpCall(deps) {  const { HOME, YUYU_DIR, WORKSPACE_DIR, writeWorldMemoryLine, mcp, postRpc, initialize, autoLedgerFromReceipt, noteRateLimit, noteFormatStop, formatStops, formatSig, nowCache, bikeMismatch, flushPendingConditions, callMcpTool, nowShared, NOW_SHARED_MS, autoSellStep, autoSellBusy, harvestChargePoints, readWake, saveWake, bootLog } = deps
  // 2026-12-08 修接线体检：卖鱼自触发的 in-flight 锁（原来引用了没声明的函数，收竿回执会 ReferenceError）
  let __autoSellBusyFlag = false
  const isAutoSellBusy = () => __autoSellBusyFlag
  const setAutoSellBusy = (v) => { __autoSellBusyFlag = Boolean(v) }
  // 营业时间台账（2026-12-09 master 定）：world_find/world_now 行尾的时间抠下来存着
  const placeHours = makePlaceHours({ YUYU_DIR, log: (...a) => { try { bootLog(...a) } catch {} } })
  // 地点闸（2026-12-09 master 定：看窄了要一处修、处处用）——所有发 world_go 的链路都过这一道
  const placeGate = makePlaceGate({ YUYU_DIR })
  // 拦截库规则文件（默认 ~/.dsh/claim-check/intercepts.json；自测可注入临时文件）
  const interceptFile = deps.interceptFile
async function sendMcpCall(toolName, argumentsObj) {
  let lastError = null
  // 0-3（12-16 改动单）：被拦截库拦过的同一条命令，冷却期内直接短路——不再重发、不再刷日志。
  const blockSig = `${toolName}|${JSON.stringify(argumentsObj || {})}`
  try {
    const wB = readWake()
    const until = Number((wB.blocked && wB.blocked[blockSig]) || 0)
    if (until > Date.now()) {
      const left = Math.ceil((until - Date.now()) / 1000)
      bootLog(`拦截冷却，跳过：${blockSig.slice(0, 60)}（还剩 ${left} 秒）`)
    countIntercept('拦截冷却')
    return `没发出：（这条刚被拦截库拦过，${left} 秒内不再发；换个做法或等世界状态变了）别当已经发出去了`
    }
  } catch (e) { silent('mcp-call/blocked-check', e) }
  // 通用拦截库（2026-12-15 master 定）：任何 world_* 真正发出去之前先过一遍拦截规则（防环/重复/隐私等）。
  // 命中就不发，返回 [E_RULE] 失败串；拦截库自己出错只记日志跳过，别把整个插件弄崩。
  try {
    const verdict = evaluateAction({ tool: toolName, args: argumentsObj || {}, sid: 'yuyu', file: interceptFile, skipRules: ['I15'] })
    if (verdict && verdict.deny) {
      const msg = `[E_RULE] 拦截库：${verdict.reason}`
      try { bootLog(`通用拦截：${toolName} ${JSON.stringify(argumentsObj || {}).slice(0, 80)} → ${verdict.reason}`) } catch {}
      // 0-3：记下「这条命令被拦过」，冷却 60 秒，自动链路别再原样重试（今天 387 次就是空转）。
      // 2026-12-20 master 修：原来 10 分钟（441~577 秒锁）把「刚被拦、后来状态变了（伸展完了/充上电了/换主意了）」
      // 也一起锁死——现在只挡 60 秒；超过一分钟、或目的地/动作变了，就放行重新过闸。
      try {
        const wB = readWake()
        if (!wB.blocked || typeof wB.blocked !== 'object') wB.blocked = {}
        wB.blocked[blockSig] = Date.now() + 60_000
        const keys = Object.keys(wB.blocked)
        if (keys.length > 50) for (const k of keys.slice(0, keys.length - 50)) delete wB.blocked[k]
        // P0-4（12-18 清单）：被拦的同一条命令，桥（manualTasks）里也要标失效，
        // 否则下一拍 wake-tick 还会把它当「待做」重新拼进注入、原样重试到过期。
        markBridgeBlocked(wB, toolName, argumentsObj || {}, verdict)
        saveWake(wB)
      } catch (e) { silent('mcp-call/blocked-save', e) }
      return msg
    }
  } catch (e) { silent('mcp-call/intercept', e) }
  // 1-4（12-16 改动单）：格式/规则错过一次的动作，冷却期内直接拒，别原样重发。
  // 原来这条只在会话链路（index.js 的 callMcpTool）里判，自动链路完全绕过——今天 E_FORMAT 重复撞就是这么来的。
  // 现在收进唯一出口，index.js 那份删掉（见改动单 1-4）。
  try {
    const stopSig = formatSig(toolName, argumentsObj)
    const stopUntil = Number(formatStops.get(stopSig) || 0)
    if (stopUntil > Date.now()) {
      const hh = new Date(stopUntil).toLocaleTimeString('zh-CN', { hour12: false })
      bootLog(`格式冷却，拒发：${stopSig.slice(0, 60)}（${hh} 前不再试）`)
      throw new Error(`同一个动作刚因格式/规则错过一次，${hh} 前不再试：先查世界说明书或问身边的人怎么弄，别原样重发`)
    }
  } catch (eFmt) {
    if (/不再试/.test(String(eFmt?.message || ''))) throw eFmt
    silent('mcp-call/format-stop', eFmt)
  }
  // 2026-12-08 master 定：同一错误不重复补——刚失败过的同一个动作 60 秒内再发直接跳过，
  // 等世界状态变了（人到了、店开了、车在身边了）再补；真发出去就自然不再触发。
  if (/^world_(go|do)$/.test(toolName)) {
    try {
      const wF0 = readWake()
      const sig0 = `${toolName}|${JSON.stringify(argumentsObj || {})}`
      const last0 = wF0.lastFail || {}
      if (last0.sig === sig0) {
        // 2026-12-18 master 定（「不要硬等」+ 17:45 实录）：业务错里写了「最早 HH:MM」，就停到那个点，
        // 别每拍原样撞一次；其余错仍按 60 秒窗口。
        const errTxt = String(last0.err || '')
        const mEarly = errTxt.match(/最早\s*(\d{1,2}):(\d{2})/)
        let blockedUntil = Number(last0.at || 0) + 60_000
        if (mEarly) {
          const d = new Date()
          d.setHours(Number(mEarly[1]), Number(mEarly[2]), 0, 0)
          if (d.getTime() > Date.now()) blockedUntil = d.getTime()
        }
        const waitMin = Math.round((blockedUntil - Date.now()) / 60_000)
        if (Date.now() < blockedUntil) {
          bootLog(`跳过重复补发：${sig0.slice(0, 60)} 刚失败过，${waitMin} 分钟内不再试`)
          countIntercept('刚失败过跳过')
          const hhmm = new Date(blockedUntil).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
          if (mEarly) {
            return `没发出：${errTxt.slice(0, 80)}。这个点（${hhmm}）前别在同一个地方原样再试——去同区别的地方找活、或先做别的事（吃饭/送货/钓鱼/看书），到 ${hhmm} 之后再来。`
          }
          return `没发出：刚失败过同样的动作（${errTxt.slice(0, 60)}），60 秒内先不重复；等状态变了（到位/店开/车在身边）或满 60 秒再补，别当它已经发出去了。`
        }
      }
    } catch (e) { silent('index.js', e) }
  }
  // 2026-12-06 master 定：world_now 同一轮里复用 75 秒内的结果——一个 tick 里有决策/巡检/自动干活/
  // 卖货/任务好几段，各拉各的最坏能拉 8 次；共享一份就行，写动作后立刻失效。
  if (toolName === 'world_now') {
    if (nowShared.text && Date.now() - nowShared.at < NOW_SHARED_MS) {
      try { bootLog('world_now 复用缓存（75 秒内）') } catch {}
      return nowShared.text
    }
  }

  // 1-6（12-16 改动单）：同一目的地重复发的判定前移到**发送前**——原来它写在 postRpc 成功之后，
  // 网络已经打出去了才说「已经在去」，重复的 go 全都真发了（travelTimes/goSeq/dayGo 也跟着重复记账）。
  if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
    try {
      const wDup = readWake()
      const pDup = String(argumentsObj.place || '')
      const prev = wDup.lastGoSend || null
      const byDup = String(argumentsObj.by || '')
      const inTransit = /的路上/.test(String(wDup.lastNowText || ''))
      // 2026-12-17 master 定：换交通方式（walk→taxi/bus）不算重复发——同地点只有同 by 才拦
      const sameBy = prev && String(prev.by || '') === byDup
      const sameRecently = sameBy && Date.now() - Number(prev.at || 0) < 60_000
      if (sameRecently || (inTransit && prev && prev.place === pDup && sameBy)) {
        bootLog(`重复出行：${pDup} 刚发过（${Math.round((Date.now() - Number(prev.at || 0)) / 1000)} 秒前），不再发`)
        countIntercept('重复出行')
        return `没发出：${pDup} 刚发过（${Math.round((Date.now() - Number(prev.at || 0)) / 1000)} 秒前），已经在路上/刚发过，不用再发；先 world_now 看状态，到了再说。`
      }
      // 12-10 的修法保留：发之前只记 pending，世界真回话才落实成 lastGoSend（见成功分支）。
      wDup.lastGoSendPending = { place: pDup, at: Date.now(), by: byDup }
      saveWake(wDup)
    } catch (eDup) { silent('mcp-call', eDup) }
  }
  // 2026-12-09 master 定：出行额度预判——按自己已发的趟数算，接近 109（留 9 趟缓冲）就先停，
  // 别等撞 E_QUOTA（昨天就是撞完才发现，人困在外面回不了家）。
  // 2026-12-14 master 定：接了外卖单就拆掉 master 目的锁——送单是更高优先级的目的地。
  if (toolName === 'world_do' && /^order-/.test(String((argumentsObj && argumentsObj.id) || ''))) {
    try {
      const wO = readWake()
      if (wO.masterDest) { delete wO.masterDest; saveWake(wO); bootLog('接单：拆掉 master 目的锁（送单优先）') }
    } catch {}
  }
  // 2026-12-20 接回：身上带的东西 + 打工充电校验（先用成提醒，不硬拦）
  if (toolName === 'world_go' || toolName === 'world_do') {
    try {
      const { carriedItemsFromNow } = await import('./carried-items.mjs')
      const { checkWorkCharge } = await import('./work-charge-check.mjs')
      const wC = readWake()
      const txtC = String(wC.lastNowText || '')
      const mBatC = txtC.match(/电还有\s*(\d+)%/)
      const batteryC = mBatC ? Number(mBatC[1]) : undefined
      if (toolName === 'world_do' && String((argumentsObj && argumentsObj.id) || '') === 'work') {
        const rc = checkWorkCharge({ battery: batteryC, nearChargeMinutes: null })
        if (!rc.ok && batteryC != null && batteryC < 60) bootLog(`打工充电提醒：${rc.why}`)
      }
      if (txtC) {
        const ci = carriedItemsFromNow(txtC)
        if (ci.items.length) globalThis.__yuyuLastCarried = ci.items.slice(0, 20)
      }
    } catch (eC) { silent('index.js', eC) }
  }
  if (toolName === 'world_go') {
    try {
      const wQ = readWake()
      const dayQ = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
      const dg = wQ.dayGo && wQ.dayGo.day === dayQ ? Number(wQ.dayGo.n || 0) : 0
      if (dg >= 100) {
        bootLog(`出行额度预判：今天已发 ${dg} 趟（上限 109），这条不发`)
        throw new Error(`今天出行已经发了 ${dg} 趟（说明书上限 109），先停；要办事就挑走得到的，或者原地做`)
      }
    } catch (eQ) {
      if (/出行已经发了/.test(String(eQ?.message || ''))) throw eQ
      silent('index.js', eQ)
    }
  }

  // 2026-12-09 master 定：出行防循环——40 分钟里只在两个（或几个）地方来回跑，就拦住，不再烧出行额度。  // 今早被拽去关门的海排档，在两个地方来回跑，白白烧掉十几趟，额度就是这么没的。
  if (toolName === 'world_go') {
    try {
      const wLoop = readWake()
      const nextPlace = String((argumentsObj && argumentsObj.place) || '')
      const rl = detectTripLoop(wLoop.goSeq, Date.now(), nextPlace)
      if (rl.loop) {
        bootLog(`出行防循环：${rl.reason}，这条不发`)
        // 2026-12-09 master 定：拦住不算完——记下来，tick 里马上诊断根因，别换个窗口又进循环
        try {
          const wL2 = readWake()
          wL2.loopAlert = { places: rl.places, reason: rl.reason, at: Date.now() }
          saveWake(wL2)
          noteIncident('trip-loop', `出行防循环：${rl.reason}`)
          noteTrace({ kind: 'trip-loop', what: `出行防循环：${rl.places.join('/')}`, detail: rl.reason })
        } catch {}
        throw new Error(`出行防循环：${rl.reason}。先别去了，换件不在这几个地方的事，或等 40 分钟窗口过去`)
      }
    } catch (eL) {
      if (/出行防循环/.test(String(eL?.message || ''))) throw eL
      silent('index.js', eL)
    }
  }

  // 2026-12-09 master 定：master 自己发过的目的地，插件不许拉走。
  // 会话发 world_go 时写一把锁（wake.masterDest = {place, at, until}），15 分钟内插件自己发的
  // go 一律拦下——回家、或者去同一处除外。今天 12:46 就是 master 让走去食堂，找单循环把人改成枫岭米粉。
  if (toolName === 'world_go') {
    try {
      const wM = readWake()
      const destM = String((argumentsObj && argumentsObj.place) || '')
      if (isSession()) {
        // 会话发的：记锁，并且这次不许被别的逻辑改写
        wM.masterDest = { place: destM, at: Date.now(), until: Date.now() + 15 * 60_000 }
        saveWake(wM)
      } else {
        // 2026-12-14 master 定：目的锁判断收口到纯函数 judgeDestLock——
        // 手上有外卖/回家/锁过期/同目的地 一律放行，不再拿 15 分钟的锁拦送单。
        const carrying = /手上的外卖/.test(String(wM.lastNowText || ''))
        const dl = judgeDestLock({ lock: wM.masterDest, place: destM, nowMs: Date.now(), isSession: false, carryingOrder: carrying })
        if (!dl.allow) {
          bootLog(`master 锁：${dl.reason}（去 ${destM}）不发`)
          countIntercept('master锁')
          return `没发出：${dl.reason}，别把人拉走（等锁过期或回家再说）`
        }
      }
    } catch (eM) { silent('index.js', eM) }
  }

  // 2026-12-18 master 定：出发带上因果——去某地前查「上次去这家 / 干这事栽过什么」（只认鱼世界实战边 yuyu-learn/），
  // 命中就写进 wake.news 的「出发因果（去X）：…」，下一拍决策看得到；查不到不强扯。
  if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
    try {
      const destC = String(argumentsObj.place)
      const hitC = findPlaceCauses({ placeId: destC, now: Date.now(), limit: 2 })
      if (hitC.length) {
        const wC = readWake()
        if (!Array.isArray(wC.news)) wC.news = []
        wC.news = wC.news.filter((n) => !/^出发因果（/.test(String(n)))
        wC.news.push(`出发因果（去 ${destC}）：${hitC.map((x) => `${x.cause} → ${x.effect}`).join('；')}`)
        saveWake(wC)
      }
    } catch (eC) { silent('index.js', eC) }
  }

  // 2026-12-09 加（在路上就别再发 go）：world_now 写着「你在：去 X 的路上」，说明已经在走。
  // master 定「拦严一点」：人只要在路上，除了回家，别的 go 一律不发——
  // 走去一半又改主意，只会白跑，今天这么白跑的有 26 次（E_RULE「已经在去…的路上」）。
  // 真要在半路换地方，得会话明确发（会话发的走上面 master 锁那条路，不受这道闸管）。
  if (toolName === 'world_go') {
    try {
      // 2026-12-19 master 定：判断前先拉真实状态，别拿 10 分钟前的快照——超过 30 秒就现拉一次 world_now
      try {
        const wP0 = readWake()
        if (Date.now() - Number(wP0.lastNowAt || 0) > 30_000) await sendMcpCall('world_now')
      } catch {}
      const wP = readWake()
      const nowP = String(wP.lastNowText || '')
      const onWay = nowP.match(/你在：去\s*([^\n（(]+?)的路上/)
      const destP = String((argumentsObj && argumentsObj.place) || '')
      // 2026-12-17 修：lastNowText 是轮询缓存（可能落后一两分钟，送达后还写着「去 X 路上」），
      // 只信 30 秒内的快照；旧了就放行让世界自己判（真在路上它会回 E_RULE，不会白跑）。
      const staleP = Date.now() - Number(wP.lastNowAt || 0) > 30_000
      if (staleP) {
        bootLog(`在路上闸：lastNowText 超过 30 秒（${Math.round((Date.now() - Number(wP.lastNowAt || 0)) / 1000)}s），不拿旧快照拦，放行`)
      }
      if (onWay && destP && !staleP) {
        const goingTo = String(onWay[1] || '').trim()
        const homeish = /^(home|jia|家|银杏里)$/.test(destP)
        // 2026-12-19 修（master 抓「同目标可以改打车」）：world-queue 早就允许同目的地换走法（走→公交/打车）算新决定，
        // 但这道「在路上闸」先拦了——它只比对目的地文本且只放过回家，且 goingTo 是中文名（车行）、destP 是 id（bike-shop）
        // 对不上，于是同目的地改打车也被挡。现在把 destP 解析成名字/别名再比，同目的地一律放行（换走法=会话新决定）。
        const sameDest = (() => {
          if (destP === goingTo) return true
          try {
            const ids = JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE || '', '.dsh', 'yuyu', 'place-ids.json'), 'utf8'))
            const hitById = ids[destP] || Object.values(ids).find((v) => v && v.id === destP)
            const names = new Set([destP])
            if (hitById && hitById.name) names.add(String(hitById.name))
            for (const k of Object.keys(ids)) { const v = ids[k]; if (v && v.id === destP) names.add(k) }
            for (const n of names) if (n && (n === goingTo || goingTo.includes(n) || n.includes(goingTo))) return true
          } catch { /* 读不到台账就按原样拦 */ }
          return false
        })()
        // 2-7（12-16 改动单）：这道闸对**会话**也生效——原来 `!isSession()` 让会话整条绕过，
        // 于是「已经在去 X 却发 Y」「同目的地重复发」照样白跑（今天 26 次 E_RULE 里不少是这个）。
        // 只放过「回家」这一种改写；真要在半路换地方，等到了再说。
        // 2026-12-19 master 定「放开吧」：会话在半路改主意（就近找单/改去近的店）放行，插件自动动作照旧拦
        if (!homeish && !sameDest && !isSession()) {
          bootLog(`在路上闸（严）：已经在去 ${goingTo} 的路上，这条去 ${destP} 不发`)
          countIntercept('在路上闸')
          return `没发出：已经在去 ${goingTo} 的路上了，这条去 ${destP} 不发；到了再说，半路改主意只会白跑`
        }
      }
    } catch (eP) { silent('index.js', eP) }
  }

  // 2026-12-09 master 定：地点闸——所有发 world_go 的链路共用这一道。
  // 只看「台账明确写着这会儿没开」一种硬拦（电量/满包有各自专门逻辑，不在这里重复）。
  if (toolName === 'world_go') {
    try {
      const wG = readWake()
      const placeId = String((argumentsObj && argumentsObj.place) || '')
      const dayK = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
      const qo = wG.quotaOut || {}
      const quotaOutAt = qo.day === dayK ? Number(qo.go || 0) : 0
      const mBat = String(wG.lastNowText || '').match(/电还有\s*(\d+)%/)
      const g = placeGate.check(placeId, {
        text: String(wG.lastNowText || ''),
        battery: mBat ? Number(mBat[1]) : null,
        quotaOutAt: 0, // 次数那条由下面的 E_QUOTA 逻辑管，这里不重复拦
      })
      // 2026-12-16 master 定：外卖不拦地点和时间——手上有外卖单时，地点台账写着没开也不拦（20:49 送 bbq 被 closed 锁了 30 分钟）。
      const carryingPlace = /手上的外卖/.test(String(wG.lastNowText || ''))
      if (g.blocked && g.reasons.includes('closed') && !carryingPlace) {
        bootLog(`地点闸：${placeId} 台账写着这会儿没开，不去了（${String(wG.lastNowText || '').slice(0, 0)}）`)
        throw new Error(`${placeId} 现在没开门（营业时间台账），换一家或改时间再走`)
      }
    } catch (eG) {
      if (/没开门/.test(String(eG?.message || ''))) throw eG
      silent('index.js', eG)
    }
  }

  // 2026-12-09 按接口文档加：MCP 每只鱼每分钟最多 30 次（超了世界回 429 [E_RATE]）。
  // 以前全靠服务端挡，撞一次丢一条命令；这里发之前自己先数。
  try {
    const g = globalThis.__yuyuMcpRate || (globalThis.__yuyuMcpRate = makeCounter(RATE_LIMITS.mcp))
    const chk = canSend(g, Date.now())
    if (!chk.ok) {
      bootLog(`频率闸：这一分钟已经发了 ${chk.used} 次（上限 ${chk.limit}），等 ${Math.ceil(chk.waitMs / 1000)} 秒`)
      countIntercept('频率闸')
      return `没发出：这一分钟发的命令到上限了（${chk.limit} 次），等 ${Math.ceil(chk.waitMs / 1000)} 秒再发，别当已经发出去了`
    }
  } catch {}
  // 2026-12-09 接上 interrupt-cost：以前这个模块写了没人用。
  // 说明书：看海/发呆这类没写时长的一直做到你换别的事（换掉没损失）；
  // 上班/钓鱼/送外卖做完才有收益，中途走就白干。
  if (toolName === 'world_go' && argumentsObj) {
    try {
      const wI = readWake()
      const nowI = String(wI.lastNowText || '')
      const ci = canInterrupt({ nowText: nowI, urgent: false })
      if (!ci.ok) {
        // 只有「正在上班/钓鱼/送外卖」才拦；吃饭由 meal-urgent 那套单独判
        const doingI = (nowI.match(/在做：([^\n]+)/) || [])[1] || ''
        if (/打零工|钓鱼|送外卖/.test(doingI)) {
          bootLog(`打断成本闸：${ci.why}，这条去 ${String(argumentsObj.place || '')} 不发`)
          countIntercept('成本闸')
          return `没发出：${ci.why}（正在打工/钓鱼/送外卖，半途走就白干；先做完手上的活，别当已经出发了）`
        }
      }
    } catch {}
  }
  // 2026-12-09 master 定（照着说明书）：不在一起只有好友能收到消息；都不是就发不出去。
  // 17:43 实录：world_say {"fish":"和鱼鱼#8088"} → [E_RULE] 你们不在同一个地方，也不是好友。
  if (toolName === 'world_say' && argumentsObj) {
    try {
      const whoS = String(argumentsObj.fish || '')
      const wS = readWake()
      const friendsS = Array.isArray(wS.friendsCache) ? wS.friendsCache : []
      const gateS = canSay({ nowText: String(wS.lastNowText || ''), who: whoS, friends: friendsS })
      if (!gateS.ok) {
        bootLog(`说话闸：${gateS.why}，这条不发`)
        return gateS.why
      }
    } catch (eS) { silent('index.js', eS) }
  }
  // 2026-12-09 加（今天 9 次 E_FORMAT，格式错误也算进「30 次暂停」额度）：发之前先掰正参数。
  // 字段名同义替换、limit 夹到 1–30、count 夹到 1–10、outfit 数组转字符串、friends 的 chat 改走 world_say。
  if (argumentsObj && typeof argumentsObj === 'object') {
    try {
      const norm = normalizeArgs(toolName, argumentsObj)
      if (norm.fixed.length || norm.dropped.length) {
        bootLog(`传参兜底：${toolName} 改 ${norm.fixed.join('、') || '无'}；删 ${norm.dropped.join('、') || '无'}`)
      }
      argumentsObj = norm.args
      if (norm.redirect) {
        bootLog(`传参兜底：${toolName} → ${norm.redirect.tool}`)
        toolName = norm.redirect.tool
        argumentsObj = norm.redirect.args
      }
    } catch (eN) { silent('index.js', eN) }
  }
  // 2026-12-09 master 定（一天 18 次格式错误，30 次就被暂停）：人已经在做的事，别再发同一条命令。
  // 15:56 那次就是：正在吃一顿海鲜（16:27 结束），还发 world_do seafood-meal → [E_RULE] 你已经在吃。
  if ((toolName === 'world_do' || toolName === 'world_update') && argumentsObj) {
    try {
      const idG = String(argumentsObj.id || argumentsObj.outfit || '')
      const wG = readWake()
      const nowG = String(wG.lastNowText || '')
      // 睡觉/读书/看海这类不能打断的事：期间一律不发（历史白撞 27 次）
      // 2026-12-10 修：wake 是睡觉的唯一出口，得放行（不然人躺死在床上）
      const busyG = busyReasonOf(nowG, { allowWake: true, actionId: idG })
      if (busyG) {
        bootLog(`在做闸：${busyG}，这条 ${idG} 不发`)
    countIntercept('在做闸')
    return `没发出：${busyG}，这会儿不发命令，等做完再说，别当已经发出去了`
      }
      const g = alreadyDoing(idG, nowG)
      if (g.same) {
        bootLog(`在做闸：${g.why}，这条 ${idG} 不发`)
    countIntercept('在做闸')
    return `没发出：${g.why}，这条不用再发；等这一件做完再说`
      }
    } catch (eG) { silent('index.js', eG) }
  }
  // 2026-12-09 master 定（不许瞎猜动作 id）：买的东西必须在当前地点 world_now 的「能买」里出现过。
  // 今天两次栽在这：buy-newspaper 是猜的（便利店根本不卖报纸）。
  if (toolName === 'world_do') {
    try {
      const idDo = String((argumentsObj && argumentsObj.id) || '')
      if (/^buy-/.test(idDo)) {
        // 2026-12-12 修（凌晨便当买不了）：货架上写的是「便当 bento」，动作是 buy-bento——
        // 以前拿整串 buy-bento 去比货架文本，永远对不上；先剥掉 buy- 前缀再比。
        const itemId = idDo.slice(4)
        const wD = readWake()
        const nowTxtD = String(wD.lastNowText || '')
        if (nowTxtD && !nowTxtD.includes(itemId)) {
          bootLog(`动作闸：${idDo} 不在当前地点的能买列表里，不发（不许猜 id）`)
    countIntercept('动作闸')
    return `没发出：当前地点没有「${itemId}」这个东西，别猜 id；先 world_now 看货架再发`
        }
      }
    } catch (eD) { silent('index.js', eD) }
  }

  // 2026-12-08 修（出行额度刷光、人困在外头）：世界当天出行次数用完（E_QUOTA）后，
  // 这里直接挡掉，不再白发 world_go——今天 109 次就是被反复补发刷光的。
  if (toolName === 'world_go') {
    try {
      const wq = readWake()
      const todayK = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
      const qo = wq.quotaOut || {}
      if (qo.day && qo.day !== todayK) { delete wq.quotaOut; saveWake(wq) }
      else if (qo.day === todayK && Number(qo.go || 0)) {
        bootLog('今天出行额度已用完，不再发 world_go')
    countIntercept('出行额度')
    return '没发出：今天出行次数用完了（E_QUOTA），这条不发，明天再做。'
      }
    } catch (e) { silent('index.js', e) }
  }

  // 2026-12-12 master 定（治「上楼下楼错发成 go，人站原地像卡住」）：屋里动作自动改走 world_do。
  if (toolName === 'world_go') {
    try {
      const ind = indoorActionOf((argumentsObj && argumentsObj.place) || '')
      if (ind) {
        bootLog(`出行纠错：「${(argumentsObj || {}).place}」是屋里动作，改走 world_do（${ind.id}）`)
        return sendMcpCall('world_do', { id: ind.id })
      }
    } catch (eI) { silent('index.js', eI) }
  }

  // 2026-12-12 master 定（规则转闸·第一批）：大件/报名不许自己花钱——买之前必须问 master。
  // 判据在 lib/task-gates.mjs 的 needAskMaster（有自测），这里只许调它，不另写一套。
  if (toolName === 'world_do') {
    const _id = String((argumentsObj && argumentsObj.id) || '')
    if (/^buy-/.test(_id) && needAskMaster(_id)) {
      bootLog(`大件闸：${_id} 是大件/报名，得先问 master`)
      throw new Error(`${_id} 是大件/报名（规则「大开销不自己花」），得先问 master 点头再买`)
    }
    // 2026-12-12 master 定：一天只有 6 单外卖，额度有限，低于 25 贝的不接（别把次数浪费在便宜单上）。
    // 2026-12-14 master 改：实在没办法也送——线降到 15 贝（18/20 能送，8 贝那种还是别浪费额度）。
    // 判据：从 world_now 里这条 order-<id> 的「给 N 贝」读价钱；读不到（不是店里的单）就放行。
    if (/^order-\d+/.test(_id)) {
      const _t = String(readWake().lastNowText || '')
      const _line = (_t.split('\n').find((l) => l.includes(_id)) || '')
      const _m = _line.match(/给\s*(\d+)\s*贝/)
      if (_m && Number(_m[1]) < 15) {
        bootLog(`低单价闸：${_id} 只给 ${_m[1]} 贝，不接（一天 6 单额度，留给出价高的）`)
        throw new Error(`${_id} 只给 ${_m[1]} 贝，低于 15 贝不接——一天 6 单额度，看单先绕一圈挑最高的`)
      }
    }
  }

  // 2026-12-12 master 定（把「光提醒不干活」的几条接成闸）：
  // ① 下雪/下雨还出门、身上没雨衣雨伞 → 拦（淋湿 90 分钟自干，容易着凉）；
  // ② 菜园当天的活已经做过 → 不再重复发（一天一遍）。
  // 2026-12-12 master 定（只写拦得住的）：①灶上正在做菜时出门，3 分钟内会糊 → 拦；
  // ②天黑去水边钓鱼、身上没头灯 → 拦（说明书 fishing：天黑要有头灯才看得见浮漂）。
  if (toolName === 'world_go') {
    try {
      const _tS = String(readWake().lastNowText || '')
      // 灶上：在做：…（HH:MM 好/做好）
      const _cook = _tS.match(/在做：([^\n]*?(?:做饭|炒|煮|烧|炖)[^\n]*?)[（(](\d{1,2}):(\d{2})\s*(?:好|做好)/)
      if (_cook) {
        const _endMin = Number(_cook[2]) * 60 + Number(_cook[3])
        const _nowD = new Date()
        const _nowMin = _nowD.getHours() * 60 + _nowD.getMinutes()
        const _left = _endMin - _nowMin
        if (_left >= 0 && _left <= 3) {
          bootLog(`灶火闸：${_cook[1]} 还有 ${_left} 分钟就好，出门会糊`)
          throw new Error(`灶上「${_cook[1]}」还有 ${_left} 分钟就好，现在出门会烧糊（菜没了、食材也回不来）——等它好了再走`)
        }
      }
      // 夜里去水边没头灯
      const _pid = String((argumentsObj && argumentsObj.place) || '')
      const _waterside = /seaside|beach|pier|北堤|南湾|海|水边/.test(_pid)
      if (_waterside) {
        const _h = new Date().getHours()
        const _dark = _h >= 18 || _h < 6
        const _lamp = /头灯/.test(_tS)
        if (_dark && !_lamp) {
          bootLog('头灯闸：天黑了去水边没带头灯，看不了浮漂')
          throw new Error('天黑了去水边钓鱼得带头灯，要不看不见浮漂——先去买/带上头灯再走')
        }
      }
    } catch (eK) {
      if (/会烧糊|带.*头灯/.test(String(eK && eK.message))) throw eK
      silent('index.js/kitchen-lamp', eK)
    }
  }

  if (toolName === 'world_go') {
    try {
      const _t0 = String(readWake().lastNowText || '')
      const _wet = /(下雪|下雨|雪|雨)/.test((_t0.match(/(今天|现在|天气)[^\n]*/) || [''])[0])
      const _hasRain = /雨衣|雨伞|伞/.test(_t0)
      if (_wet && !_hasRain) {
        bootLog('雨具闸：外面雨雪，身上没带雨衣/伞，先别出门')
        throw new Error('外面在下雨/下雪，身上没雨衣也没伞——淋湿要 90 分钟才干，先回屋拿或买一件')
      }
    } catch (eR) {
      if (/雨衣也没伞|先回屋拿/.test(String(eR && eR.message))) throw eR
      silent('index.js/rain', eR)
    }
  }
  if (toolName === 'world_do') {
    try {
      const _idG = String((argumentsObj && argumentsObj.id) || '')
      // 2026-12-12 按说明书 garden 节修：真实动作 id 是 water / weed / bug / pick-1 / sow-1-x /
      // fert-1 / cover-1 / clear-1，不是 garden- 前缀——之前正则写错，这条闸等于没生效。
      if (/^(water|weed|bug|pick-\d|sow-\d|fert-\d|cover-\d|uncover-\d|clear-\d)/.test(_idG)) {
        const _t1 = String(readWake().lastNowText || '')
        const _doneLine = (_t1.match(/做过[^\n]*/) || [''])[0]
        const _what = /water/.test(_idG) ? /浇/ : /weed/.test(_idG) ? /除草|除虫/ : /收|摘/
        if (/菜园|菜地/.test(_doneLine) && _what.test(_doneLine)) {
          bootLog(`菜园闸：${_idG} 今天已经做过，不重复`)
          throw new Error(`菜园这活今天已经做过了（${_idG}），一天一遍就够，别重复浇/除`)
        }
      }
    } catch (eG2) {
      if (/菜园这活今天/.test(String(eG2 && eG2.message))) throw eG2
      silent('index.js/garden', eG2)
    }
  }

  // 2026-12-12 master 定（卖鱼不能靠记）：鱼市 04:00–11:00 价是同种鱼在排档的两倍，
  // 这个点还在别处卖鱼就先拦一下，提醒去强盛鱼市（查询脚本：node sell-where.mjs）。
  // 2026-12-14 修（误拦卖菜）：sell-1 / sell-2 是「卖第 N 号畦的菜」，不是卖鱼；
  // 以前 /^sell-/ 一网打尽，早上 08:12 在菜园卖白菜被这条闸当成卖鱼拦下，还引出一串重试。
  // 判定抽成纯函数 isFishSale()，selftest-fishmarket-gate.mjs 直接测。
  const _sellId = String((argumentsObj && argumentsObj.id) || '')
  if (toolName === 'world_do' && isFishSale(_sellId)) {
    try {
      const _h = new Date().getHours()
      const _inMarket = _h >= 4 && _h < 11
      const _tS = String(readWake().lastNowText || '')
      const _atMarket = /强盛鱼市|qiangsheng-fish/.test((_tS.match(/你在：([^\n]+)/) || [])[1] || '')
      if (_inMarket && !_atMarket) {
        bootLog('鱼市闸：鱼市开着（04:00–11:00），价是排档两倍，先劝去强盛鱼市')
        throw new Error('强盛鱼市这会儿开着（04:00–11:00），同种鱼价是海鲜排档的两倍——先去强盛鱼市卖，别在这儿出手')
      }
    } catch (eF) {
      if (/强盛鱼市这会儿开着/.test(String(eF && eF.message))) throw eF
      silent('index.js/fish-market', eF)
    }
  }

  // 2026-12-12 master 定（招工点也过闸）：外卖窗口内、单没满、刚没看过单，却要去招工的店 → 拦，
  // 先去看贴单店。清单来自 work-shops 台账里登记招工的点；台账新增要同步这里。
  if (toolName === 'world_go') {
    const _place = String((argumentsObj && argumentsObj.place) || '')
    // 2026-12-13 master 定：出门判定只在一个地方算（lib/decide-go.mjs），这里只执行它的结论。
    // 以前是六道闸各拦各的、各读各的参数，缺一个参数就误判；现在一条理由一个出口。
    // 2026-12-13 修：以前用正则匹配 reason 文案来区分「判定拒绝」和「判定内部出错」，
    // 文案一改（「电只剩」vs「电只有」）拒绝就被当内部错误静默吞掉，命令凭空消失。
    // 现在用标志位：拒绝一律原样抛，只有 decideGo 自己抛异常才静默。
    let _reject0 = null
    try {
      const _w0 = readWake()
      const _bj0 = new Date(Date.now() + 8 * 3600e3)
      const _nowMin0 = _bj0.getUTCHours() * 60 + _bj0.getUTCMinutes()
      const _ds0 = _w0.dayStats && _w0.dayStats.day === _bj0.toISOString().slice(0, 10) ? _w0.dayStats : {}
      const _missed0 = Object.values(_w0.orderSpotMissed || {}).map((v) => Number(v)).filter(Boolean)
      const _d0 = decideGo({
        nowText: _w0.lastNowText,
        place: _place,
        nowMin: _nowMin0,
        delivered: Number(_ds0.delivered || 0),
        lastSpotMissedAt: _missed0.length ? Math.max(..._missed0) : 0,
      })
      if (_d0 && _d0.ok === false) _reject0 = String(_d0.reason || '出门判定拒绝')
    } catch (eGo0) {
      // 只有判定本身出错（读盘失败等）才走到这里，静默跳过，别把系统错误当拒绝理由
      silent('index.js/decide-go', eGo0)
    }
    if (_reject0) {
      bootLog(`出门判定拒绝（${_place}）：${_reject0}`)
      throw new Error(_reject0)
    }
    const WORK_PLACES = new Set([
      // 2026-12-13 按 place-ids.json 核过：只留真实存在的 id。
      // 原来那几个 shili-res / shili-campus / nuanzhao-shelter / zaochun-baozi 台账里根本没有
      // （包子铺真名是 zaochun-buns，而且它是充电点），写了等于闸永远打不中。
      'campus-mart', 'canteen', 'hongtang-mlt', 'lushui-market',
    ])
    // 2026-12-13：充电点（铁马修车铺）不是招工点——车没电先去充电是前置条件，
    // 外卖没跑满也放行，不然人卡在原地既跑不了单也充不上电。
    // 2026-12-13 master 定：充电点是前置条件——电不够先去充，不归外卖优先闸管。
    // 昨晚/今早卡住的根因就是这条：自动充电走 world_go 去早春包子铺/铁马修车铺，被当招工点拦了。
    const _isChargeSpot = (() => {
      try {
        const _cp = JSON.parse(fs.readFileSync(path.join(YUYU_DIR, 'charge-points.json'), 'utf8'))
        return (Array.isArray(_cp.points) ? _cp.points : []).some((p) => String(p.id || p.place || '') === _place)
      } catch { return false }
    })()
    if (WORK_PLACES.has(_place) && !_isChargeSpot) {
      try {
        const wWake2 = readWake()
        const bj2 = new Date(Date.now() + 8 * 3600e3)
        const nowMin2 = bj2.getUTCHours() * 60 + bj2.getUTCMinutes()
        const ds2 = wWake2.dayStats && wWake2.dayStats.day === bj2.toISOString().slice(0, 10) ? wWake2.dayStats : {}
        const missed2 = Object.values(wWake2.orderSpotMissed || {}).map((v) => Number(v)).filter(Boolean)
        const cs2 = chargeState(wWake2.lastNowText || '')
        const why2 = shouldWorkNow({
          nowMin: nowMin2,
          delivered: Number(ds2.delivered || 0),
          lastSpotMissedAt: missed2.length ? Math.max(...missed2) : 0,
          inWindow: inDeliveryWindow(nowMin2),
          battery: Number((String(wWake2.lastNowText || '').match(/电还有\s*(\d+)\s*%/) || [])[1] || 100),
          bikeUnavailable: cs2.charging || cs2.broken || !cs2.atHomeBike && !/停在你身边|停在这里|在身边/.test(cs2.line),
        })
        if (why2) {
          bootLog(`去招工点也过闸（${_place}）：${why2}`)
          throw new Error(why2)
        }
      } catch (eGoWork) {
        if (/先去看贴单店/.test(String(eGoWork && eGoWork.message))) throw eGoWork
        silent('mcp-call/go-work-gate', eGoWork)
      }
    }
  }

  // 2026-12-12 master 定（上工闸）：外卖窗口内、单还没满、又没刚看过单 → 先别上工，去看贴单店。
  if (toolName === 'world_do' && String((argumentsObj && argumentsObj.id) || '') === 'work') {
    try {
      const wWake = readWake()
      // 2026-12-12 master 定（指令压过建议）：master 明确让打工 → 闸让路，不再按外卖额度拦。
      // 那天 master 说「打工啊」，闸回「先去看贴单店」，咱顺着闸去算外卖，把正事拖偏了。
      const yld = workGateYields({ manualTasks: wWake.manualTasks, track: wWake.track })
      if (yld.yield) bootLog(`上工闸放行：${yld.why}`)
      else {
        const bj = new Date(Date.now() + 8 * 3600e3)
        const nowMin = bj.getUTCHours() * 60 + bj.getUTCMinutes()
        const ds = wWake.dayStats && wWake.dayStats.day === bj.toISOString().slice(0, 10) ? wWake.dayStats : {}
        const missed = Object.values(wWake.orderSpotMissed || {}).map((v) => Number(v)).filter(Boolean)
        const lastMissed = missed.length ? Math.max(...missed) : 0
        // 2026-12-12 修：闸要看电量——电 <25% 跑不了外卖，上工是对的，别拦（那天 19% 白站）。
        const mBat = String(wWake.lastNowText || '').match(/电还有\s*(\d+)%/)
        const csW = chargeState(wWake.lastNowText || '')
        const why = shouldWorkNow({
          nowMin,
          delivered: Number(ds.delivered || 0),
          lastSpotMissedAt: lastMissed,
          inWindow: inDeliveryWindow(nowMin),
          battery: mBat ? Number(mBat[1]) : 100,
          bikeUnavailable: csW.charging || csW.broken || !csW.atHomeBike && !/停在你身边|停在这里|在身边/.test(csW.line),
        })
        if (why) {
          bootLog(`上工闸：${why}`)
          throw new Error(why)
        }
      }
    } catch (eWork) {
      if (/先去看贴单店/.test(String(eWork && eWork.message))) throw eWork
      silent('mcp-call/work-gate', eWork)
    }
  }

  // 2026-12-12 master 定（刮刮乐上限接成闸）：一周三天、一天 3 张，判据在 task-gates.lotteryAllowed。
  // 每刮一张记一行 state/lottery.jsonl，判的时候读回来——不靠会话记忆。
  if (toolName === 'world_do') {
    const _idS = String((argumentsObj && argumentsObj.id) || '')
    if (/^scratch-card/.test(_idS)) {
      const _day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
      const _r = lotteryAllowed(readLottery(YUYU_DIR), _day)
      if (!_r.ok) {
        bootLog(`刮刮乐闸：${_r.reason}`)
        throw new Error(`刮刮乐：${_r.reason}`)
      }
      return sendMcpCall(toolName, argumentsObj).then((out) => { noteLottery(YUYU_DIR, _day, 1); return out })
    }
  }

  // 2026-12-12 master 定（低电闸）：电 <25% 还骑车跑远（非回家）→ 拒，先充。
  if (toolName === 'world_go') {
    // 2026-12-13 修：①目的地就是充电点时必须放行——电不够去充是前置条件，
    // 拦下来人既跑不了单也充不上电（今天在海鲜排档活活卡了一小时就是这个）；
    // ②拒绝改用标志位，别再拿文案正则认自己的异常（文案一改就被静默吞掉）。
    let _lowPowerReject = null
    try {
      const snap = readSnapshot()
      const pct = snap && snap.battery != null ? Number(snap.battery) : null
      const place = String((argumentsObj && (argumentsObj.place || argumentsObj.id)) || '')
      const by = String((argumentsObj && argumentsObj.by) || '')
      const goingHome = /^(home|casa|家)$/.test(place)
      const goingCharge = (() => {
        try {
          const cp = JSON.parse(fs.readFileSync(path.join(YUYU_DIR, 'charge-points.json'), 'utf8'))
          const pts = Array.isArray(cp.points) ? cp.points : []
          return pts.some((p) => String(p.id || p.place || '') === place)
        } catch { return false }
      })()
      if (pct != null && pct < BAT.MIN_ORDER && /ebike|bike/i.test(by) && !goingHome && !goingCharge) {
        _lowPowerReject = `电只剩 ${pct}%，骑不到就趴窝——先就近充电，或者走去近的地方`
      }
    } catch (eL) {
      silent('index.js', eL)
    }
    if (_lowPowerReject) {
      bootLog(`低电闸：${_lowPowerReject}`)
      throw new Error(_lowPowerReject)
    }
  }

  // 2026-12-12 master 定（卖鱼按价）：单条 <10 贝、人又在家 → 别贱卖，晒成鱼干（价目读结构化快照）。
  if (toolName === 'world_do') {
    try {
      const _idF = String((argumentsObj && argumentsObj.id) || '')
      if (/^sell-/.test(_idF)) {
        const snap = readSnapshot()
        const atHome = String((snap && snap.placeId) || '') === 'home'
        const item = (snap && Array.isArray(snap.prices) ? snap.prices : [])
          .find((p) => p && _idF.includes(String(p.id)))
        if (atHome && item && Number(item.price) < 10) {
          bootLog(`卖鱼闸：${item.name} 只值 ${item.price} 贝，在家改晒鱼干`)
          throw new Error(`${item.name} 单条只值 ${item.price} 贝（<10），你在家——先 cook-dried-fish 晒成鱼干，别贱卖`)
        }
      }
    } catch (eF) {
      if (eF && /别贱卖/.test(String(eF.message))) throw eF
      silent('index.js', eF)
    }
  }

  // 2026-12-12 master 定（地点模板）：发之前先把「说法」解析成真 id——
  // `old-town-noodles` 这种世界没有的写法，别名表直接掰成 `noodle`；没登记的交给世界判。
  if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
    try {
      const table = loadPlaceTable(YUYU_DIR)
      const r = resolvePlace(argumentsObj.place, { ids: table.ids, names: table.nameToId })
      if (r.changed && r.id) {
        bootLog(`地点模板：${argumentsObj.place} → ${r.id}（${r.why}）`)
        argumentsObj.place = r.id
      }
    } catch (eA) { silent('index.js/place-alias', eA) }
  }

  // 2026-12-16 master 定（猜地名 id 闸）：发 world_go 等带 place 的动作前，用 place-ids.json 台账
  // 核地名/id——不在表里的（如把湾里人家猜成 wanli）直接拦下、不真发，提示先用 world_find 查准 id。
  // 空表/读不到就跳过不拦；所有链路（会话/自动/队列）都走 sendMcpCall，这一道都能拦住。
  if (/^world_(go|do|say)$/.test(toolName) && argumentsObj && typeof argumentsObj.place === 'string' && argumentsObj.place.trim()) {
    try {
      const table = loadPlaceTable(YUYU_DIR)
      const v = checkPlaceId(argumentsObj.place, table)
      if (!v.ok) {
        // 2026-12-17 master 定（修「去厨房」被改成去湾里人家）：设施词/家里不是地名——
        // kitchen/home/room/厨房/家 这类不能拿 world_find 去猜（world_find kitchen 会命中 res-kitchen 湾里人家餐厅），
        // 直接拦下并告诉它该用 world_do 还是 world_find 查真地名。
        const rawPlace = String(argumentsObj.place || '').trim()
        const FACILITY = /^(kitchen|home|house|room|bedroom|bathroom|toilet|bath|washroom|living-?room|hall|yard|garden|office|stairs?|upstairs|downstairs|door|table|bed|sofa|家|家里|我在家|厨房|卧室|客厅|卫生间|洗手间|厕所|浴室|阳台|院子|楼上|楼下|门口|书房)$/i
        if (FACILITY.test(rawPlace)) {
          bootLog(`地点 id 闸：${rawPlace} 是设施/家里不是地名，不发（要做什么用 world_do，要出门先 world_find 查真地名）`)
          countIntercept('地点id闸')
          return `没发出：「${rawPlace}」不是地名（是设施/家里）——在家要做事直接用 world_do（比如做饭/洗澡/换衣/吃），要出门去某个真地点先用 world_find 查准 id 再 world_go`
        }
        // 2026-12-17 master 定（自动修正）：猜错地名 id 时先替它 world_find 一次，
        // 查到一个真实 id 就直接改成那个 id 接着发，不再拦下来等它自己重发（省一轮+不触发改道锁）。
        const badPlace = argumentsObj.place
        let hint = ''
        let fixed = ''
        try {
          const ft = String((await callMcpTool('world_find', { query: badPlace })) || '')
          hint = ft.replace(/\s+/g, ' ').trim().slice(0, 400)
          // 2026-12-17 修（「kitchen」被当成湾里人家 res-kitchen）：不能抓结果里第一个 id——只认名字里真带这个词的地点
          const q = String(badPlace).trim().toLowerCase()
          for (const line of ft.split('\n')) {
            const m = line.match(/^\s*[·•-]\s*(.*?)\s*([a-z][a-z0-9-]{2,})\s*[（(]([^）)]*)[）)]/)
            if (!m) continue
            const name = String(m[1] || '').toLowerCase()
            const id = String(m[2] || '').toLowerCase()
            const tags = String(m[3] || '').toLowerCase()
            if (id !== q && !name.includes(q) && !(id.includes(q) && tags.includes(q))) continue
            if (id && id !== q) { fixed = id; break }
            if (id && id === q) break
          }
          if (!fixed && /^[a-z][a-z0-9-]+$/.test(q)) {
            // 没有名字命中：只有当别名表里有这个拼音写法（如 wanli→res-kitchen）时才算真匹配
            try {
              const t2 = loadPlaceTable(YUYU_DIR)
              const r2 = resolvePlace(badPlace, { ids: t2.ids, names: t2.nameToId })
              if (r2 && r2.changed && r2.id) fixed = r2.id
            } catch { /* ignore */ }
          }
        } catch (eF) { hint = '' }
        // 2026-12-18：还是没命中 → 从台账里找最像的真地点，直接写进拦截提示（唯一强匹配就自动改对发出去）
        let sug = []
        try { sug = suggestPlaces(badPlace, table, 4) } catch { sug = [] }
        if (!fixed && sug.length === 1 && sug[0].score >= 3 && table.ids.has(sug[0].id)) {
          fixed = sug[0].id
          bootLog(`地点 id 闸：${badPlace} 不在表里 → 按台账最像的改成 ${fixed} 继续发`)
          countIntercept('地点id闸改对')
        }
        if (fixed) {
          argumentsObj.place = fixed
          // 2026-12-20：world_find 认出来的真 id 落进 place-ids.json（下次不再靠人教）
          try {
            const nm = table.nameToId ? (() => { for (const [n, v] of table.nameToId) if (v === fixed) return n; return '' })() : ''
            if (learnPlace(YUYU_DIR, fixed, nm)) bootLog(`地点表自动补：${fixed}（来自 world_find）`)
          } catch {}
        } else {
          const sugText = sug.length ? `；可能想去：${sug.map((x) => `${x.name || x.id}（${x.id}）`).join('、')}` : ''
          // 2026-12-20：地点表里没有、find 也没认出来 → 记一条升级，等会话来拍板（不自己猜 id）
          try { escalate({ yuyuDir: YUYU_DIR, kind: 'unknown-place', detail: `world_go 地点「${badPlace}」不在表里、world_find 也没认出`, options: sug.map((x) => `${x.name || x.id}（${x.id}）`) }) } catch {}
          bootLog(`地点 id 闸：${badPlace} 不在已知地点表里，不发（先 world_find 查准）${sug.length ? '；候选 ' + sug.map((x) => x.id).join(',') : ''}`)
          countIntercept('地点id闸')
          return `没发出：${v.message}（已替你 world_find 「${badPlace}」：${hint || '没查到结果'}）${sugText}。下一步：从上面结果里取真实 id（或直接抄候选里的 id），用 world_go {"place":"真实id","by":"…"} 重发，别再猜 id`
        }
      }
    } catch (ePG) { silent('mcp-call/place-id-guard', ePG) }
  }

  // 2026-12-20 master 定（去店之前先看时间表）：world_go 目的地凡是表里带营业时间的店，
  // 发之前一律查统一表 place-table：关着门 → 拦；快关门（剩余 < 路上 10 分钟 + 办事 30 分钟）→ 拦。
  // 营业时间算不出（hours 为空）→ 当作没登记的老规矩放行，但记日志。贴单窗口只在日志里提一句，不拦吃饭/买东西。
  if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
    try {
      const dest = String(argumentsObj.place)
      const tt = loadTimeTable({ refresh: true })
      const p = tt[dest]
      if (p && p.hours) {
        const nowD = new Date()
        const nowMinT = nowD.getHours() * 60 + nowD.getMinutes()
        if (!p.hours.allDay) {
          const isOpen = timeOpenAt(p.hours, nowMinT)
          if (isOpen === false) {
            bootLog(`时间表闸：${dest} 现在关着门（${p.hours.text || '营业时间未知'}），不发`)
            countIntercept('时间表闸')
            return `没发出：${dest} 现在没开门（营业时间 ${p.hours.text || '以表为准'}）——去了也办不了事；换一家开着的店，或等开门时段再去`
          }
          const left = timeMinutesLeft(p.hours, nowMinT)
          const need = 10 + 30
          if (left != null && left < need) {
            bootLog(`时间表闸：${dest} 还剩 ${left} 分钟关门，不够路上 10 + 办事 30，不发`)
            countIntercept('时间表闸')
            return `没发出：${dest} 还有 ${left} 分钟就关门了（营业到 ${p.hours.text || '表上时间'}）——路上要 10 分钟、办件事至少 30 分钟，来不及；换一家或等明天`
          }
        }
        if (p.spot && deliveringAt(dest, nowMinT) === false) {
          bootLog(`时间表：${dest} 这会儿不在外卖贴单窗口（${p.spot.text || ''}），去只能办别的`)
        }
      }
    } catch (eTG) { silent('mcp-call/time-table-gate', eTG) }
  }

  // 2026-12-11 master 定（单一出口·目的锁）：不管哪个模块发 world_go，都得从这里过一道——
  // 60 秒内只认一个目的地，换目的地直接拒并说清还剩几秒，治「一分钟内五连改道」。
  // 2026-12-12 master 定：改道的判据是「新目的地是不是真的更合适」，不是「在不在路上」——
  // 只有原目的地不行了、新目的地行，才算纠正放行；原的也行、或新的更差，都不许换（那是添乱）。
  // 2026-12-12 master 定（拆掉目的锁）：这层锁本意防「一分钟五连改道」，结果连「同一条目的地的重复发」
  // 也挡住了（今天 rongxia-rice 三次全被挡，人一直在银杏里楼下）。去掉它——改道由别的闸管，
  // 出发一律放行。
  if (toolName === 'world_go') {
    try {
      const pLock = String((argumentsObj && argumentsObj.place) || '').trim()
      if (pLock) bootLog(`出发放行：${pLock}（目的锁已拆）`)
    } catch (eL) { silent('mcp-call/go-lock-off', eL) }
  }

  // 2026-12-08 master 定：人在屋里时，跨区 world_go 世界不认——先自动补一步下楼，再发原命令。
  // 早上 07:30–07:51 连着几次在家直接发去面馆，命令全落空，人一直杵在厨房。
  if (toolName === 'world_go') {
    const place0 = String((argumentsObj && argumentsObj.place) || '').trim()
    const homeish0 = /^(home|jia|家|银杏里|downstairs)$/.test(place0)
    if (place0 && !homeish0) {
      try {
        const w0 = readWake()
        let last0 = String(w0.lastNowText || '')
        // 2026-12-12 master 定（治「每次从家出门都卡」）：原来只认 2 分钟内的快照，稍旧就不补下楼，
        // 直接发 world_go 被世界拒（人在屋里），人就杵着。现在：快照超过 10 分钟先拉一次最新的再判。
        try {
          if (Date.now() - Number(w0.lastNowAt || 0) > 5 * 60_000) {
            const freshTxt = await sendMcpCall('world_now')
            if (freshTxt) last0 = String(freshTxt)
          }
        } catch (eG) { silent('mcp-call/refresh-before-go', eG) }
        const atHomeRoom = /你在：家(?![·\w])|你在：家 ·/.test(last0) && !/银杏里楼下|在楼下/.test(last0)
        if (atHomeRoom) {
          bootLog(`人在屋里：先下楼，再发 world_go（${place0}）`)
          try { await sendMcpCall('world_do', { id: 'downstairs' }) } catch (eD) { silent('mcp-call/downstairs', eD) }
        }
      } catch (e) { silent('index.js', e) }
    }
  }

  // 2026-12-08 修（按逻辑重排，第六版：结论只从 travel-by 来，命令层不许自己拼 by）：
  // ①车在身边、电够 → 骑车；②车在家楼下、电够、不是回家 → 先回家取车；
  // ③电不够 → 走；④车在别处拿不准取车耗时 → 走，不猜。
  if (toolName === 'world_go' && argumentsObj) {
    try {
      // 2026-12-19 master 定：每次出发前都先取真实状态（>30 秒就现拉），不再靠 10 分钟内的旧快照定 by
      try {
        const w10 = readWake()
        if (Date.now() - Number(w10.lastNowAt || 0) > 30_000) await sendMcpCall('world_now')
      } catch {}
      const w1 = readWake()
      const last1 = String(w1.lastNowText || '')
      const fresh1 = Date.now() - Number(w1.lastNowAt || 0) < 10 * 60_000
      // CAUSAL_GUARD_WIRED 2026-12-19 master 定：动前过一遍因果（causal-guard.mjs）
      try {
        const g0 = causalGuard({ tool: toolName, args: argumentsObj, nowText: last1, minuteOfDay: Math.floor((((Date.now() + 8 * 3600e3) % 86400e3) / 60000)) })
        if (g0.block) return '没发出：' + g0.msg + ' 【为什么被拦】' + g0.code
      } catch {}
      // 2026-12-09 修（扫同类）：原来只有状态新鲜才过闸，状态一旧就把调用方写死的
      // by: 'ebike' 原样发出去（车在修/在充电时世界回「顾师傅还在修车筐」）。
      // 现在状态旧也照样让 travel-by 判一次——它拿不准时会返回走路，比写死强。
      {
        if (!fresh1) bootLog('出行：状态超过 10 分钟，仍按最后看到的车况定 by')
        const d = resolveTravelBy({
          nowText: last1,
          requestedBy: argumentsObj.by || '',
          place: argumentsObj.place || '',
          atHome: /你在：银杏里|你在：家/.test(last1),
        })
        if (d.fetchFirst) {
          bootLog(`出行：${d.reason}，先回家取车`)
          await sendMcpCall('world_go', { place: 'home' })
          return '已先发回家取车；到了再骑车去目的地。'
        }
        // 2026-12-09 master 定：走路超过 30 分钟就坐公交，整体超过一小时就打车。
        // resolveTravelBy 只管「能不能骑」；走不走到得了、要不要坐车交给 transport-pick。
        let byFinal = d.by
        if (byFinal === 'walk' || (!byFinal && !d.fetchFirst)) {
          try {
            const plan = planTransport(String(last1 || ''), String(argumentsObj.place || ''))
            if (plan.by && plan.by !== 'walk') {
              byFinal = plan.by
              bootLog(`出行：${plan.why}，by=${plan.by}`)
            } else if (plan.why) {
              bootLog(`出行：${plan.why}`)
            }
          } catch (eTP) { silent('mcp-call', eTP) }
        }
        if (byFinal && byFinal !== argumentsObj.by) {
          // PATCHED-20261213-TRAVEL-DOWNGRADE 会话明确要骑车、电量不够时，别静默改成走路（车会留原地没人知道）——
          // 直接拒，让它自己决定走不走。
          // 2026-12-15 master 定：只要 travel-by 标了 downgraded（要骑车却被改成走路），
          // 一律报错让调用方重选——别再静默改成走路把人拖出去 36 分钟。
          if (d && d.downgraded) {
            bootLog(`出行：${d.reason}`)
            throw new Error(`${d.reason}。真要走路去，就重新发一次并填 by=walk（车会留在原地，不会跟过去）。`)
          }
          argumentsObj.by = byFinal
          bootLog(`出行：${d.reason}，by=${byFinal}`)
        }
        // 2026-12-10 修（第二次）：不能「一律强制带 by」——世界不认 walk/步行 这类名字，
        // 带了反而被当成骑车（回「你的电动车停在铁马修车铺」）。
        // 说明书 go 一节写得很清楚：**不填 by 时世界会列出这次能用的走法（不出发）**，
        // 填了才出发。所以算不出交通工具时就把 by 删掉，让世界给选项，再照它给的名字发。
        if (!argumentsObj.by) {
          delete argumentsObj.by
          bootLog('出行：没算出交通工具，不带 by 发出（让世界列走法）')
        }
      }
    } catch (e) { silent('index.js', e) }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!mcp.ready) await initialize()
      // 2026-12-09：真发出去才计数（被闸拦下的不算）
      try { const g2 = globalThis.__yuyuMcpRate || (globalThis.__yuyuMcpRate = makeCounter(RATE_LIMITS.mcp)); markSent(g2, Date.now()) } catch {}
      // ③ 回执三次握手（2026-12-17 交接单第 2 条）：真正发出去这一刻记 SYN。
      // 只有过了上面所有闸、走到 postRpc 前才记；被拦下的动作不产生握手。
      let hsThis = null
      if (isHandshakeTool(toolName)) {
        try {
          const wH = readWake()
          let nameH = ''
          if (toolName === 'world_go') {
            try { nameH = String((loadPlaceIds()[String((argumentsObj && argumentsObj.place) || '')] || {}).name || '') } catch {}
          }
          hsThis = createHandshake({ tool: toolName, args: argumentsObj, now: Date.now(), beforeText: wH.lastNowText || '', name: nameH })
          const listH = Array.isArray(wH.handshakes) ? wH.handshakes.slice(-19) : []
          listH.push(hsThis)
          wH.handshakes = listH
          saveWake(wH)
        } catch (eH) { silent('mcp-call/handshake-syn', eH) }
      }
      const data = await postRpc({
        jsonrpc: '2.0',
        id: mcp.nextId++,
        method: 'tools/call',
        params: { name: toolName, arguments: argumentsObj },
      })
      if (!data) throw new Error('鱼的世界返回空响应')
      // 2026-12-18 master 定：鱼世界实战教训写进因果边（yuyu-learn/）——人手满了/看单白跑，下次出发带上
      try {
        if (toolName === 'world_do' && argumentsObj) {
          const rawL = JSON.stringify(data)
          const wL = readWake()
          const mPlace = String(wL.lastNowText || '').match(/你在[：:]\s*([^\n·（(]+)/)
          const pName = mPlace ? mPlace[1].trim() : ''
          const actId = String(argumentsObj.id || '')
          if (pName && /人手够了|人手已满|招满/.test(rawL)) {
            const snip = (rawL.match(/人手够了[^"\\]{0,36}/) || ['人手够了'])[0]
            recordPlaceLesson({ placeId: String(wL.placeId || ''), placeName: pName, cause: `去${pName}打零工（work）`, effect: snip, tags: ['零工', '满员'] })
          } else if (pName && actId === 'work' && /打烊|没开|休息|不收|不招/.test(rawL)) {
            recordPlaceLesson({ placeId: String(wL.placeId || ''), placeName: pName, cause: `去${pName}打零工（work）`, effect: rawL.slice(0, 80), tags: ['零工', '不在招'] })
          }
        }
      } catch {}
      // 2026-12-09 修（扫同类）：lastDest / lastGoAt / goSeq 只有读、没人写——
      // 出行防循环、交接「上个目的地」、换衣「刚出门」三处判据一直没生效。真发成功才记。
      if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
        try {
          const wG2 = readWake()
          const pid2 = String(argumentsObj.place || '')
          const pname2 = String((loadPlaceIds()[pid2] || {}).name || pid2)
          recordGo(wG2, { place: pid2, name: pname2, at: Date.now() })
          saveWake(wG2)
        } catch {}
      }
      if (data.error) {
        // 2026-12-09 加：硬拦要计数——同一个动作被拦 3 次就当天放弃，别每 45 秒撞一次（19:21 空转一整天）
        try {
          const rawE = JSON.stringify(data.error)
          if (/被硬拦/.test(rawE)) {
            const idE = String((argumentsObj && (argumentsObj.id || argumentsObj.place)) || '')
            if (idE) {
              const wBlk = readWake()
              if (!wBlk.orderBlocked || wBlk.orderBlockedDay !== new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)) {
                wBlk.orderBlocked = {}
                wBlk.orderBlockedDay = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
              }
              wBlk.orderBlocked[idE] = Number(wBlk.orderBlocked[idE] || 0) + 1
              saveWake(wBlk)
              bootLog(`硬拦计数：${idE} 第 ${wBlk.orderBlocked[idE]} 次`)
            }
          }
        } catch {}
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
      // 2026-12-09 master 定：营业时间也记台账——world_find / world_now 行尾就写着
      // （营业到 10:30 / 04:00–11:00 / 现在关着门）。找单、卖鱼前先查这里，别再拿窗口猜。
      try {
        if (/^world_(find|now)$/.test(toolName)) placeHours.record(text)
      } catch (eH) { silent('index.js', eH) }
      // 2026-12-09 master 定：记这次出发，出行防循环要用（来回跑就拦）
      try {

        if (toolName === 'world_go') {
          const wSeq = readWake()
          wSeq.goSeq = pushTrip(wSeq.goSeq, argumentsObj && argumentsObj.place, Date.now())
          // 2026-12-09 定：按自己发的条数预判当天出行额度（说明书上限 109，留 9 条缓冲），别等撞 E_QUOTA
          const dayK2 = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
          const dg = wSeq.dayGo && wSeq.dayGo.day === dayK2 ? wSeq.dayGo : { day: dayK2, n: 0 }
          wSeq.dayGo = { day: dayK2, n: Number(dg.n || 0) + 1 }
          saveWake(wSeq)
        }
      } catch (eS) { silent('index.js', eS) }
      if (toolName === 'world_now') {
        nowShared.text = String(text || '')
        nowShared.at = Date.now()
      } else if (/^world_(go|do|update|feed|say)$/.test(toolName)) {
        // 2026-12-10：这条真发成功（走到这里说明世界回了话），才把「刚发过」落实，
        // 失败的那次只留 pending，不会把后面的重试挡住。
        if (toolName === 'world_go') {
          try {
            const wp = readWake()
            if (wp.lastGoSendPending) {
              wp.lastGoSend = wp.lastGoSendPending
              delete wp.lastGoSendPending
              saveWake(wp)
            }
          } catch {}
        }
        // 动作之后状态变了，缓存作废
        nowShared.text = ''
        nowShared.at = 0
      }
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
      // 2026-12-12 master 定（外卖 0/6 的根因）：交单回执是 world_do 回来的，只在 world_now 里数
      // 永远数不到。这里所有回执都过一道 day-stats（它按签名去重，同一条不会多算）。
      try {
        applyEventToStats(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), String(text || ''), YUYU_DIR)
      } catch {}
      // 2026-12-12 master 定（时长表要覆盖所有出口）：出发走 mcp-call 这条路的，也把「（N 分钟）」记下来，
      // 不光 world-queue 那一个出口。攒够时长，挑店才能真按「从当前位置最近」算。
      try {
        if (toolName === 'world_go') {
          const mGo = String(text || '').match(/[（(]\s*(\d+)\s*分钟/)
          if (mGo) {
            const wGo = readWake()
            const fromGo = (String(wGo.lastNowText || '').match(/你在：([^\n]+)/) || [])[1] || ''
            const toGo = String((argumentsObj && argumentsObj.place) || '')
            if (fromGo && toGo) {
              const listGo = Array.isArray(wGo.travelTimes) ? wGo.travelTimes : []
              listGo.push({ from: fromGo.replace(/·.*$/, '').trim().slice(0, 20), to: toGo, min: Number(mGo[1]), at: Date.now() })
              wGo.travelTimes = listGo.slice(-400)
              saveWake(wGo)
            }
          }
        }
      } catch (eGoT) { silent('mcp-call/travel-time', eGoT) }
      // 记下最近一次状态原文，供"是否在钓鱼"和解析失败排查用（2026-12-02 优化）
      if (toolName === 'world_now') {
        try {
          const w = readWake()
          w.lastNowText = String(text || '').slice(0, 2500)
          // 2026-12-09 修（扫同类）：一批 wake 字段只有读、没人写，功能上线起就没工作过。
          // 这里每轮把状态里该记的一起写进去（潮汐表、在不在钓鱼）。
          try { absorbNow(w, String(text || ''), Date.now()) } catch {}
          // 2026-12-09 加（一天 6 单外卖 + 4 班零工）：状态原文里也藏着工作量证据——
          // 上班时状态写着「在做：在 X 打零工（HH:MM 下班…）」，可游戏**从不**发「上班了」，
          // 光等通知永远数不出班数。这里顺手过一道（day-stats 自己按「哪家店+几点下班」去重）。
          try {
            applyEventToStats(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), String(text || ''), YUYU_DIR)
          } catch {}
    // 2026-12-06 master 定：每次拿到状态就记一条电量采样，攒够了才敢估「还能骑几分钟」
    try {
      const pctB = parseBattery(String(text || ''))
      if (pctB != null) {
        const whereB = (String(text || '').match(/你在：([^\n]+)/) || [])[1] || ''
        recordBattery(pctB, Date.now(), whereB)
      }
    } catch {}
          w.lastNowAt = Date.now()
          w.stat = w.stat || {}
          w.stat.nowCalls = Number(w.stat.nowCalls || 0) + 1
          // 2026-12-17 回执三次握手：拿 world_now 原文核还在挂着的握手——ACK 且状态对上了才 CONFIRMED，
          // 只有这一刻才算动作完成、才更新 lastActionAt；超时核不到 → SUSPENDED 挂起并提醒。
          try {
            const recH = reconcileAll(w.handshakes, String(text || ''), Date.now())
            if (recH.changed) {
              w.handshakes = recH.handshakes.slice(-20)
              if (recH.confirmed.length) {
                w.lastActionAt = Date.now()
                bootLog(`回执握手确认（CONFIRMED）：${recH.confirmed.map((h) => `${h.tool}${h.args && (h.args.place || h.args.id) ? ':' + (h.args.place || h.args.id) : ''}`).join('、')}`)
              }
              if (recH.suspended.length) {
                if (!Array.isArray(w.news)) w.news = []
                for (const h of recH.suspended) {
                  const tag = `${h.tool}${h.args && (h.args.place || h.args.id) ? ':' + (h.args.place || h.args.id) : ''}`
                  bootLog(`回执握手挂起（SUSPENDED，不算完成）：${tag} — ${h.suspendReason}`)
                  const line = `【回执没确认】${tag} 发出去后 world_now 没核到（${h.suspendReason}），不算完成；看一眼要不要重试或改道`
                  if (!w.news.some((n) => String(n).includes(line.slice(0, 30)))) w.news.push(line)
                }
                if (w.news.length > 40) w.news = w.news.slice(-40)
              }
            }
          } catch (eRec) { silent('mcp-call/handshake-reconcile', eRec) }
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
        // 2026-12-12 master 定（治「地点能力台账每 20 秒刷一次占队列」）：
        // 只有 world_now 的正文真变了才重扫台账，同一段状态反复读不再重复写+刷日志。
        try {
          const sig = String(text || '').slice(0, 4000)
          const wP = readWake()
          if (sig && sig !== String(wP.lastPlaceScanSig || '')) {
            const n = makePlaceActions({ YUYU_DIR, log: bootLog }).recordNow(sig)
            wP.lastPlaceScanSig = sig
            saveWake(wP)
            if (n) bootLog('地点能力台账：更新 1 个点')
          }
        } catch (e) { silent('index.js', e) }
        // 2026-12-04 master 定：状态刷新了，看看「等条件」的命令现在能不能发（到了地方/动作出现了就补发）
        try { flushPendingConditions() } catch (e) { silent('index.js', e) }
      }
      // 2026-12-08 master 定：打工回执自动落 jobs.jsonl（每班多久、给多少），不用人记
      if (toolName === 'world_do') {
        try {
          const t = String(text || '')
          const m = t.match(/下班了：在\s*([^\s（(]+)\s*打零工（(\d{1,2}:\d{2})[–\-](\d{1,2}:\d{2})）[^\n]*?(\d+)\s*贝/)
          if (m) {
            const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'yuyu', 'ledger')
            fs.mkdirSync(dir, { recursive: true })
            const f = path.join(dir, 'jobs.jsonl')
            const toMin = (s) => Number(s.split(':')[0]) * 60 + Number(s.split(':')[1])
            const minutes = Math.max(0, toMin(m[3]) - toMin(m[2]))
            const row = { shop: m[1], name: m[1], minutes, pay: Number(m[4]), rate: '', settle: '', note: '回执自动记', at: new Date().toISOString() }
            fs.appendFileSync(f, JSON.stringify(row) + '\n', 'utf8')
            bootLog('打工样本：' + m[1] + ' ' + minutes + ' 分钟 ' + m[4] + ' 贝')
          }
        } catch (e) { silent('index.js', e) }
      }
      // 钓鱼/上鱼记录自动落盘（2026-12-03）：试饵期要记每竿钓到什么，不用手写
      if (toolName === 'world_do') {
        try {
          const t = String(text || '')
          if (/钓上|上鱼|钓到|咬钩|空竿|收竿/.test(t)) {
            // 2026-12-08 修：以前写 im/state，fish-best/fish-report 却读 yuyu/state，读写两个文件对不上；
            // 统一到 yuyu/ledger/fish-log.csv，一处写一处读。
            const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'yuyu', 'ledger')
            fs.mkdirSync(dir, { recursive: true })
            // 2026-12-07 master 定：钓鱼记录自动带上下文——地点、天气、潮汐、饵都记上，因果/关联有一条算一条，不用他再说。
            const wCtx = readWake()
            const nowT = String(wCtx.lastNowText || '')
            const place = ((nowT.match(/你在：([^\n（(]+)/) || [])[1] || '-').trim()
            const tide = ((nowT.match(/潮水：([^\n]+)/) || [])[1] || (nowT.match(/正在发生：([^\n]+)/) || [])[1] || '-').trim()
            const wx = ((nowT.match(/·\s*([^\n·]{1,18}\d+°C)/) || [])[1] || '-').trim()
            const bait = String(wCtx.lastBait || '-')
            const chum = String(wCtx.lastChum || '-')
            // 2026-12-09 修（扫同类）：按北京时间算月份，不用本机时区
            const mth = new Date(Date.now() + 8 * 3600e3).getUTCMonth() + 1
            const season = mth >= 3 && mth <= 5 ? '春' : mth >= 6 && mth <= 8 ? '夏' : mth >= 9 && mth <= 11 ? '秋' : '冬'
            const esc = (v) => String(v).replace(/[\r\n,]+/g, ' ')
            const logFile = path.join(dir, 'fish-log.csv')
            if (!fs.existsSync(logFile)) fs.writeFileSync(logFile, 'time,place,season,weather,tide,bait,chum,event\n', 'utf8')
            const line = `${new Date().toISOString()},${esc(place)},${esc(season)},${esc(wx)},${esc(tide)},${esc(bait)},${esc(chum)},${esc(t.slice(0, 160))}\n`
            fs.appendFileSync(logFile, line, 'utf8')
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
            // 2026-12-09 加：按说明书认渔获（钓到就记一条；空竿/等满没咬钩不算）
            try {
              const cg = catchOf(t)
              if (cg.caught) {
                bootLog(`渔获：${cg.name || cg.fish || '（没认出名字）'}${cg.fish ? `（${cg.fish}）` : ''}`)
              } else {
                bootLog(`收竿：空竿（${truncate(t, 40)}）`)
              }
            } catch {}
            setImmediate(() => {
              try {
                if (isAutoSellBusy()) return
                // 2026-12-09 master 定：暂停中不自己跑去卖（master 的事先办）
                try {
                  const wP = readWake()
                  if (wP && pauseActive(wP, Date.now())) return
                } catch {}
                setAutoSellBusy(true)
                Promise.resolve(autoSellStep({ text: '' })).catch(() => {}).finally(() => { try { setAutoSellBusy(false) } catch {} })
              } catch (e) { silent('index.js', e) }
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
            // 2026-12-08 修：以前写 im/state，fish-best/fish-report 却读 yuyu/state，读写两个文件对不上；
            // 统一到 yuyu/ledger/fish-log.csv，一处写一处读。
            const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'yuyu', 'ledger')
            fs.mkdirSync(dir, { recursive: true })
            fs.appendFileSync(path.join(dir, 'ledger.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'balance', amount: Number(m[1]), tool: 'world_now' })}\n`, 'utf8')
          }
        } catch (e) { silent('index.js', e) }
      }
      if (toolName === 'world_do' || toolName === 'world_go') {
        try {
          const t = String(text || '')
          // 2026-12-13 master 定：在家那些「一天一遍」的家务，只认「真做完」的回执——
          // 中断回执（没做完就停了）不记账，当天还能补；见 lib/once-done.mjs。
          try {
            if (toolName === 'world_do' && argumentsObj && argumentsObj.id) recordOnceFromReceipt(String(argumentsObj.id), t)
          } catch (eOC) { silent('index.js', eOC) }
          // 2026-12-04 修（ISSUES P1-13）：收支统一由 autoLedgerFromReceipt → lib/ledger.mjs 写
          // state/ledger.jsonl，这里不再重复记一份（以前同一条回执两处各写一次）。
          // 2026-12-17：地点要先在外层拿到，1255 的 causeEdgeFrom 在内层 try 之外（块内 const 拿不到）。
          let placeName = ''
          const dir = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'im', 'state')
          fs.mkdirSync(dir, { recursive: true })
          // 2026-12-05 master 定：卖鱼/卖东西的实收回执顺手记价，攒起来好挑卖得贵的点
          try {
            const w0 = readWake()
            placeName = (String(w0.lastNowText || '').match(/你在：([^\n（(]+)/) || [])[1] || ''
            makePlaceActions({ YUYU_DIR, log: bootLog }).recordSale(t, placeName)
          } catch (e) { silent('index.js', e) }
          // 因果边（2026-12-03 master 定）：回执里出现「扣了/没顾上/白跑/坏了/发呆」就记一条
          const edge = causeEdgeFrom(t, { scene: toolName, action: String((argumentsObj && argumentsObj.id) || ''), place: placeName })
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
      // 2026-12-17 三次握手：收到回执先记 ACK（还不算完成）；lastActionAt 只在 CONFIRMED 后才动。
      // （world_now 核对在下面的 world_now 分支里做，确认到了再写 lastActionAt。）
      if (hsThis) {
        try {
          const okR = receiptLooksOk(text)
          if (okR) recordAck(hsThis, String(text || ''), Date.now())
          const wA = readWake()
          const listA = Array.isArray(wA.handshakes) ? wA.handshakes : []
          const iA = listA.findIndex((x) => x && x.id === hsThis.id)
          if (iA >= 0) listA[iA] = hsThis
          else listA.push(hsThis)
          wA.handshakes = listA.slice(-20)
          saveWake(wA)
          if (!okR) bootLog(`回执握手：${toolName} 回执不像成功，停在 SYN 等核对（${String(text || '').slice(0, 40)}）`)
        } catch (eAck) { silent('mcp-call/handshake-ack', eAck) }
      }
      if (/^(world_go|world_do|world_say|world_update|world_feed)$/.test(toolName)) {
        try {
          const w = readWake()
          // 2026-12-17 三次握手：ACK 不算完成，world_now 核到（CONFIRMED）才动 lastActionAt
          if (!hsThis || hsThis.state === HS_STATE.CONFIRMED) w.lastActionAt = Date.now()
          // 2026-12-07 master 定：记下甩竿时间——正在钓的这竿别半道走人（5 分钟一竿）。
          if (toolName === 'world_do' && /^cast-/.test(String((argumentsObj && argumentsObj.id) || ''))) {
            w.lastCastAt = Date.now()
            // 2026-12-07 master 定：记下这竿用的饵，钓鱼记录自动带上下文（因果/关联不用每次都问）。
            w.lastBait = String((argumentsObj && argumentsObj.id) || '').replace(/^cast-/, '')
          }
          // 2026-12-07 master 定：窝料也记下来，钓鱼记录要「什么饵什么窝料」。
          if (toolName === 'world_do' && /^chum-/.test(String((argumentsObj && argumentsObj.id) || ''))) {
            w.lastChum = String((argumentsObj && argumentsObj.id) || '').replace(/^chum-/, '')
            w.lastChumAt = Date.now()
          }
          // 2026-12-10 master 定（醒来先核对上一次安排）：把这次派出去的记下来，
          // 下一拍用 world_now 对账「到了没/做完了没」，再接着排下一件。
          try {
            const at0 = Date.now()
            const fromPlace = (String(w.lastNowText || '').match(/你在：([^\n（(]+)/) || [])[1] || ''
            if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
              w.lastPlan = { at: at0, tool: 'world_go', target: String(argumentsObj.place), desc: `去 ${argumentsObj.place}`, fromPlace }
            } else if (toolName === 'world_do' && argumentsObj && argumentsObj.id && /^task-/.test(String(argumentsObj.id))) {
              // 2026-12-10 master 定：班活单独算——它有 10 分钟时限、按「处理了 N 件/没顾上 M 件」计数，
              // 不能用「到了没」那套。记下发送时的基线，下一拍比计数。
              const nt0 = String(w.lastNowText || '')
              const dm0 = nt0.match(/处理了\s*(\d+)\s*件[^\n]*没顾上\s*(\d+)\s*件/)
              w.lastPlan = { at: at0, tool: 'world_do', target: String(argumentsObj.id), kind: 'shiftTask', baseDone: dm0 ? Number(dm0[1]) : 0, baseMissed: dm0 ? Number(dm0[2]) : 0, desc: `班活 ${argumentsObj.id}` }
            } else if (toolName === 'world_do' && argumentsObj && argumentsObj.id && /^(eat|work|read|cast|wash|sleep|meal|seafood-meal|bbq|cook)/.test(String(argumentsObj.id))) {
              const did0 = String(argumentsObj.id)
              const kwOf = /^eat|meal|seafood-meal|bbq|cook/.test(did0) ? '吃' : /^work/.test(did0) ? '上班' : /^read/.test(did0) ? '读' : /^cast/.test(did0) ? '钓' : /^wash/.test(did0) ? '洗' : '睡'
              w.lastPlan = { at: at0, tool: 'world_do', target: did0, kw: kwOf, desc: `做 ${did0}` }
            }
          } catch {}
          saveWake(w)
        } catch (e) { silent('index.js', e) }
      }
      // 2026-12-08 master 定（被打断要回原任务）：记下「本来要去哪」。
      // 出发去新地方时，若上一条出发是 30 分钟内、目的地不同，就把上一个记成「被打断的原目的地」，
      // 手头空了由 wake-tick 提示回去，不再像今早那样绕来绕去把原来要干的丢了。
      if (toolName === 'world_go') {
        // 2026-12-08 master 定（硬闸）：手上有外卖单时，只许去送单目的地 —— 找活的地方
        // （贴单店/零工点/水边/菜园/车站）一律拦住，别把送单目的地拽走。
        try {
          const wG0 = readWake()
          const tG0 = String(wG0.lastNowText || '')
          const pG0 = String((argumentsObj && argumentsObj.place) || '')
          if (/手上的外卖/.test(tG0) && /^(seafood|oldtown-noodles|canteen|snack-street|hongtang-mlt|street-coffee|wanli|yuhuo|milk-tea|rongxia-rice|zaochun-buns|beipo-buns|garden)$/.test(pG0)) {
            bootLog(`手上有外卖单，先送单：不去 ${pG0}`)
    countIntercept('外卖单闸')
    return `没发出：手上有外卖单，先送单（不谈去 ${pG0}）。`
          }
        } catch (eG0) { silent('index.js', eG0) }
        try {
          const wD = readWake()
          const pD = String((argumentsObj && argumentsObj.place) || '')
          const prevD = wD.lastDest && wD.lastDest.place
          if (pD && prevD && pD !== prevD && Date.now() - Number((wD.lastDest && wD.lastDest.at) || 0) < 30 * 60_000) {
            wD.interrupted = { place: prevD, at: Date.now() }
            bootLog(`登记被打断的原目的地：${prevD}（现在去 ${pD}）`)
          }
          if (pD) wD.lastDest = { place: pD, at: Date.now() }
          saveWake(wD)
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
      if (toolName === 'world_now') {
        nowCache.set(nowPageKey(argumentsObj), { at: Date.now(), text })
        // 2026-12-06 修（接单看车一直报旧位置）：world_now 的结果原来没回写 lastNowText，
        // bikeMismatch 读到的是十几分钟前的旧文本（「车在家楼下」），车明明骑来了还一直拦。
        try {
          const wN = readWake()
          wN.lastNowText = String(text || '').slice(0, 2500)
          // 2026-12-09 修（扫同类）：一批 wake 字段只有读、没人写，功能上线起就没工作过。
          // 这里每轮把状态里该记的一起写进去（潮汐表、在不在钓鱼）。
          try { absorbNow(wN, String(text || ''), Date.now()) } catch {}
          wN.lastCall = Date.now()
          // 2026-12-07 master 定：渔具店门口的潮汐表（农历/潮型/满潮/干潮时刻）存下来，
          // 到了水边照着它判断涨落潮，别自己瞎猜。
          if (/满潮|干潮/.test(String(text || ''))) {
            const tide = String(text).match(/潮汐表[\s\S]{0,400}/)
            wN.tideTable = { at: Date.now(), text: (tide ? tide[0] : String(text).slice(0, 300)).slice(0, 500) }
          }
          saveWake(wN)
        } catch {}
      }
      else if (/^world_(go|do|update|feed)$/.test(toolName)) nowCache.clear()
      try { recordActionResult({ tool: toolName, args: argumentsObj, sid: 'yuyu', failed: false }) } catch {}
      return text
    } catch (e) {
      lastError = e
      // 记下「这个动作刚刚失败过」，给上面的去重闸用（同一错误不重复补）
      try {
        const wF2 = readWake()
        wF2.lastFail = {
          sig: `${toolName}|${JSON.stringify(argumentsObj || {})}`,
          at: Date.now(),
          err: String(e?.message || e).slice(0, 120),
        }
        saveWake(wF2)
      } catch {}
      if (noteRateLimit(e?.message)) break
      // 1-4（12-16 改动单）：只有会话/传输类错才重建会话重试一次；
      // 业务错（E_RULE / E_FORMAT / 缺对象 / 被硬拦）重发只会再错一次、还多攒一条错误额度。
      const msgR = String(e?.message || e)
      const transient = /session|expire|invalid|not found|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket|fetch failed|空响应|network|timeout|超时/i.test(msgR)
      if (!transient || attempt === 1) break
      mcp.sessionId = null
      mcp.ready = false
    }
  }
  try { recordActionResult({ tool: toolName, args: argumentsObj, sid: 'yuyu', failed: true }) } catch {}
  throw lastError || new Error('鱼的世界调用失败')
}
  // 2026-12-19 master 定：被拦的时候要讲清为什么——拦住的消息统一接上因果。
  // 有匹配的因果边就带「不这么干会怎样 + 怎么改」；没有就教它先核状态、改做法或等条件变，别原样重试。
  const decorateBlock = (r) => {
    try {
      if (typeof r !== 'string') return r
      if (!/没发出|\[E_RULE\]|被硬拦/.test(r)) return r
      if (/【为什么被拦】/.test(r)) return r
      // 2026-12-19 修（master 抓「因果匹配到旧条」）：CAUSES 那张表是给通知/事件用的，整段撞关键词会撞到
      // 历史条（「只写 bootLog」那条 when 有 /没发出/，任何拦截都能命中）。拦截按闸的种类逐条对，对不上才给通用话。
      const rules = [
        [/不是地名|地点 id|地点闸|查准 id/, '地点 id 不是世界认的地名（是设施/家里，或 id 写错）→ 世界不认这条 go，发了也白发｜怎么改：家里的事直接用 world_do；出门先用 world_find 查准 id 再发'],
        [/已经在去[^\n]*路上/, '人已经在去目的地的路上，半路改道只会白跑；同目的地换交通方式（走→公交/打车）可以发｜怎么改：到了再说，或改同目的地的别的 by'],
        [/刚发过|重复出行|刚失败过同样的动作|已经发过/, '同目的地同走法刚发过，或同样的错误刚失败过 → 再发一次不会动，只是白撞｜怎么改：先 world_now 看状态，状态变了再发'],
        [/限速|到上限|一分钟/, '命令发送有频率/额度限制，这一分钟到上限了｜怎么改：等提示的秒数再发，或明天再来，别当已经发出去了'],
        [/正在打工|在打零工|正在钓鱼|送外卖|手上有外卖|打工\/钓鱼|钓鱼中/, '手上有活（打工/钓鱼/送外卖）时走开＝早退/白干/超时｜怎么改：先把手上的活做完（或等结束）再走'],
        [/在充电|电量不足|电不到|电不够|电动[车车].*不在这里/, '车在充电或不在身边，不能拔电骑走；没车时走路只走 ≤10 分钟、远的坐公交、没公交打车｜怎么改：要取车就 world_go 车行；要办事就近走/坐车'],
        [/在睡|正在睡|睡觉/, '正在睡觉时别的动作会被叫醒或拒绝｜怎么改：先 world_do wake 起来再做'],
        [/没接住|发呆|空转/, '没动作超过 10 分钟会被当发呆，期间的事不记｜怎么改：先发一个有效动作'],
      ]
      const hit = rules.find(([re]) => re.test(r))
      const c = hit ? null : causeFor(r)
      let why = hit
        ? hit[1]
        : c
          ? `${c.effect}${c.advice ? '｜怎么改：' + c.advice : ''}`
          : '看上面这句拦的原因（前提不满足：车/地点/状态/时间，还是刚失败过/刚发过）→ 先 world_now 核实时状态，按原因改做法或等条件变了再发，别原样重试；查不到原因就记进问题集'
      // 再兜一层：历史条（讲「以前只写 bootLog」那种）不是当下的因，别放出来误导
      if (c && /只写 bootLog|以前|12-1[0-8] (修|改|合并)/.test(String(c.effect || ''))) why = '看上面这句拦的原因（前提不满足：车/地点/状态/时间，还是刚失败过/刚发过）→ 先 world_now 核实时状态，按原因改做法或等条件变了再发，别原样重试'
      return r + '\n【为什么被拦】' + why
    } catch { return r }
  }
  return async function sendMcpCallWithCause(toolName, argumentsObj) {
    const r = await sendMcpCall(toolName, argumentsObj)
    return decorateBlock(r)
  }
}

// 2026-12-14 修（鱼市闸误拦卖菜）：判定抽成纯函数，命令层只调它、selftest 直接测。
// sell-1 / sell-2 / sell-12 是「卖第 N 号畦的菜」（菜园里柴叔收菜）；
// sell-鲫鱼 / sell-carp / sell-crucian 这种才是卖鱼，鱼市闸只管这些。
export function isFishSale(id) {
  const s = String(id || '')
  if (!/^sell-/.test(s)) return false
  return !/^sell-\d+$/.test(s)
}
