// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../../_shared/silent.mjs'

/**
 * dsh-slim-context · 上下文占用告警（原 dsh-ctx-alert，2026-12-03 并入）
 * 真实占用（tokenMeter/会话文件）、压缩轮次、阈值分级推送；跟 slim-context 自己的 meter
 * 各量各的，这里保持原逻辑不动，只是换个家。
 */
/**
 * dsh-ctx-alert — 真实上下文占用告警
 *
 * 为什么有它：以前「上下文快满了」是模型自己按根页规矩喊的，喊的数跟界面右下角对不上
 * （界面 35%、模型说 74%）。这里统一用真实 token 占用（优先 tokenMeter.contextPressure，
 * 拿不到就照 context-check.mjs 读会话文件），再数压缩轮次、按轮次+阈值只提醒一次。
 *
 * 规则（master 2026-11-27 定）：
 *   - 一次占用回落 ≥ dropPoints（默认 15 点）算压缩一轮；
 *   - 倒数第二轮（round == maxRounds-1，默认第 2 轮）到 penultRoundPct（70%）告警；
 *   - 最后一轮（round >= maxRounds，默认第 3 轮）到 lastRoundPct（60%）告警；
 *   - 同一轮同一阈值只提醒一次；告警通过 dsh-notify 推回发起会话（在哪问的在哪回）。
 *
 * 配置：<工作区>/.ctx-alert-config.json（默认 <工作区> = ~/.dsh/im）
 * 状态：<工作区>/state/ctx-alert.json；日志 state/ctx-alert.log；历史 shared/历史/<当月>.md
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { workspaceDir, paths, loadConfig } from './config.mjs'
import { measure } from './measure.mjs'
import { createEngine } from './engine.mjs'
import { pushAlert } from './push.mjs'
import { appendLog, readState, shortId } from './store.mjs'
import { installPeriodic } from './periodic.mjs'
import {
  costOfUsage,
  costVerdict,
  readChainHints,
  fmtCny,
  pickMainRounds,
  subagentHint,
} from './cost.mjs'
import { recordCost } from './costlog.mjs'
import { tagRecentForRecall } from '../handoff-tags.mjs'


const CFG_TTL_MS = 5000

// 费用口径的体检数据（只算主会话以后，剔了多少、最后告警多少，都记这儿）
const costHealth = {
  at: null,
  sessionId: null,
  subagentRatio: null,
  droppedRounds: 0,
  droppedCost: 0,
  reverted: false,
  avgCny: null,
  sampled: 0,
  alerted: false,
  level: null,
  lastAlertAt: null,
  lastAlertCny: null,
  lastAlertLevel: null,
}

/** 体检：上次数剔除比例 + 最后一次告警值（selftest / 面板都能读） */
export function ctxAlertHealth() {
  try {
    return { ok: true, ...costHealth }
  } catch {
    return { ok: false }
  }
}

export function registerCtxAlert(ctx = {}) {
  const workspace = workspaceDir()
  const P = paths(workspace)

  // 探针（2026-12-02 master 定）：启动时把解析到的工作区/状态路径记一笔，并真写一次测试文件。
  // 写不进去就留痕到 tmp，别再出现"插件在跑但状态一直不更新、又查不出为什么"的情况。
  try {
    const probeFile = path.join(path.dirname(P.state), 'ctx-alert-probe.json')
    fs.mkdirSync(path.dirname(probeFile), { recursive: true })
    fs.writeFileSync(probeFile, JSON.stringify({ at: new Date().toISOString(), workspace, state: P.state, log: P.log }, null, 2), 'utf8')
    appendLog(P.log, `探针：工作区 ${workspace}，状态 ${P.state}，写入正常`)
  } catch (e) {
    const msg = `探针失败：${e?.message || e}（工作区 ${workspace}，状态 ${P.state}）`
    try { appendLog(P.log, msg) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
    try { fs.writeFileSync(path.join(os.tmpdir(), 'dsh-ctx-alert-probe-error.log'), msg + '\n', 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
  }


  let cfg = loadConfig(workspace)
  cfg._sessionsRoot = P.sessionsRoot
  let cfgAt = Date.now()

  function getCfg() {
    if (Date.now() - cfgAt > CFG_TTL_MS) {
      try {
        cfg = loadConfig(workspace)
        cfg._sessionsRoot = P.sessionsRoot
        cfgAt = Date.now()
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
    }
    return cfg
  }

  let agentsRef = null
  try {
    ctx.inject(['agents'], (c) => {
      try {
        agentsRef = c.get('agents') || null
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
    })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }

  const engine = createEngine({
    P,
    getCfg,
    getAgents: () => agentsRef,
    push: ({ text, sessionId }) =>
      pushAlert({ workspace, inboxDir: P.inbox, agents: agentsRef, text, sessionId }),
  })

  function service(n) {
    try {
      return ctx.get?.(n) || null
    } catch {
      return null
    }
  }

  function warn(msg) {
    try {
      ctx.logger?.warn?.(`dsh-ctx-alert: ${msg}`)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
  }

  /** 算一次并交给引擎；返回引擎结果（selftest / 调试可以 await）。 */
  function evaluate(session, eventUsageTokens) {
    const c = getCfg()
    if (!c.enabled) return Promise.resolve({ skipped: '插件关了' })
    const sid = String(session?.id || '')
    if (!sid) return Promise.resolve({ skipped: '没有会话 id' })
    let m
    try {
      m = measure({
        session,
        meter: service('tokenMeter'),
        projections: service('sessionProjections'),
        eventUsageTokens,
        cfg: c,
      })
    } catch (e) {
      warn(`测量失败：${e?.message || e}`)
      return Promise.resolve({ skipped: `测量失败：${e?.message || e}` })
    }
    if (m.pct == null) {
      appendLog(P.log, `会话 ${shortId(sid)} 读不到真实占用（source=${m.source || '无'}），本轮跳过`)
      return Promise.resolve({ sid, skipped: '读不到占用' })
    }
    const p = engine.sample(sid, m)
    // 2026-12-04 master 定：写交接那一下顺手打联想标签——抽最近几轮聊天的因果边写进边库，
    // 不用翻身也能被 memory-find 搜到。只在这一轮真写了交接（r.handoff.ok）时打。
    p.then(async (r) => {
      if (!r || !r.handoff || !r.handoff.ok) return
      try {
        const res = await tagRecentForRecall({
          session,
          pct: Number(r.threshold) || Number(m.pct) || 0,
          log: (line) => appendLog(P.log, line),
        })
        if (res.skipped) appendLog(P.log, `交接联想没打：${res.skipped}`)
      } catch (e) {
        appendLog(P.log, `交接联想出错：${String(e?.message || e)}`)
      }
    }).catch((e) => warn(`处理失败：${e?.message || e}`))
    return p
  }

  // ------------------------------------------------------------ 费用告警
  // 最近 N 轮（默认 5）平均费用超 0.5 元就推；百分比一律读界面同一套采样（state 里最近的 pct）。
  const costRounds = new Map()
  // 2026-11-30 master 定：别按轮报，改成按小时累计。sid -> { start, sum }
  const costHour = new Map()
  const HOUR_MS = 60 * 60 * 1000
  const costAlerted = new Map() // key -> 上次推送时间（毫秒），用于冷却
  let lastCostWrite = 0

  let lastRevertLogAt = 0

  function trackCost(session, event) {
    const c = getCfg()
    const cc = c.costAlert
    if (!cc || cc.enabled === false) return
    const u = event?.data?.usage
    if (!u) return
    const sid = typeof session === 'string' ? session : (session?.id || event?.sessionId || 'unknown')
    const now = Date.now()
    const turn = Number(event?.data?.turn ?? 0)
    const cost = costOfUsage(u, cc.pricePerMillion)
    let arr = costRounds.get(sid) || []
    const prev = arr[arr.length - 1]
    // 子代理识别：带 agent/parent 标记的用强判断；判不准就当主会话（宁可不剔）
    const hint = subagentHint({ session, event, sid, lastTurn: prev ? prev.turn : null })
    if (prev && prev.turn === turn) {
      prev.cost += cost
      prev.calls += 1
      if (hint.isSub) {
        if (hint.sure) {
          prev.subCost = (prev.subCost || 0) + cost
          prev.subCalls = (prev.subCalls || 0) + 1
        } else {
          prev.weakCost = (prev.weakCost || 0) + cost
          prev.weakCalls = (prev.weakCalls || 0) + 1
        }
      }
    } else {
      arr.push({
        turn,
        cost,
        calls: 1,
        ...(hint.isSub ? (hint.sure ? { subCost: cost, subCalls: 1 } : { weakCost: cost, weakCalls: 1 }) : {}),
      })
    }
    const keepMax = Math.max(1, Number(cc.rounds) || 5) * 3
    if (arr.length > keepMax) arr = arr.slice(-keepMax)
    costRounds.set(sid, arr)

    // 落盘：按轮记账（2026-12-01 master 定，每日汇总用）。
    // 2026-12-03 补接上：recordCost 早就写好了，但一直没被调用，账本只有 12-01 两行。
    try {
      recordCost({
        cny: cost,
        calls: 1,
        turn,
        sid,
        inputTokens: Number(u.promptTokens ?? u.inputTokens ?? u.totalTokens ?? 0),
        outputTokens: Number(u.completionTokens ?? u.outputTokens ?? 0),
        reason: 'round',
      })
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }

    // 按小时累计：一小时内这会话一共花多少（跨轮累加，跨小时清零）
    let hour = costHour.get(sid)
    if (!hour || now - hour.start >= HOUR_MS) hour = { start: now, sum: 0 }
    hour.sum += cost
    costHour.set(sid, hour)

    let pct = null
    try {
      const st = readState(P.state)
      const rec = st.sessions?.[sid]
      const samples = Array.isArray(rec?.samples) ? rec.samples : []
      const s = samples[samples.length - 1]
      pct = s && s.pct != null ? s.pct : (rec?.pct ?? null)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }

    const picked = pickMainRounds(arr, cc)
    if (picked.reverted && picked.note && now - lastRevertLogAt > 3_600_000) {
      lastRevertLogAt = now
      appendLog(P.log, `[费用告警] ${picked.note}`)
    }
    const ccMain = { ...cc, rounds: cc.rounds }
    // 文案固定带口径说明：只算主会话；判不准退回时也如实说
    const subNote = cc.excludeSubagents === false ? '' : (picked.reverted ? `子代理判断不准，这次没剔（${picked.note}）` : '子代理已剔除')
    const v = costVerdict({ rounds: picked.keep, pct, cfg: ccMain, hints: readChainHints(workspace), turn, sid, excludeNote: subNote })
    // health 记：这次剔掉多少、最后一次告警值
    try {
      const total = Number(picked.totalCost) || 0
      costHealth.at = new Date().toISOString()
      costHealth.sessionId = sid
      costHealth.subagentRatio = total > 0 ? Math.round((picked.droppedCost / total) * 1000) / 1000 : null
      costHealth.droppedRounds = picked.droppedRounds || 0
      costHealth.droppedCost = Math.round(picked.droppedCost * 1000) / 1000
      costHealth.droppedSureCost = Math.round((Number(picked.droppedSureCost) || 0) * 1000) / 1000
      costHealth.droppedWeakCost = Math.round((Number(picked.droppedWeakCost) || 0) * 1000) / 1000
      costHealth.keptRatio = Math.round((Number(picked.ratio) || 0) * 1000) / 1000
      costHealth.reverted = !!picked.reverted
      costHealth.weakReverted = !!picked.weakReverted
      costHealth.avgCny = Math.round(v.avgCny * 1000) / 1000
      costHealth.sampled = v.sampled
      costHealth.alerted = !!v.alert
      costHealth.level = v.level || null
      if (v.alert) {
        costHealth.lastAlertAt = costHealth.at
        costHealth.lastAlertCny = costHealth.avgCny
        costHealth.lastAlertLevel = costHealth.level
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
    // 按小时这道闸（2026-11-30 master 定）：一小时累计没到线先不报，只记内部状态。
    // capHour = 0 时关掉这道闸，退回原来按轮报。
    const capHour = Number(cc.hourlyCapCny) || 0
    const hourRec = costHour.get(sid)
    const hourSum = hourRec?.sum || 0
    const hourOk = capHour <= 0 || hourSum >= capHour
    if (v.alert && !hourOk) {
      try { appendLog(P.log, `费用到线但按小时还没到（本小时 ${fmtCny(hourSum)} / 线 ${fmtCny(capHour)}），不推`) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
    }
    // 2026-12-03 master 定：成本警告删掉，只记账不推送。想看告警把 costAlert.push 设成 true。
    if (v.alert && hourOk && cc.push === true) {
      // 报了就把本小时累计清掉，免得同小时内每轮都过线再报
      if (hourRec) hourRec.sum = 0
      // 2026-11-30 master 定：告警太频繁、每条都要触发一轮模型，改成冷却——
      // 同一会话同一档位 60 分钟只发一次（原来是每轮一次）。
      const key = `${sid}:${v.level}`
      const lastAt = costAlerted.get(key) || 0
      if (now - lastAt >= 60 * 60 * 1000) {
        costAlerted.set(key, now)
        if (costAlerted.size > 200) costAlerted.clear()
        try {
          void pushAlert({ workspace, inboxDir: P.inbox, agents: agentsRef, text: v.text, sessionId: sid })
        } catch (e) { warn(`费用告警推送失败：${e?.message || e}`) }
        const amount = v.sampled === 1 ? `本轮花费 ${fmtCny(v.avgCny)}` : `最近 ${v.sampled} 轮平均 ${fmtCny(v.avgCny)}/轮`
        appendLog(P.log, `费用告警（${v.level}）：${amount}${v.subNote || ''}`)
        // 报一条事件给联想插件；因/果/标签由它的规则表决定。
        void (async () => {
          try {
            const { recordEvent } = await import('../../lib/causal-client.mjs')
            await recordEvent({
              kind: v.level === 'context' ? 'alert.ctx' : 'alert.cost',
              title: `最近 ${v.sampled} 轮平均 ${fmtCny(v.avgCny)}/轮`,
              source: `ctx-alert:${sid}`,
            })
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
        })()
      }
    }
    try {
      if (v.alert || now - lastCostWrite > 300_000) {
        lastCostWrite = now
        const f = path.join(workspace, '.cost-alert-state.json')
        fs.mkdirSync(path.dirname(f), { recursive: true })
        fs.writeFileSync(f, JSON.stringify({
          at: new Date().toISOString(), sessionId: sid, turn,
          rounds: v.sampled, avgCny: Math.round(v.avgCny * 1000) / 1000,
          avgCalls: Math.round(v.avgCalls * 10) / 10, pct,
          threshold: cc.thresholdCny, level: v.level || null, alerted: !!v.alert,
          subagentRatio: picked.totalCost > 0 ? Math.round((Number(picked.droppedCost) / picked.totalCost) * 1000) / 1000 : null,
          droppedCost: Math.round((Number(picked.droppedCost) || 0) * 1000) / 1000,
          reverted: !!picked.reverted,
          chain: v.chain,
        }, null, 2), 'utf8')
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
  }

  // ---------------------------------------------------------------- 每轮
  // assistant/message 落地后算一次：那时的 usage 就是界面显示的同一套数。
  try {
    ctx.on('session/event', (session, event) => {
      try {
        if (!event || event.type !== 'assistant/message') return
        const total = Number(event.data?.usage?.totalTokens || 0)
        void evaluate(session, Number.isFinite(total) && total > 0 ? total : undefined)
        try { trackCost(session, event) } catch (e) { warn(`费用统计出错：${e?.message || e}`) }
      } catch (e) {
        warn(`会话事件出错：${e?.message || e}`)
      }
    })
  } catch (e) {
    warn(`挂不上 session/event：${e?.message || e}`)
  }

  // ------------------------------------------------------------ 每分钟兜底
  // 空闲会话不会有 assistant/message，这里按状态里记过的会话再算一遍
  // （窗口、压缩都是别的渠道来的，也可能在别的会话里发生）。
  try {
    ctx.effect(
      () => {
        let busy = false
        const tick = () => {
          if (busy) return
          const c = getCfg()
          if (!c.enabled) return
          const sessions = service('sessions')
          if (!sessions || typeof sessions.get !== 'function') return
          let ids = []
          try {
            const state = readState(P.state)
            const now = Date.now()
            ids = Object.entries(state.sessions || {})
              .filter(([, v]) => now - (Number(v?.updatedAt) || 0) < c.activeHours * 3600_000)
              .map(([id]) => id)
          } catch {
            ids = []
          }
          if (!ids.length) return
          busy = true
          try {
            for (const id of ids.slice(0, 8)) {
              let session = null
              try {
                session = sessions.get(id)
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
              if (session) void evaluate(session, undefined)
            }
          } finally {
            busy = false
          }
        }
        const timer = setInterval(tick, Math.max(1, Number(cfg.checkEveryMin) || 1) * 60_000)
        if (timer && typeof timer.unref === 'function') timer.unref()
        return () => clearInterval(timer)
      },
      'dsh-ctx-alert: minute tick',
    )
  } catch (e) {
    warn(`挂不上定时检查：${e?.message || e}`)
  }

  // ------------------------------------------- 定期体检三条（2026-11-30 master 定）
  // slim 归档有没有真裁、工具组有没有空占、上下文基线多少；有可报的点才推一句。
  try {
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const getPct = () => {
      try {
        const st = readState(P.state)
        const sessions = st.sessions || {}
        let newest = null
        for (const rec of Object.values(sessions)) {
          const at = Number(rec?.updatedAt || rec?.at || 0)
          if (!newest || at > Number(newest.updatedAt || newest.at || 0)) newest = rec
        }
        const samples = Array.isArray(newest?.samples) ? newest.samples : []
        const last = samples[samples.length - 1]
        const pct = Number(last?.pct)
        return Number.isFinite(pct) ? pct : NaN
      } catch {
        return NaN
      }
    }
    if (cfg.enablePeriodic !== false) {
      const guard = installPeriodic(ctx, {
        slimLog: path.join(home, '.dsh', 'slim-context', 'slim-context.log'),
        droppedDir: path.join(home, '.dsh', 'slim-context'),
        toolGateStats: path.join(workspace, 'tool-gate-stats.json'),
        logFile: path.join(path.dirname(P.state), 'periodic.log'),
        getPct,
        ...(cfg.periodic || {}),
      })
      ctx.effect(() => () => guard.stop(), 'dsh-ctx-alert: periodic guard')
    }
  } catch (e) {
    warn(`定期体检没挂上：${e?.message || e}`)
  }

  // ------------------------------------------------------- 开机先量一遍老会话
  // 装上的时候会话可能已经在某一轮里了，先按会话文件把轮次和占用补准，别从 0 数起。
  try {
    ctx.inject(['sessions'], (c2) => {
      const sessions = c2.get('sessions')
      if (!sessions || typeof sessions.get !== 'function') return
      const boot = setTimeout(() => {
        try {
          const now = Date.now()
          let ids = []
          try {
            const state = readState(P.state)
            ids = Object.keys(state.sessions || {})
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
          try {
            if (!ids.length && typeof sessions.list === 'function') {
              const list = sessions.list()
              ids = (Array.isArray(list) ? list : [])
                .map((s) => String(s?.id || ''))
                .filter(Boolean)
            }
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
          for (const id of ids.slice(0, 12)) {
            let session = null
            try {
              session = sessions.get(id)
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
            if (!session) continue
            try {
              if (session?.updatedAt && now - Number(session.updatedAt) > 6 * 3600_000) continue
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/index.mjs", e) }
            void evaluate(session, undefined)
          }
        } catch (e) {
          warn(`开机补量失败：${e?.message || e}`)
        }
      }, 10_000)
      if (boot && typeof boot.unref === 'function') boot.unref()
    })
  } catch (e) {
    warn(`挂不上开机补量：${e?.message || e}`)
  }

  appendLog(
    P.log,
    `插件加载：窗口 ${cfg.windowTokens}，上限 ${cfg.maxRounds} 轮，` +
      `倒数第二轮 ${cfg.penultRoundPct}% / 最后一轮 ${cfg.lastRoundPct}% 起提醒，回落 ${cfg.dropPoints} 点算压缩`,
  )

  return { evaluate, config: () => getCfg(), paths: P }
}

// 自测 / 别处直接算一次用
export { measure }
export const _internals = { paths, loadConfig }
