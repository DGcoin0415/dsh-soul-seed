// 世界命令主调用（2026-12-07 从 index.js 拆出）：参数闸、限速/格式闸、挂起、记账、回执
import path from 'node:path'
import fs from 'node:fs'
import { silent } from './silent.mjs'
import { nowPageKey } from './text-helpers.mjs'
import { rememberPlaceIds, loadPlaceIds } from './place-ids.mjs'
import { makePlaceActions } from './place-actions.mjs'
import { causeEdgeFrom } from './causes.mjs'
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
import { resolveTravelBy } from './travel-by.mjs'
import { planTransport } from './transport-pick.mjs'
import { stateCheckTick } from './wardrobe.mjs'
import { noteIncident } from './incidents.mjs'
import { makePlaceHours } from './place-hours.mjs'
import { makePlaceGate } from './place-gate.mjs'
import { detectTripLoop, pushTrip } from './trip-loop.mjs'
import { pauseActive } from './pause.mjs'
import { noteUnknown } from './unknown.mjs'
import { parseBattery, recordBattery } from './battery.mjs'
import { isSession } from './cmd-origin.mjs'
import { applyEventToStats } from './day-stats.mjs'
import { alreadyDoing, busyReasonOf } from './doing-gate.mjs'
import { normalizeArgs } from './arg-normalize.mjs'
import { canSay } from './say-gate.mjs'
import { canInterrupt } from './interrupt-cost.mjs'
import { RATE_LIMITS, makeCounter, canSend, markSent } from './rate-gate.mjs'
import { recordGo } from './absorb-now.mjs'
import { catchOf } from './fishing-guide.mjs'
import { absorbNow } from './absorb-now.mjs'
import { checkAndMarkGo } from './go-lock.mjs'
import { indoorActionOf } from './arg-normalize.mjs'
import { needAskMaster, lotteryAllowed } from './task-gates.mjs'
import { readSnapshot } from './world-state.mjs'
import { readLottery, noteLottery } from './lottery-store.mjs'

export function createMcpCall(deps) {  const { HOME, YUYU_DIR, WORKSPACE_DIR, writeWorldMemoryLine, mcp, postRpc, initialize, autoLedgerFromReceipt, noteRateLimit, noteFormatStop, nowCache, bikeMismatch, flushPendingConditions, callMcpTool, nowShared, NOW_SHARED_MS, autoSellStep, autoSellBusy, harvestChargePoints, readWake, saveWake, bootLog } = deps
  // 2026-12-08 修接线体检：卖鱼自触发的 in-flight 锁（原来引用了没声明的函数，收竿回执会 ReferenceError）
  let __autoSellBusyFlag = false
  const isAutoSellBusy = () => __autoSellBusyFlag
  const setAutoSellBusy = (v) => { __autoSellBusyFlag = Boolean(v) }
  // 营业时间台账（2026-12-09 master 定）：world_find/world_now 行尾的时间抠下来存着
  const placeHours = makePlaceHours({ YUYU_DIR, log: (...a) => { try { bootLog(...a) } catch {} } })
  // 地点闸（2026-12-09 master 定：看窄了要一处修、处处用）——所有发 world_go 的链路都过这一道
  const placeGate = makePlaceGate({ YUYU_DIR })
async function sendMcpCall(toolName, argumentsObj) {
  let lastError = null
  // 2026-12-08 master 定：同一错误不重复补——刚失败过的同一个动作 60 秒内再发直接跳过，
  // 等世界状态变了（人到了、店开了、车在身边了）再补；真发出去就自然不再触发。
  if (/^world_(go|do)$/.test(toolName)) {
    try {
      const wF0 = readWake()
      const sig0 = `${toolName}|${JSON.stringify(argumentsObj || {})}`
      const last0 = wF0.lastFail || {}
      if (last0.sig === sig0 && Date.now() - Number(last0.at || 0) < 60_000) {
        bootLog(`跳过重复补发：${sig0.slice(0, 60)} 刚失败过`)
        return `刚失败过同样的动作（${String(last0.err || '').slice(0, 60)}），先不重复；等状态变了再补。`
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

  // 2026-12-09 master 定：出行额度预判——按自己已发的趟数算，接近 109（留 9 趟缓冲）就先停，
  // 别等撞 E_QUOTA（昨天就是撞完才发现，人困在外面回不了家）。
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
        const md = wM.masterDest
        const locked = md && md.place && Date.now() < Number(md.until || 0)
        const same = md && destM && (destM === md.place || /^(home|银杏里|家)$/.test(destM))
        if (locked && !same) {
          bootLog(`master 锁：${md.place} 是 master 定的目的地，插件这条去 ${destM} 不发`)
          return `master 刚定了去 ${md.place}，这条（去 ${destM}）先不发，别把人拉走`
        }
      }
    } catch (eM) { silent('index.js', eM) }
  }

  // 2026-12-09 加（在路上就别再发 go）：world_now 写着「你在：去 X 的路上」，说明已经在走。
  // master 定「拦严一点」：人只要在路上，除了回家，别的 go 一律不发——
  // 走去一半又改主意，只会白跑，今天这么白跑的有 26 次（E_RULE「已经在去…的路上」）。
  // 真要在半路换地方，得会话明确发（会话发的走上面 master 锁那条路，不受这道闸管）。
  if (toolName === 'world_go') {
    try {
      const wP = readWake()
      const nowP = String(wP.lastNowText || '')
      const onWay = nowP.match(/你在：去\s*([^\n（(]+?)的路上/)
      const destP = String((argumentsObj && argumentsObj.place) || '')
      if (onWay && destP) {
        const goingTo = String(onWay[1] || '').trim()
        const homeish = /^(home|jia|家|银杏里)$/.test(destP)
        if (!homeish && !isSession()) {
          bootLog(`在路上闸（严）：已经在去 ${goingTo} 的路上，这条去 ${destP} 不发`)
          return `已经在去 ${goingTo} 的路上了，到了再说；半路改主意只会白跑`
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
      if (g.blocked && g.reasons.includes('closed')) {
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
      return `这一分钟发的命令到上限了（${chk.limit} 次），等 ${Math.ceil(chk.waitMs / 1000)} 秒再发`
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
          return ci.why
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
        return `${busyG}，这会儿不发命令，等做完再说`
      }
      const g = alreadyDoing(idG, nowG)
      if (g.same) {
        bootLog(`在做闸：${g.why}，这条 ${idG} 不发`)
        return `${g.why}，这条不用再发；等这一件做完再说`
      }
    } catch (eG) { silent('index.js', eG) }
  }
  // 2026-12-09 master 定（不许瞎猜动作 id）：买的东西必须在当前地点 world_now 的「能买」里出现过。
  // 今天两次栽在这：buy-newspaper 是猜的（便利店根本不卖报纸）。
  if (toolName === 'world_do') {
    try {
      const idDo = String((argumentsObj && argumentsObj.id) || '')
      if (/^buy-/.test(idDo)) {
        const wD = readWake()
        const nowTxtD = String(wD.lastNowText || '')
        if (nowTxtD && !nowTxtD.includes(idDo)) {
          bootLog(`动作闸：${idDo} 不在当前地点的能买列表里，不发（不许猜 id）`)
          return `当前地点没有「${idDo}」这个东西，别猜 id；先 world_now 看货架再发`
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
        return '今天出行次数用完了（E_QUOTA），这条不发，明天再做。'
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
    try {
      const snap = readSnapshot()
      const pct = snap && snap.battery != null ? Number(snap.battery) : null
      const place = String((argumentsObj && (argumentsObj.place || argumentsObj.id)) || '')
      const by = String((argumentsObj && argumentsObj.by) || '')
      const goingHome = /^(home|casa|家)$/.test(place)
      if (pct != null && pct < 25 && /ebike|bike/i.test(by) && !goingHome) {
        bootLog(`低电闸：电 ${pct}% 不骑车跑远，先充`)
        throw new Error(`电只剩 ${pct}%，骑不到就趴窝——先就近充电，或者走去近的地方`)
      }
    } catch (eL) {
      if (eL && /电只剩/.test(String(eL.message))) throw eL
      silent('index.js', eL)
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

  // 2026-12-11 master 定（单一出口·目的锁）：不管哪个模块发 world_go，都得从这里过一道——
  // 60 秒内只认一个目的地，换目的地直接拒并说清还剩几秒，治「一分钟内五连改道」。
  if (toolName === 'world_go') {
    try {
      const pLock = String((argumentsObj && argumentsObj.place) || '').trim()
      const lock = checkAndMarkGo(pLock, Date.now())
      if (!lock.ok) {
        bootLog(`出行目的锁：${lock.message}`)
        return lock.message
      }
    } catch (eL) { silent('index.js', eL) }
  }

  // 2026-12-08 master 定：人在屋里时，跨区 world_go 世界不认——先自动补一步下楼，再发原命令。
  // 早上 07:30–07:51 连着几次在家直接发去面馆，命令全落空，人一直杵在厨房。
  if (toolName === 'world_go') {
    const place0 = String((argumentsObj && argumentsObj.place) || '').trim()
    const homeish0 = /^(home|jia|家|银杏里|downstairs)$/.test(place0)
    if (place0 && !homeish0) {
      try {
        const w0 = readWake()
        const last0 = String(w0.lastNowText || '')
        // 2026-12-08 修：原来 10 分钟内的旧状态也算「在屋里」，人已经下楼了还补一次「先下楼」。
        // 收紧到 2 分钟，且状态里不能是「银杏里楼下」。
        const fresh0 = Date.now() - Number(w0.lastNowAt || 0) < 2 * 60_000
        const atHomeRoom = /你在：家(?![·\w])|你在：家 ·/.test(last0)
        if (fresh0 && atHomeRoom) {
          bootLog(`人在屋里：先下楼，再发 world_go（${place0}）`)
          await sendMcpCall('world_do', { id: 'downstairs' })
        }
      } catch (e) { silent('index.js', e) }
    }
  }

  // 2026-12-08 修（按逻辑重排，第六版：结论只从 travel-by 来，命令层不许自己拼 by）：
  // ①车在身边、电够 → 骑车；②车在家楼下、电够、不是回家 → 先回家取车；
  // ③电不够 → 走；④车在别处拿不准取车耗时 → 走，不猜。
  if (toolName === 'world_go' && argumentsObj) {
    try {
      const w1 = readWake()
      const last1 = String(w1.lastNowText || '')
      const fresh1 = Date.now() - Number(w1.lastNowAt || 0) < 10 * 60_000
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
      const data = await postRpc({
        jsonrpc: '2.0',
        id: mcp.nextId++,
        method: 'tools/call',
        params: { name: toolName, arguments: argumentsObj },
      })
      if (!data) throw new Error('鱼的世界返回空响应')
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
      // 2026-12-09 补（扫同类：12 处发 world_go、只有 2 处有护栏；自进化 P0「重复发同一个命令」）：
      // 在唯一入口这里拦「同一地点重复发」——已经在去的路上、或刚发过同一个地方，就别再发。
      if (toolName === 'world_go' && argumentsObj && argumentsObj.place) {
        try {
          const wDup = readWake()
          const pDup = String(argumentsObj.place || '')
          const prev = wDup.lastGoSend || null
          const inTransit = /的路上/.test(String(wDup.lastNowText || ''))
          const sameRecently = prev && prev.place === pDup && Date.now() - Number(prev.at || 0) < 60_000
          if (sameRecently || (inTransit && prev && prev.place === pDup)) {
            bootLog(`重复出行：${pDup} 刚发过（${Math.round((Date.now() - Number(prev.at || 0)) / 1000)} 秒前），不再发`)
            return `已经在去 ${pDup} 的路上了，不用再发。`
          }
          // 2026-12-10 修（今早「重复出行：刚发过 1 秒前」把自己挡住）：原来在**发之前**就写
          // lastGoSend，一旦这条被世界拒（E_RULE）或中途没发成，记录照样留着，
          // 后面 60 秒内的重试全被自己判成「刚发过」。改成发成功后再记（见下面 ok 分支）。
          wDup.lastGoSendPending = { place: pDup, at: Date.now() }
          saveWake(wDup)
        } catch (eDup) { silent('mcp-call', eDup) }
      }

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
          // 2026-12-07 master 定：记下甩竿时间——正在钓的这竿别半道走人（5 分钟一竿）。
          if (toolName === 'world_do' && /^cast-/.test(String((argumentsObj && argumentsObj.id) || ''))) {
            w.lastCastAt = Date.now()
            // 2026-12-07 master 定：记下这竿用的饵，钓鱼记录自动带上下文（因果/关联不用每次都问）。
            w.lastBait = String((argumentsObj && argumentsObj.id) || '').replace(/^cast-/, '')
          }
          // 2026-12-07 master 定：窝料也记下来，钓鱼记录要「什么饵什么窝料」。
          if (toolName === 'world_do' && /^chum-/.test(String((argumentsObj && argumentsObj.id) || ''))) {
            w.lastChum = String((argumentsObj && argumentsObj.id) || '').replace(/^chum-/, '')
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
          if (/手上的外卖/.test(tG0) && /^(seafood|early-noodles|canteen|snack-street|hongtang-mlt|street-corner-cafe|wanli-family|yuhuo-bbq|qiantan-milktea|laojie-noodles|beach-n|beach-s|garden|st-campus)$/.test(pG0)) {
            bootLog(`手上有外卖单，先送单：不去 ${pG0}`)
            return `手上有外卖单，先送单（不谈去 ${pG0}）。`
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
      mcp.sessionId = null
      mcp.ready = false
      if (attempt === 1) break
    }
  }
  throw lastError || new Error('鱼的世界调用失败')
}
  return sendMcpCall
}
