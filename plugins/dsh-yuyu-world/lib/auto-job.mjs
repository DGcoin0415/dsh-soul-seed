// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
const __silentSeen = new Map()
function silent(file, err) {
  try {
    const msg = String((err && (err.message || err.stack)) || err || '').slice(0, 200)
    const key = file + '|' + msg
    const now = Date.now()
    const prev = __silentSeen.get(key) || 0
    if (now - prev < 60000) return
    __silentSeen.set(key, now)
    console.error('[silent] ' + file + ' :: ' + msg)
  } catch {}
}

/**
 * 鱼世界 · 自动干活（电/单/卖货/娱乐的轮询判断）2026-12-03 从 index.js 拆出
 * 依赖（callMcpTool、充电点、唤醒读写、各 step）全部由 index.js 注入。
 */
import { compactNews } from './remind.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadPlaceIds } from './place-ids.mjs'
import { loadBlocks, composeBlocks } from './track-blocks.mjs'
import { chargeState } from './travel-by.mjs'
import { dueManualTasks, markManualDone, markManualGo, readyManual, expireStaleManual, isOffDuty } from './manual-tasks.mjs'
import { gardenWindow } from './task-gates.mjs'
import { recordTurnCost } from './cost-turn.mjs'
import { parseWorkPlaces, pickBestWork, workWhy } from './work-place.mjs'
import { pickOpenEatingPlace, pickEatAction } from './act.mjs'
// 2026-12-11 master 定：早晨块只做洗漱早饭，别跑出去玩（今早穿睡衣去操场）
import { ensureDayPlan, currentBlock } from './day-plan.mjs'
import { makePlaceHours } from './place-hours.mjs'
import { readWorkGoal, writeWorkGoal, clearWorkGoal } from './work-goal.mjs'
import { remaining as dayStatsRemaining } from './day-stats.mjs'
import { inDeliveryWindow } from './delivery-window.mjs'
import { remainingCapacity } from './quota-feasible.mjs'
import { canDoHeavy } from './energy.mjs'
import { actPlay } from './play-actions.mjs'
import { parseOrders, pickOrder, isOnTime, canTakeOrder } from './order-pick.mjs'
import { shouldFetchBike } from './bike-fetch.mjs'
import { bikeRescue, RESCUE } from './bike-rescue.mjs'

// 2026-12-09 加：饿了的兜底要用营业时间台账（跟 act.mjs 同一份）
// 2026-12-09 修（16:25 起每 45 秒一条「挑零工失败：YUYU_DIR is not defined」）：
// YUYU_DIR 原来只写在下面那个对象字面量里，没在外层声明过——于是 runAutoJobCycle 里
// 读 work-goal 的三处全炸，零工一次也挑不出来。这里补上模块级常量。
const YUYU_DIR = path.join(os.homedir(), '.dsh', 'yuyu')
const PLACE_HOURS = makePlaceHours({
  YUYU_DIR,
  log: () => {},
})
function nowMinBJ() {
  const d = new Date(Date.now() + 8 * 3600e3)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

/** 店名 → 地点 id（台账里查；查不到返回空）。2026-12-06 加：用来清「有单的店」的冷却。 */
function idForName(name) {
  try {
    const all = loadPlaceIds() || {}
    for (const e of Object.values(all)) {
      if (e && String(e.name || '').trim() === String(name || '').trim()) return String(e.id || '')
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
  return ''
}

/** 所在区（跟 travel.mjs 的 zoneOf 同一套判据；用来判「离得近的店不受冷却」）。 */
function zoneOfLocal(here) {
  const t = String(here || '')
  if (/青屿大学|大学城|北门|银杏里|钟楼/.test(t)) return '大学城'
  if (/北山|坡前|枫岭|北坡/.test(t)) return '北山'
  if (/老城|骑楼|铜炉|东门/.test(t)) return '老城'
  if (/海滨|北堤|潮信|拾力|海湾/.test(t)) return '海滨'
  if (/住宅区|菜场街|珊瑚巷/.test(t)) return '住宅区'
  return ''
}

export function makeAutoJob({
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
  // 2026-12-09 加：账本目录可注入（自测用临时目录，别动真账本；线上不传就是 ~/.dsh/yuyu）
  yuyuDir = YUYU_DIR,
  // 2026-12-09 加：自测用——能注入「现在几点」，默认按真实北京时间
  nowMinOverride = null,
  // 2026-12-17 自测用：注入「今天几号」(YYYY-MM-DD)，线上不传=按真实北京时间
  todayOverride = null,
}) {
  // 账本目录（自测传临时目录；线上就是 ~/.dsh/yuyu）
  const YD = yuyuDir
  const todayKey = () => todayOverride || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
  async function runAutoJobCycle({ log = bootLog } = {}) {
    try {
      // 2026-12-09 master 定：先把「手动派的活」做掉——突发的事塞进 wake.manualTasks，
      // 这一轮自己 world_go(+do)，做完标记，再走别的；30 秒一拍内必动，不等。
      try {
        const wMT = readWake()
        if (wMT && !(wMT.pause && wMT.pause.at)) {
          // 2026-12-11 master 定：先清过期待办（下午排的活别晚上还跑）
          try {
            const nExp = expireStaleManual(wMT, Date.now())
            if (nExp) { saveWake(wMT); log(`手动派活过期作废：${nExp} 条`) }
          } catch (eExp) { silent('auto-job/expire', eExp) }
          // 2026-12-13 修（提交 ≠ 发生）：两段式真正接线——
          // 以前这里是 dueManualTasks 一把梭：go 和 do 同一秒连发、发完立刻标 done，
          // 就算 go 卡在队列里也算「办完了」。现在：
          //   goReady → 只发 go，标 stage=goSent、记 eta（默认 8 分钟）
          //   doReady → 过了 eta 才发 do，拿到回执再标 done
          const readyMT = readyManual(wMT, Date.now(), false, String(wMT.lastNowText || ''))
          const goList = readyMT.goReady.slice(0, 1)
          const doList = goList.length ? [] : readyMT.doReady.slice(0, 1)
          for (const t of [...goList, ...doList]) {
            try {
              // 2026-12-10 master 定：重试项最多试 3 次，别无限空转（跟 world-queue 那条同一个口径）
              if (Number(t.tries || 0) >= 3) {
                t.done = true
                t.stage = 'failed'
                t.doneAt = Date.now()
                log(`手动派活试了 3 次没成，先放下：${t.text || t.id}`)
                continue
              }
              t.tries = Number(t.tries || 0) + 1
              if (goList.length) {
                // 只发 go；到站、办事留到下一拍（doReady）
                await callMcpTool('world_go', { place: t.place })
                markManualGo(wMT, t.id, Date.now(), Date.now() + 8 * 60_000)
                log(`手动派活·出发：${t.text || t.id} → ${t.place}（到站在下一拍办）`)
              } else {
                if (t.do) await callMcpTool('world_do', { id: t.do })
                markManualDone(wMT, t.id, Date.now())
                log(`手动派活·到站办完：${t.text || t.id} / ${t.do || '无动作'}`)
              }
            } catch (eMT1) {
              log(`手动派活失败：${t.text || t.id}（${eMT1?.message || eMT1}）`)
              // 失败当场把 tries 记回去，别在同一拍里再撞一次
              try { saveWake(wMT) } catch {}
            }
          }
          if (goList.length || doList.length) { saveWake(wMT); return null }
        }
      } catch (eMT) { log(`手动派活检查失败：${eMT?.message || eMT}`) }

      // 2026-12-12 master 定（固定点不漏·菜园）：时间窗一到就把「去菜园」排进手动待办，一天一次。
      try {
        const wG = readWake()
        const dG = new Date(Date.now() + 8 * 3600e3)
        const nowMinG = dG.getUTCHours() * 60 + dG.getUTCMinutes()
        const dayG = dG.toISOString().slice(0, 10)
        const win = gardenWindow(nowMinG)
        if (win.ok && wG.gardenSeeded !== dayG && !isOffDuty(wG)) {
          const listG = Array.isArray(wG.manualTasks) ? wG.manualTasks : []
          const idG = 'garden-' + dayG
          if (!listG.some((t) => t && t.id === idG)) {
            listG.push({ id: idG, text: '固定点：去北坡菜园打理', place: 'garden', at: Date.now(), done: false })
            wG.manualTasks = listG
            log(`固定点：菜园窗到了（${win.reason}），排进手动待办`)
          }
          wG.gardenSeeded = dayG
          saveWake(wG)
        }
      } catch (eG2) { silent('auto-job/garden', eG2) }
      // 2026-12-11 master 定（A40 落地）：每拍顺手记一次花费（5 分钟节流），
      // 不再靠模型记得跑 cost-turn.mjs——今天漏记了一大片。
      try {
        const r = recordTurnCost()
        if (r && r.entry && r.entry.deltaCny > 0) log(`记账：本段 +¥${r.entry.deltaCny.toFixed(3)} / ${r.entry.deltaCalls} 次`)
      } catch (eC) { silent('auto-job/cost-turn', eC) }
      // 2026-12-11 master 定（治「收工后插件还自己排活、跟人拉扯」）：已收工就只回家/歇着，
      // 不自己找单、不巡店、不上工。收工状态当天有效，第二天自动过期，不用人再解一次。
      try {
        const wOff = readWake()
        // 收工闸只对「此刻真实时钟」生效：自测里会传 nowMinOverride 模拟别的时间，那是在测别的逻辑，
        // 不该被真实 23:xx 的收工时段整段拦掉（2026-12-11：夜里跑自测三条假红就是这么来的）。
        const offByClock = nowMinOverride == null ? isOffDuty(wOff, Date.now()) : false
        if (offByClock) {
          // 2026-12-12 master 定（倒金字塔·实证验证那一层）：每天收工后自动跑一次「规则有效性」，
          // 出 shared/资料/规则有效性.md——哪些规则出过事却还只靠文字、哪些近期没踩过，一眼看得见。
          try {
            const todayR = todayKey()
            const wR = readWake()
            if (String(wR.lastRuleScore || '') !== todayR) {
              const imDir = String(wR.imDir || '').trim() || path.join(os.homedir(), '.dsh', 'im')
              const { spawn } = await import('node:child_process')
              spawn(process.execPath, [path.join(imDir, 'rule-score.mjs')], { cwd: imDir, detached: true, stdio: 'ignore' }).unref()
              const wR2 = readWake()
              wR2.lastRuleScore = todayR
              saveWake(wR2)
              log('收工自检：已跑规则有效性打分')
            }
          } catch (eRS) { silent('auto-job/rule-score', eRS) }
          const tb = String(await callMcpTool('world_now', {}) || '')
          if (!/你在：家/.test(tb)) {
            await callMcpTool('world_go', { place: 'home' })
            log('已收工：先回家')
          } else {
            log('已收工：在家待着，不再自己排活')
          }
          return null
        }
      } catch (eOff) { silent('auto-job/off-duty', eOff) }
      // 待办里有休息/看书/睡觉/在家这类：不找单、不巡店，但电还是要充——
      // 人在家就插着充（游戏自己充），人不在家就先回家再充（2026-12-02 master 定：
      // 在家一样要充电，只是不设电量门槛；四成那种门槛只给出门跑单用）
      let resting = false
      try {
        const tj = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json'), 'utf8'))
        const items = Array.isArray(tj && tj.items) ? tj.items : []
        // 2026-12-08 修：原来只要待办里有「休息」字样就整轮不找单，中午窗口开着、人在店门口
        // 也判成「在家休息」。现在只有夜里（21 点后到早上）才算休息待办生效。
        // 2026-12-09 修：这里原来用 new Date().getHours()（本机时区），游戏走的是北京时间。
        // 机器时区一歪，「21 点后算休息」就错位；统一按北京钟点判。
        const hourNow = new Date(Date.now() + 8 * 3600e3).getUTCHours()
        const restAllowed = hourNow >= 21 || hourNow < 7
        resting = restAllowed && items.some((x) => x && !x.done && /休息|看书|睡觉|在家/.test(String(x.title || '')))
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
      const text = String(await callMcpTool('world_now', {}) || '')
      // 2026-12-11 master 定（每日日程）：早晨块（起床到早段外卖开窗前）只做洗漱、早饭、看报，
      // 不跑出去玩——今早就是这段时间穿着睡衣被排去操场跑步，外卖一单没跑。
      try {
        const dp = ensureDayPlan(Date.now(), YUYU_DIR)
        const blk = currentBlock(dp, Date.now())
        if (blk && blk.kind === 'morning') {
          const atHomeM = /你在：家/.test(text)
          if (atHomeM) {
            // 2026-12-11 master 定（每日启程）：起床这一拍把今天的活摊开——
            // 任务.md 还有几条待办、日程第一块是什么，写成一条 news，后面按它走。
            try {
              const wBr = readWake()
              const today = todayKey()
              if (String(wBr.lastMorningBrief || '') !== today) {
                let todoN = 0
                try {
                  const md = fs.readFileSync(path.join(os.homedir(), '.dsh', 'im', '任务.md'), 'utf8')
                  todoN = (md.match(/〔待办〕/g) || []).length
                } catch (eMd) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eMd) }
                const curB = currentBlock(dp, Date.now())
                const line = `今日启程（${today}）：任务.md 还有 ${todoN} 条待办；今天先跑外卖 6 单，再零工 4 班，剩下按电量排菜园/钓鱼（日程：${curB ? curB.text.slice(0, 40) : '见注入'}）`
                wBr.news = Array.isArray(wBr.news) ? wBr.news : []
                wBr.news.push(line)
                if (wBr.news.length > 40) wBr.news = compactNews(wBr, 40)
                wBr.lastMorningBrief = today
                saveWake(wBr)
                log(`每日启程：${line.slice(0, 60)}`)
              }
            } catch (eBrief) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eBrief) }
            const lastM = Number(readWake().lastMorningAct || 0)
            if (Date.now() - lastM > 3 * 3600e3) {
              try {
                await callMcpTool('world_do', { id: 'wash-up' })
                const wM = readWake()
                wM.lastMorningAct = Date.now()
                saveWake(wM)
                log('自动干活：早晨块，先洗漱')
                return null
              } catch (eM) { log(`早晨洗漱没成（${eM?.message || eM}）`) }
            }
            log('自动干活：早晨块，在家先洗漱了')
          }
          // 2026-12-15 修（四段制 12-14 定的）：早上这一段是「先去菜园看看 → 顺路瞄贴单店」，
          // 不是整个早上都不出门——旧代码在这儿 return null / 人不在家先赶回家，
          // 跟四段制正相反（人也可能已经在菜园）。洗漱做完就放行，让轨道/下面按段干活。
        }
      } catch (eMorn) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eMorn) }
      // 2026-12-11 master 定（交通优先级 + 跑单先有车）：日程到了外卖窗口、车又不在身边，
      // 先骑车这件事得自己干——不然插件一直按步行算，窗口白过（今早就是）。
      try {
        const dpB = ensureDayPlan(Date.now(), YUYU_DIR)
        const blkB = currentBlock(dpB, Date.now())
        if (blkB && blkB.kind === 'order' && !/饿了/.test(text)
          && !/准备出发|正在路上|去[^\n]*的路上|等车/.test(text)) {
          const bikeM = text.match(/电动车：停在([^\n（(]+)/)
          const bikeWhere = bikeM ? String(bikeM[1] || '').trim() : ''
          const bikeNear = /身边|身上|骑着/.test(bikeWhere) || !bikeWhere
          if (!bikeNear) {
            const wB = readWake()
            const lastFetch = Number(wB.lastBikeFetchAt || 0)
            // 半小时内不重复去取，免得在车行和目的地之间来回刷
            if (Date.now() - lastFetch > 30 * 60e3) {
              const PLACE_OF = { 车行: 'bike-shop', 铁马修车铺: 'tiema-bike', 家: 'home' }
              const destId = PLACE_OF[bikeWhere] || ''
              if (destId) {
                wB.lastBikeFetchAt = Date.now()
                saveWake(wB)
                log(`日程：外卖窗口到了，车停在${bikeWhere}，先去取车`)
                return await callMcpTool('world_go', { place: destId })
              }
              log(`日程：外卖窗口，车停在${bikeWhere}，但认不出地点 id，先按原路走`)
            }
          }
        }
      } catch (eBike) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eBike) }
      if (resting) {
        const atHome = /银杏里|在家/.test(text)
        const bat0 = (text.match(/电(?:还有|量)?\s*(\d{1,3})\s*%/) || [])[1]
        if (!atHome && bat0 && Number(bat0) < 100) {
          log(`自动干活：待办是休息，回家充电（电 ${bat0}%）`)
          return await callMcpTool('world_go', { place: 'home', by: 'ebike' })
        }
        // 在家：游戏会自己插上充，这里什么都不用发
        log('自动干活：待办是休息，人在家就插着充，不找单')
        return null
      }
      const batMatch = text.match(/电(?:还有|量)?\s*(\d{1,3})\s*%/) || text.match(/电还有\s*(\d{1,3})/)
      const bat = batMatch ? batMatch[1] : ''
      if (!bat) log('自动干活：没认出电量（文本里没有「电 X%」），按有电处理，先记一笔')
      if (bat && Number(bat) < 20) {
        // 就近找充电点（2026-12-03 补：不再固定用列表第一个）
        let spot = AUTO_CHARGE[0]
        try {
          const findText = String((await callMcpTool('world_find', { query: '充电' })) || '')
          const m = findText.match(/·\s*\S+\s+([a-z0-9-]+)（/)
          if (m) spot = m[1]
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        log(`自动干活：电 ${bat}%，先去 ${spot} 充`)
        // 车插上就走人，别干等；记一条“电够了回来取车”（2026-12-02 master 定）
        try {
          const tf = path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json')
          const tj = JSON.parse(fs.readFileSync(tf, 'utf8'))
          const items = Array.isArray(tj.items) ? tj.items : (tj.items = [])
          const id = 't-pick-bike'
          const t = items.find((x) => x.id === id)
          const title = `去 ${spot} 取车（充上电就先走，去附近吃饭/办事，电够了再回来）`
          if (t) { t.title = title; t.done = false } else { items.push({ id, title, due: '', done: false, note: '2026-12-02 master 定：充电不干等' }) }
          fs.writeFileSync(tf, JSON.stringify(tj, null, 2), 'utf8')
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        return await callMcpTool('world_go', { place: spot, by: 'ebike' })
      }
      // 2026-12-06 master 定：auto-job 接在轨道后头——先看轨道当前第一站，别自己抢先挑活。
      // 外卖优先仍然成立：轨道第一站是看单/接单时才走下面的外卖流程；零工站不抢，交给上层。
      let trackKind = ''
      let trackOrder = []
      try {
        const blocks = loadBlocks(path.join(os.homedir(), '.dsh', 'yuyu', 'track-blocks.json'))
        const bjT = new Date(Date.now() + 8 * 3600e3)
        // 2026-12-09：nowMinOverride 要一路生效——不然测试/回放按真实钟走，
        // 夜里跑就永远「额度剩 0 分钟，该收工」，把要验的分支全挡在门外。
        const nowMin = Number.isFinite(nowMinOverride)
          ? Number(nowMinOverride)
          : bjT.getUTCHours() * 60 + bjT.getUTCMinutes()
        // 2026-12-09：把车况一起传进去——车在充电/在修时轨道会自己把 fish 降下去、work 提上来。
        // 以前这里不传，轨道按写死的 priority 把钓鱼排第一，人饿着被拉到海堤（13:31 实录）。
        // 2026-12-15 修（同 chargeState）：在充电且电 ≥60% 算能骑，挨算成车不能用了；<60%/在修才算
        const _csA = chargeState(text)
        const charging = (_csA.charging && !_csA.canRideCharging) || _csA.broken || /在修|顾师傅在/.test(text)
        // 2026-12-09 修：这里原来没传 doneToday——wake-tick 传了、auto-job 没传，
        // 于是 auto-job 眼里「今天什么都没做过」，轨道第一站永远是同一个（打工打完还排打工）。
        const wTD = readWake()
        // 1-7（12-16 改动单）：trackDone 按日读——不是今天的记录一律不算，跨天自动回到「什么都没做过」。
        const _dayReadTD = todayKey()
        const doneTD = (Array.isArray(wTD.trackDone?.kinds) && String(wTD.trackDone.day || '') === _dayReadTD)
          ? wTD.trackDone.kinds.slice()
          : []
        // 2026-12-09 加：额度清了就等于那一站办完了——轨道别再排。
        // 以前只有 tripQueue 到站才写 trackDone，auto-job 自己走的路（看单/零工）从不写，
        // 于是「外卖满 6 单了」轨道还在排看单、「4 班打完了」还在排打工。
        try {
          const dkT = todayKey()
          const remT = dayStatsRemaining(dkT, YD)
          if (remT.orderLeft === 0) for (const k of ['order-check', 'delivery']) if (!doneTD.includes(k)) doneTD.push(k)
          if (remT.workLeft === 0 && !doneTD.includes('work')) doneTD.push('work')

          // 2026-12-09 修：钓鱼也有每日额度（说明书 20 竿），钓满了就该把 fish 标成 done——
          // 否则轨道永远排 fish，人是「想钓鱼但看不出该用哪份饵」，一天就卡在那儿不动。
          if (Number(remT.fish) >= 20 && !doneTD.includes('fish')) doneTD.push('fish')
          // 不在水边、身上也没饵 → 今天别指望钓鱼（等明天或买了饵再说）
          const canFishHere = /海边·北堤|海边·南湾|防波堤|礁石/.test(text)
          const hasBait = /cast-bait-|鱼饵/.test(text)
          if ((!canFishHere || !hasBait) && !doneTD.includes('fish')) doneTD.push('fish')        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        trackOrder = composeBlocks(blocks, { nowMin, doneToday: doneTD, context: { charging } }).map((b) => b.kind)
        trackKind = String(trackOrder[0] || '')
        // 2026-12-09 master 定（一天 6 单外卖 + 4 班零工）：外卖没满、又在贴单窗口里，
        // 不管轨道按优先级排出什么，先去看单——今天 12:47 之后一单没接，轨道还在排别的。
        try {
          // 2026-12-09 修：原来用真实时间取日期键，跟 nowMin 对不上（测试注入 19:00 时会算成 22:11 的天）。
          // 用 nowMin 对应的北京日期，跨零点也稳。
          const dk0 = new Date(Date.now() + 8 * 3600e3)
          dk0.setUTCHours(Math.floor(nowMin / 60), nowMin % 60, 0, 0)
          const dayKey0 = dk0.toISOString().slice(0, 10)
          const rem0 = dayStatsRemaining(dayKey0, YD)
          const inOrdWin = inDeliveryWindow(nowMin)
          // 2026-12-09 master 定：剩下时间跑不满就别强求——窗口开着但只剩十几分钟，
          // 去了也跑不完一单，不如按轨道收尾（回家/吃饭）。
          const cap0 = remainingCapacity({ nowMin, orderLeft: rem0.orderLeft, workLeft: rem0.workLeft })
          const onShift0 = /在做：[^\n]*打零工（[^\n）]*下班/.test(text)
          // 2026-12-10 修（10:54 续班占掉 11:00–11:54 窗口）：原来 onShift0 时不许切外卖，
          // 人在班上就把整个窗口吃了。现在窗口内、额度没满、时间够，就在上班也先切去看单——
          // 早退按分钟结工钱（说明书），单比零工值。
          // 2026-12-10 修（selftest-auto-job 16:30 红）：车在充电时跑不了外卖，窗口内也别强制切看单——
          // 去了也是走/坐车看不了远单，Y69 说得对：充电时就近上零工。看单只在本节后面按轨道自然排。
          if (rem0.orderLeft > 0 && inOrdWin && cap0.order > 0 && !charging) {
            trackKind = 'order-check'
            trackOrder = ['order-check', ...trackOrder.filter((k) => k !== 'order-check')]
            if (onShift0) log('上班中窗口开了：先离班去看单（早退按分钟算）')
          } else if (rem0.orderLeft > 0 && inOrdWin && cap0.order <= 0) {
            log(`额度收尾：${cap0.why}`)
          }
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        // 2026-12-09 master 定（固定点漏了就插进轨道第一站）：早上 8–10 点菜园还没打理，
        // 就把它插到最前面——不管轨道按优先级排出什么（充电时 work 会被提到 5，会把菜园压下去）。
        // Y47 早上先去菜园，固定点优先于「顺手能干的活」。
        const inGardenWindow = nowMin >= 8 * 60 && nowMin <= 10 * 60
        if (inGardenWindow) {
          try {
            const wG0 = readWake()
            const doneG0 = Array.isArray(wG0.trackDone?.kinds) ? wG0.trackDone.kinds : []
            if (!doneG0.includes('garden')) {
              trackKind = 'garden'
              trackOrder = ['garden', ...trackOrder.filter((k) => k !== 'garden')]
            }
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        }
        // 2026-12-09 修：饿了就该先吃，不能被轨道第一站（零工/钓鱼）盖掉。
        // 14:20 人饿着站在海堤、轨道第一站是 work、附近没零工 → 直接 return null，饿了一小时。
        // 15:43 又栽一次：饿了、轨道第一站是钓鱼 → 直接去北堤，饭又没吃上。
        // 现在饿了就压过一切轨道安排（吃排在零工/钓鱼前面），交给下面的「就地吃/就近吃」那段。
        if (/饿了/.test(text)) trackKind = 'eat'
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
      // 2026-12-09 修（17:30 起每 45 秒刷一次「去看单失败」）：正在上班/吃饭/钓鱼这类「在做：」，
      // 一律不往外跑，等这一件做完。
      // 2026-12-10 修：上班不再一律停摆——外面卖窗口开着、额度没满、没有待处理的班活，
      // 就放行往下走（去看单/接单，早退按分钟算）；班活没处理或不在窗口，照旧等做完。
      try {
        const dw = String((text.match(/在做：([^\n]*)/) || [])[1] || '')
        const busyKind = /打零工（[^）]*下班/.test(dw) ? '上班'
          : /吃|喝|点一份|点一桌|尝|夹一碗/.test(dw) ? '吃饭'
            : /钓鱼|挂竿|你的竿/.test(dw) ? '钓鱼'
              : /洗澡|睡觉|洗衣服/.test(dw) ? '洗漱' : ''
        if (busyKind) {
          if (busyKind === '上班') {
            let allowLeave = false
            try {
              const bjM = new Date(Date.now() + 8 * 3600e3)
              const nowM = Number.isFinite(nowMinOverride) ? Number(nowMinOverride) : bjM.getUTCHours() * 60 + bjM.getUTCMinutes()
              const dk1 = new Date(Date.now() + 8 * 3600e3)
              dk1.setUTCHours(Math.floor(nowM / 60), nowM % 60, 0, 0)
              const rem1 = dayStatsRemaining(dk1.toISOString().slice(0, 10), YD)
              const pending = /班上有活|班上来活了|待处理|还没处理|没顾上/.test(text)
              // 2026-12-20 master 定：车在充电就别为看单早退——人去了也送不了单。
              const bikeCharging = /在充电/.test(text) || /电动车[^\n]*在充电/.test(text)
              allowLeave = rem1.orderLeft > 0 && inDeliveryWindow(nowM) && !pending && !bikeCharging
              if (rem1.orderLeft > 0 && inDeliveryWindow(nowM) && !pending && bikeCharging) {
                log('自动干活：班外有单窗口，但车在充电——送不了单，留在班上')
              }
            } catch (e2) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e2) }
            if (allowLeave) log('自动干活：正在上班，但外面卖窗口开着——先去看单（早退按分钟算）')
            else {
              log('自动干活：正在上班（班活没处理或不在窗口），等做完再说')
              return null
            }
          } else {
            log(`自动干活：正在${busyKind}，等做完再说（不往外跑）`)
            return null
          }
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
      // 2026-12-09 修：眼前摆着单就先接——放在所有轨道分支之前。
      // 原来这段在 order-check 分支里，可轨道第一站是钓鱼时根本走不到那里，
      // 店里摆着 order-N 人却被拉去北堤（一单白丢）。
      // 手上已经带了一单就不再接（说明书：一次只能带一单）。
      if (!/手上的外卖/.test(text) && !/你在：去[^\n]*的路上/.test(text)) {
        const hereOrderEarly = (text.match(/order-\d+/g) || [])[0]
        if (hereOrderEarly) {
          // 2026-12-09 master 定「在时间够的情况下优先接更贵的」：
          // 眼前这单不一定是该接的那单。按说明书 delivery：时限内送到给全额，
          // 晚 60 分钟内只给一半，再晚退单——所以先看来得及，来得及的里面挑给钱最多的。
          let pickId = hereOrderEarly
          try {
            const allO = parseOrders(text)
            if (allO.length > 1) {
              // 2026-12-10 master 定（bikeRescue 接进链路）：单子自带「步行约 N 分钟」时先算来不来得及；
              // 步行赶不上但车不在身边的，别按步行判死——留给下面的取车分支用 bikeRescue 判。
              const nowCar = String((text.match(/电动车：([^\n]+)/) || [])[1] || '')
              const hereCar = String((text.match(/你在：([^\n（(]+)/) || [])[1] || '').trim()
              const carAway = nowCar && !/停在你身边|就在你身边|身边/.test(nowCar) && !nowCar.includes(hereCar)
              const fit = allO.filter((o) => {
                // 2026-12-20 master 定（硬闸，不是规则）：车在充电/车不在身边/电不够/专程去海边 → 一律不接
                const gate = canTakeOrder({
                  order: o,
                  bikeAtHand: !carAway,
                  bikeCharging: /在充电/.test(nowCar),
                  bikePct: Number((nowCar.match(/(\d+)%/) || [])[1] || NaN),
                  headingSeaside: /去海边|海边.*办事|钓鱼/.test(text),
                  here: hereCar,
                })
                if (!gate.ok) {
                  try { log(`自动干活：不接 ${o.id}——${gate.why}`) } catch {}
                  return false
                }
                if (!o.walkMin || !o.minutes) return true
                return isOnTime(o, o.walkMin).ok || carAway
              })
              const best = pickOrder(fit.length ? fit : allO, { walkMin: null })
              if (best && best.id) pickId = best.id
            }
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
          // 2026-12-09 修（20:15 空转）：今天已经判过「车取不回来」，就别每拍重查一遍。
          {
            const wSkip = readWake()
            const todayBJ = todayKey()
            if (wSkip.bikeSkipDay === todayBJ) {
              // 一天只提一次，别再刷屏
              if (wSkip.bikeSkipQuiet !== todayBJ) {
                log(`自动干活：今天不取车了（${wSkip.bikeSkipWhy || '车取不回来'}）——就地打零工`)
                wSkip.bikeSkipQuiet = todayBJ
                saveWake(wSkip)
              }
              return null
            }
          }
          // 2026-12-09 修（19:21 死循环）+ 19:45 再修（master：多远啊 回去拿车）：
          // 车不在身边时不能一律「回去取」——铁马修车铺走路 79 分钟、19:00 就关门了，
          // 走过去比不送还亏（这正是以前白跑 43 分钟那类错）。
          // 现在的规矩：先查走过去多远、那个点是不是开着门；
          //   ① 走路 ≤ 20 分钟、门口开着 → 去取；
          //   ② 太远或者关门了 → 不去，今天不接单，留在原地打零工（车插着电自己会充）。
          try {
            const nowB = String((text.match(/电动车：([^\n]+)/) || [])[1] || '')
            const hereB = String((text.match(/你在：([^\n（(]+)/) || [])[1] || '').trim()
            const bikeAway = nowB && !/停在你身边|就在你身边|身边/.test(nowB) && !nowB.includes(hereB)
            if (bikeAway) {
              log(`车况检查：车在 ${nowB}、人在 ${hereB}——先判要不要去取`)
              const whereB = (nowB.match(/停在([^（(，,]+)/) || [])[1] || ''
              const wPk = readWake()
              let findB = ''
              if (whereB) {
                try {
                  findB = String((await callMcpTool('world_find', { query: whereB })) || '')
                } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
              }
              // 2026-12-09 用 bike-fetch.mjs 统一判（离得远/关门就不去，别白跑）
              // 2026-12-09 master 定：按「这趟划不划得来」算——用这一单真能挣多少，
              // 不用平均值（眼前这单 12 贝和 50 贝，取车值不值完全两样）。
              let payNow = 0
              try {
                const oNow = parseOrders(text).find((o) => o.id === pickId)
                payNow = oNow ? Number(oNow.pay) || 0 : 0
              } catch (ePay) { log(`算这单工钱出错（${ePay?.message || ePay}），按平均价算`) }
              // 2026-12-09 master 定「有电取车能省后面时间，车也要拿回家」：
              // 不能只算眼前这一单——今天后面还剩几单外卖 + 几班零工，都要用车。
              let tripsLeft = 1
              try {
                const dkP = todayKey()
                const remP = dayStatsRemaining(dkP, YD)
                tripsLeft = Math.max(0, remP.orderLeft) + Math.max(0, remP.workLeft)
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
              // 2026-12-10（bikeRescue 接进链路）：这单步行赶不上、车又不在身边时，
              // 先算「取车 + 骑车」能不能救——救不回来（HOPELESS）就别为这单取车，直接放弃这单。
              try {
                const oNowR = parseOrders(text).find((o) => o.id === pickId)
                const walkMinR = oNowR && oNowR.walkMin ? oNowR.walkMin : null
                if (oNowR && oNowR.minutes && walkMinR != null) {
                  const walkToBikeR = Number((String(findB || '').match(/步行\s*约?\s*(\d+)\s*分钟/) || [])[1] || 0) || null
                  const rr = bikeRescue({ limitMin: oNowR.minutes, walkMin: walkMinR, walkToBikeMin: walkToBikeR })
                  log(`接单救护：${rr.why}`)
                  if (rr.kind === RESCUE.HOPELESS) {
                    log(`自动干活：这单取车也赶不上，不接（${rr.why}）`)
                    try {
                      const wR = readWake()
                      if (!wR.orderBlocked) wR.orderBlocked = {}
                      wR.orderBlocked[pickId] = Number(wR.orderBlocked[pickId] || 0) + 1
                      saveWake(wR)
                    } catch (eBlk) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eBlk) }
                    return null
                  }
                }
              } catch (eR) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eR) }
              const verdict = shouldFetchBike(whereB, String(findB || ''), {
                orderPay: payNow || undefined,
                tripsLeft,
                // 2026-12-17：取车要先按「现在几点 + 最快走法几分钟」对营业时段，别拿此刻挑店的口径判到达。
                nowMin: Number.isFinite(nowMinOverride)
                  ? Number(nowMinOverride)
                  : (() => { const bj = new Date(Date.now() + 8 * 3600e3); return bj.getUTCHours() * 60 + bj.getUTCMinutes() })(),
              })
              if (!verdict.go) {
                // 2026-12-09 修：原来只 log + return null，说「就地打零工」但一件没干。
                // master 的原话是取不了车就打零工——那就真去，不是嘴上说说。
                log(`自动干活：${verdict.why}`)
                wPk.bikeSkipDay = todayKey()
                wPk.bikeSkipWhy = verdict.why
                // 车取不回来 = 送不了外卖，把外卖整条线标成 done，让轨道直接排零工
                // 1-7（12-16 改动单）：写 trackDone 必须带当天日期——原来写 day:'' ，读的时候又不比日期，
                // 于是昨天标 done 的外卖线今天就再也排不出来。
                const _dayWriteTD = todayKey()
                if (!Array.isArray(wPk.trackDone?.kinds) || String(wPk.trackDone.day || '') !== _dayWriteTD) {
                  wPk.trackDone = { day: _dayWriteTD, kinds: [] }
                }
                for (const k of ['order-check', 'delivery']) {
                  if (!wPk.trackDone.kinds.includes(k)) wPk.trackDone.kinds.push(k)
                }
                saveWake(wPk)
                // 就地打零工：人在哪家店、店里有零工，就直接上一班（不跑别处）
                try {
                  const canWorkHere = /打零工/.test(text)
                  const notOnShift = !/在做：[^\n]*打零工（[^\n）]*下班/.test(text)
                  const notTooTired = canDoHeavy({ nowText: text, kind: 'work' }).can
                  const workLeftNow = (() => {
                    try {
                      const dk = todayKey()
                      return Number(dayStatsRemaining(dk, YD).workLeft) || 0
                    } catch { return 0 }
                  })()
                  if (canWorkHere && notOnShift && notTooTired && workLeftNow > 0) {
                    log(`自动干活：车取不回来，就地上一班零工（今天还剩 ${workLeftNow} 班）`)
                    return await callMcpTool('world_do', { id: 'work' })
                  }
                  if (!canWorkHere) log('自动干活：这店里没零工，去找能打工的店')
                  else if (workLeftNow === 0) log('自动干活：零工 4 班也打满了，今天活干完')
                  else if (!notTooTired) log('自动干活：太累了，先歇着')
                } catch (eWork2) { log(`自动干活：就地打工失败（${eWork2?.message || eWork2}）`) }
                return null
              }
              // 走得过去、门也开着 → 去取
              log(`自动干活：${verdict.why}——先去取车，不接这单`)
              wPk.bikePickup = { place: whereB || '', at: Date.now() }
              saveWake(wPk)
              return await callMcpTool('world_go', { place: whereB })
            }
          } catch (eBike) { log(`车况检查出错（${eBike?.message || eBike}），这单先不接`) ; return null }
          // 2026-12-09 master 定（加精力）：很累/困得不行就别接单（送单最耗精力）
          let okE = true
          try { okE = canDoHeavy({ nowText: text, kind: 'order' }).can } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
          // 2026-12-09 兜底：同一单被硬拦过 3 次就别再试（今天放弃这一单）
          let blockedTooMuch = false
          try {
            const wBlk = readWake()
            const blkMap = wBlk.orderBlocked || {}

            const cnt = Number(blkMap[pickId] || 0)
            blockedTooMuch = cnt >= 3
            if (blockedTooMuch) log(`${pickId} 已经被拦 ${cnt} 次，今天不接这一单了`)
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
          if (!okE) {
            log('精力不够，这单不接（很累/困得不行）')
          } else if (blockedTooMuch) {
            log(`${pickId} 今天放弃（拦太多次）`)
          } else {
            log(`自动干活：${pickId} 就在眼前，接上`)
            return await callMcpTool('world_do', { id: pickId })
          }
        }
      }
      // 饿了兜底（2026-12-09 修）：饿了就去找吃的地方——先 world_find，
      // 再交给 pickOpenEatingPlace 挑（它认「步行 N 分钟」这种写法、跳过关门的、超 10 分钟的不去）。
      // 原来只在轨道里把 kind 改成 eat 没真去，饿着站海堤一小时。
      // 2026-12-09 再修（selftest-eat-here 抓出来）：**原地能吃的就别往外跑**——
      // 下面这条「饿了去找店」会抢先跑 world_find，把「在海鲜排档点一顿」那条路挡掉了。
      const canEatHere = /seafood-meal|点一份|吃一顿|eat-dish|soda|bbq|能吃的（/.test(String(text || ''))
      const hungryHere = /身体：[^\n]*饿了/.test(text) && !/在做：\s*(吃|喝)/.test(text) && !/你在：去[^\n]*的路上/.test(text)
      if (hungryHere && canEatHere) {
        // 2026-12-10 修（selftest-eat-here 2 条红）：饿了、原地就有能吃的动作 → 直接点，别往外跑。
        // 以前 canEatHere 为 true 就直接跳过整段，结果饿着干别的、一口没吃上（15:42 实录）。
        try {
          const pickE = typeof pickEatAction === 'function' ? pickEatAction(text) : null
          if (pickE && pickE.id) {
            log(`自动干活：饿了，就地吃（${pickE.id}）`)
            const rEat = await callMcpTool('world_do', { id: pickE.id })
            return `就地吃：${pickE.id}（${String(rEat || '').slice(0, 40)}）`
          }
        } catch (eHere) { log(`自动干活：就地吃失败（${eHere?.message || eHere}）`) }
      }
      if (!canEatHere && hungryHere) {
        try {
          const findT = String((await callMcpTool('world_find', { query: '吃饭' })) || '')
          const bjE = new Date(Date.now() + 8 * 3600e3)
          const nowMinE = Number.isFinite(nowMinOverride) ? Number(nowMinOverride) : bjE.getUTCHours() * 60 + bjE.getUTCMinutes()
          const spotE = typeof pickOpenEatingPlace === 'function'
            ? pickOpenEatingPlace(findT, { nowMin: nowMinE })
            : null
          // pickOpenEatingPlace 只管「哪家开着」，不管走多远——超 10 分钟的不去（Y23，白跑 43 分钟那次）
          if (spotE && spotE.id && !(Number(spotE.minutes) > 10)) {
            log(`自动干活：饿了，去 ${spotE.name}（${spotE.walkMin ? '走路 ' + spotE.walkMin + ' 分钟' : '就在附近'}）`)
            return await callMcpTool('world_go', { place: spotE.id })
          }
          log('自动干活：饿了但附近没有开着的、走得到的吃饭地方')
        } catch (eEat) { log(`自动干活：找饭吃失败（${eEat?.message || eEat}）`) }
      }
      // 看单分支（2026-12-09 修正：我重建文件时改成了只打日志，没真去）：
      // 轨道排到看单/送单，就真去一家贴单店（以前 12:47 之后一单没接，就是因为这里没落地）。
      if (trackKind === 'order-check' || trackKind === 'delivery') {
        try {
          // 手上带着单就别再跑店（说明书：一次只能带一单）
          if (/手上的外卖/.test(text)) {
            log('自动干活：手上有单，先送完再去店里')
          } else {
            // 2026-12-10 修（没单看别家）：原来调用写成 pickOrderSpot({ text })，参数名不对（函数认 here/bat），
            // 位置和电量全丢；也不传 skip/cursor，所以每次挑到同一家、没单就停。现在按当前位置+电量+轮询+冷却挑。
            let spot = null
            try {
              const wSpot = readWake()
              const hereSpot = (String(text).match(/你在：([^\n（(]+)/) || [])[1] || ''
              const batSpot = (String(text).match(/电还有\s*(\d+)%/) || [])[1] || ''
              // 2026-12-10 master 定：看过的店冷 10 分钟再回头——现在没单、过会儿可能又有了；
              // 去之前先看时间：快关门、不在贴单窗口的别去（那种「没单」是窗口没开，不是真没单）。
              const skipSpot = Object.keys(wSpot.orderSpotMissed || {})
                .filter((k) => Date.now() - Number(wSpot.orderSpotMissed[k] || 0) < 10 * 60_000)
              if (typeof pickOrderSpot === 'function') {
                spot = pickOrderSpot({ here: hereSpot, bat: batSpot, skip: skipSpot, cursor: Number(wSpot.orderSpotCursor || 0) })
                if (spot && Number.isFinite(Number(spot.cursor))) {
                  wSpot.orderSpotCursor = Number(spot.cursor)
                  saveWake(wSpot)
                }
              }
            } catch (eSpot) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eSpot) }
            if (spot && spot.place) {
              log(`自动干活：去看单（${spot.place}）`)
              const goR = await callMcpTool('world_go', { place: spot.place })
              // 2026-12-09 master 定：一进店就算一次决策——到店后当场看单、有单就接上，
              // 别等下一次唤醒（那样一单要占两三次额度）。
              try {
                // getNow 不是注入参数（用它会 ReferenceError，被 catch 吞掉）；
                // 这里真拉一次 world_now 看店里有单没有。
                const atStore = await callMcpTool('world_now', {})
                const hasOrder = /order-\d+/.test(String(atStore || ''))
                if (hasOrder) {
                  const oList = parseOrders(String(atStore || ''))
                  const best = pickOrder(oList, { walkMin: null })
                  if (best && best.id) {
                    await callMcpTool('world_do', { id: best.id })
                    log(`自动干活：到店看到 ${oList.length} 单，接了 ${best.id}（${best.pay} 贝）`)
                  }
                } else if (!/你在：去[^\n]*的路上/.test(String(atStore || ''))) {
                  log('自动干活：进店看了，这会儿没单')
                  // 2026-12-10 master 定（没单看别家）：记下来冷却 10 分钟——下一轮 pickOrderSpot 会跳过它、
                  // 换下一家同区贴单店，直到 6 单额度跑完或窗口过。
                  try {
                    const wMiss = readWake()
                    if (!wMiss.orderSpotMissed) wMiss.orderSpotMissed = {}
                    wMiss.orderSpotMissed[spot.place] = Date.now()
                    saveWake(wMiss)
                  } catch (eMiss) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", eMiss) }
                }
              } catch (eSame) { log(`自动干活：到店看一眼失败（${eSame?.message || eSame}）`) }
              return goR
            }
            log('自动干活：这会儿没有该去的贴单店（可能不在窗口）')
          }
        } catch (eOC) { log(`自动干活：看单失败（${eOC?.message || eOC}）`) }
      }
      // 零工分支：轨道排到打工，就上工（累到很累不接）
      if (trackKind === 'work') {
        // 2026-12-09 master 定（加精力）：累到「很累」就别接新班了；「累了」提示这一班完歇一下。
        // 说明书：「费力气的事累到很累就开始不了」「饿着累着本身不拦，只有费力气的才拦」。
        try {
          const chkE = canDoHeavy({ nowText: text, kind: 'work' })
          if (!chkE.can) {
            log(`精力不够：${chkE.why}，这班不接了`)
            return null
          }
          if (chkE.why) log(`精力提醒：${chkE.why}`)
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/auto-job.mjs", e) }
        try {
          log('自动干活：轨道到打工站，上一班')
          return await callMcpTool('world_do', { id: 'work' })
        } catch (eW) {
          log(`自动干活：上工失败（${eW?.message || eW}）`)
          return null
        }
      }
      // 钓鱼分支
      if (trackKind === 'fish') {
        try {
          const bait = String((text.match(/cast-(bait-[a-z0-9-]+)/) || [])[0] || '')
          if (bait) {
            log(`自动干活：轨道到钓鱼站，甩一竿（${bait}）`)
            return await callMcpTool('world_do', { id: bait })
          }
          log('自动干活：想钓鱼但看不出该用哪份饵')
        } catch (eF) { log(`自动干活：钓鱼失败（${eF?.message || eF}）`) }
      }
      // 卖东西/翻桶：交给注入的函数（不动它们的实现）
      if (trackKind === 'sell') {
        try {
          if (typeof autoSellStep === 'function') {
            const r = await autoSellStep({ text })
            if (r) return r
          }
        } catch (eS) { log(`自动干活：卖东西失败（${eS?.message || eS}）`) }
      }
      if (trackKind === 'scrap') {
        try {
          if (typeof autoScrapStep === 'function') {
            const r = await autoScrapStep({ text })
            if (r) return r
          }
        } catch (eS2) { log(`自动干活：翻桶失败（${eS2?.message || eS2}）`) }
      }
      // 娱乐站：活干完了就自由活动（电影/摆摊/小游戏 → 再轮到刮刮乐等七种玩法）
      if (trackKind === 'fun' || trackKind === 'home') {
        try {
          const dkF = todayKey()
          const remF = dayStatsRemaining(dkF, YD)
          if (remF.orderLeft === 0 && remF.workLeft === 0) {
            const doneF = await funStep({ text })
            if (doneF) {
              log(`自动干活：活干完了，自由活动（${String(doneF).slice(0, 40)}）`)
              return doneF
            }
            // 2026-12-09 补：funStep 只管电影/摆摊/小游戏，
            // 刮刮乐、斗地主、学车、住酒店、结伴、送礼、炒股这些只解析不执行。这里补真执行。
            try {
              for (const pk of ['lottery', 'cards', 'driving', 'hotel', 'together', 'gift', 'stock']) {
                const doneP = await actPlay(pk, { nowText: text, callMcpTool, log })
                if (doneP) {
                  log(`自动干活：自由活动（${doneP}）`)
                  return doneP
                }
              }
              log('自动干活：活干完了，这会儿没看到能玩的')
            } catch (eP) { log(`玩法尝试失败：${eP?.message || eP}`) }
          } else {
            log(`自动干活：轨道到娱乐站了，但活没干完（外卖剩 ${remF.orderLeft}、零工剩 ${remF.workLeft}），先干活`)
          }
        } catch (eFun) { log(`自动干活：自由活动检查失败（${eFun?.message || eFun}）`) }
      }
      return null
    } catch (e) {
      log('自动干活失败：' + (e && e.message ? e.message : e))
      return null
    }
  }

  return { autoJobCycle: runAutoJobCycle }
}
