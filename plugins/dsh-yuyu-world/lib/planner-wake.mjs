// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 排程唤醒（今天排的活 → 唤醒到点项 / 社交提示）2026-12-03 从 index.js 拆出
 * 依赖排程模块和唤醒读写，由 index.js 注入。
 */

export function makePlannerWake({
  clockMinutes,
  readWake,
  saveWake,
  readState,
  planToday,
  readTodayPlan,
  plannerPaths,
  // 2026-12-03 拆分漏接的依赖（缺了 planner 分支就会 ReferenceError）
  loadPlannerConfig,
  mergePlanWakeAt,
  minToClock,
  plannerStatusLine,
  // 2026-12-04 修：callMcpTool 也漏接了——planner 排程要 world_find 查营业时间，
  // 缺这个参数 planToday 一跑就 ReferenceError，排程全失败（日志「callMcpTool is not defined」）。
  callMcpTool,
  log = () => {},
}) {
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
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/planner-wake.mjs", e) }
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

  return {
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
  }
}
