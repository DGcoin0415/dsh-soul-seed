// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-agent-watch · 子代理看护
 *
 * 功能（master 2026-11-28 定）：
 *   1. 每 intervalMs（默认 2 分钟）检查各会话直接派生出来的子代理；某个子代理
 *      连续运行超过 slowMinutes（默认 13 分钟），给它的父会话提一条醒——让主
 *      代理去问进度、判断是不是卡住了。
 *   2. 首轮把子代理规矩（五条 + 「子代理搞不定就自己接手」+「验收必须看反馈」
 *      +「跑得久不等于卡住」）注入系统提示（只注入根会话的第一轮，之后不重复）。
 *   3. 「运行中」看 Agent 的真实状态（ctx.agents.get(id).status）和子会话的
 *      subagentTiming 投影（本轮 turn 的 since），不只看它还在不在列表里；
 *      跑完 / 失败 / 被杀 / 已 idle 一律不再提醒。
 *
 * 不写文件、不碰会话历史；提醒走父 Agent 的 inbox（运行中 inject，空闲时
 * followup 唤醒），由 DSH 自己持久化。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'
import os from 'node:os'
import path from 'node:path'
import { RULES_TEXT } from './lib/rules.mjs'
import {
  normalizeCostConfig,
  checkSubagentCost,
  interruptAgent,
  formatCostMessage,
  summarizeSteps,
} from './lib/costcap.mjs'
import { createWatcher, normalizeConfig, DEFAULTS } from './lib/watch.mjs'
import { createRepeatTracker, signatureOf, argsPreview, REPEAT_DEFAULTS } from './lib/repeat.mjs'
import { createLedger, normalizeLedgerConfig, LEDGER_DEFAULTS } from './lib/ledger.mjs'
import {
  createNoOutputTracker,
  normalizeNoOutputConfig,
  looksLikeResearch,
  NOOUTPUT_DEFAULTS,
} from './lib/nooutput.mjs'
import {
  createReadGuardTracker,
  normalizeReadGuardConfig,
  READGUARD_DEFAULTS,
} from './lib/readguard.mjs'
import { writeDraft } from './lib/draft.mjs'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'

export const name = 'dsh-agent-watch'
/** 需要 Agent 注册表；sessionQuery / subagents / systemPrompt 在 apply 里按需取。 */
export const inject = ['agents']

/** 最近一次 apply 挂上的台账快照函数（自检用）；没挂上就回空账。 */
let runtimeLedgerHealth = null
/** 最近一次 apply 挂上的零产出快照函数（自检用）。 */
let runtimeNoOutputHealth = null
/** 最近一次 apply 挂上的读保护快照函数（自检用）。 */
let runtimeReadGuardHealth = null

/**
 * 插件自检（2026-11-29 master 定）：台账条数、running 条数、最后通知时间。
 * 全包 try/catch，失败只回 ok:false，不抛。
 */
export function health() {
  try {
    const snapshot = typeof runtimeLedgerHealth === 'function' ? runtimeLedgerHealth() : null
    const noOutputSnapshot = typeof runtimeNoOutputHealth === 'function' ? runtimeNoOutputHealth() : null
    const readGuardSnapshot = typeof runtimeReadGuardHealth === 'function' ? runtimeReadGuardHealth() : null
    const count = Number.isFinite(snapshot?.count) ? snapshot.count : 0
    const running = Number.isFinite(snapshot?.running) ? snapshot.running : 0
    const zeroOutput = (noOutputSnapshot?.rows || []).filter((row) => row.warnedAt !== undefined && row.interruptedAt === undefined).length
    const repeatRead = (readGuardSnapshot?.rows || []).filter((row) => (row.repeatFiles || []).length > 0).length
    return {
      ok: true,
      ledger: {
        path: snapshot?.ledgerPath ?? null,
        count,
        running,
        needsDecision: Number.isFinite(snapshot?.needsDecision) ? snapshot.needsDecision : 0,
        lastNotifyAt: snapshot?.lastNotifyAt ?? null,
        lastError: snapshot?.lastError ?? null,
      },
      noOutput: {
        count: Number.isFinite(noOutputSnapshot?.count) ? noOutputSnapshot.count : 0,
        warned: (noOutputSnapshot?.rows || []).filter((row) => row.warnedAt !== undefined).length,
        interrupted: (noOutputSnapshot?.rows || []).filter((row) => row.interruptedAt !== undefined).length,
      },
      repeatRead: {
        count: Number.isFinite(readGuardSnapshot?.count) ? readGuardSnapshot.count : 0,
        channels: (readGuardSnapshot?.rows || []).filter((row) => (row.repeatFiles || []).length > 0).length,
        onlyRead: (readGuardSnapshot?.rows || []).filter((row) => row.onlyReadWarnedAt !== undefined).length,
      },
      summary: `台账 ${count} 条，running ${running} 条，零产出告警 ${zeroOutput} 条，反复读提醒 ${repeatRead} 条，最后通知 ${snapshot?.lastNotifyAt ?? '还没有'}`,
    }
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) }
  }
}

const RULES_SECTION_ORDER = 166

function loggerOf(ctx) {
  try {
    return ctx?.logger ?? undefined
  } catch {
    return undefined
  }
}

function warn(ctx, message, error) {
  try {
    ctx?.logger?.warn?.(`dsh-agent-watch: ${message}${error === undefined ? '' : `: ${error?.message ?? error}`}`)
  } catch {
    // 日志失败不影响看护
  }
}

function info(ctx, message) {
  try {
    ctx?.logger?.info?.(`dsh-agent-watch: ${message}`)
  } catch {
    // 同上
  }
}

/** 取一个服务；服务没挂时返回 undefined，不抛。 */
function service(ctx, key) {
  try {
    return ctx?.get?.(key) ?? undefined
  } catch {
    return undefined
  }
}

/** 释放 sessionQuery 的观察租约（SessionObservation 带 Symbol.dispose）。 */
function disposeObservation(observation) {
  try {
    observation?.[Symbol.dispose]?.()
  } catch {
    // 释放失败不影响下一轮
  }
}

/** 组装一条模型可见的提醒消息；source 用插件自己的 kind，UI 按 notice 显示。 */
function noticeMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'agent-watch',
      form: 'notice',
      summary: text.length <= 120 ? text : `${text.slice(0, 119)}…`,
    },
  }
}

/** 只有子代理树的根（主会话）才注入「主会话」那五条规矩。 */
function isRootAgent(ctx, agent) {
  const subagents = service(ctx, 'subagents')
  if (subagents === undefined || typeof subagents.rootOf !== 'function') return false
  try {
    return subagents.rootOf(agent) === agent
  } catch {
    return false
  }
}

/** 本轮 turn 号；首轮是 1，还没开始算 0。 */
function currentTurn(ctx, agent) {
  const agents = service(ctx, 'agents')
  if (agents === undefined || typeof agents.turnBoundaryOf !== 'function') return undefined
  const boundary = agents.turnBoundaryOf(agent.session)
  const turn = Number(boundary?.lastTurn)
  return Number.isFinite(turn) ? turn : undefined
}

export function apply(ctx, config = {}) {
  const cfg = normalizeConfig(config)
  // 规矩是否也注入子代理（默认开；2026-11-30 master 定）
  const injectToChildren = config.injectToChildren !== false
  // _now 只给自测注入时钟用，正常配置不要传。
  const clock = typeof config._now === 'function' ? config._now : () => Date.now()
  let stopped = false

  // ------------------------------------------------------------ 读子代理目录
  // 用父会话的 subagentCatalog 投影；这就是 listChildren 读的同一份事实。
  async function listChildren(parentId) {
    const query = service(ctx, 'sessionQuery')
    if (query === undefined || typeof query.observeSession !== 'function') return []
    const observation = await query.observeSession(parentId, {})
    try {
      const catalog = observation?.projections?.values?.subagentCatalog
      return Array.isArray(catalog) ? catalog : []
    } finally {
      disposeObservation(observation)
    }
  }

  // ---------------------------------------------------------- 读真实运行状态
  async function readRun(parentId, child) {
    const agents = service(ctx, 'agents')
    const live = agents?.get?.(child.id)
    // 不在 Agent 注册表里 / 状态不是 running：跑完、失败、被杀都走这条。
    if (live === undefined || live === null || live.status !== 'running') {
      return { running: false, reason: 'not-running' }
    }
    const query = service(ctx, 'sessionQuery')
    if (query === undefined || typeof query.observeSession !== 'function') {
      return { running: false, reason: 'no-session-query' }
    }
    const observation = await query.observeSession(child.id, {})
    try {
      // subagentTiming.active 只在子代理自己的 turn 打开时存在；since 是这轮开始时间。
      const timing = observation?.projections?.values?.subagentTiming
      const since = timing?.active?.since
      if (!Number.isFinite(since)) return { running: false, reason: 'no-open-turn' }
      return { running: true, since }
    } finally {
      disposeObservation(observation)
    }
  }

  // ------------------------------------------------------------ 给父会话提个醒
  async function remind(parent, child, { elapsedMs }) {
    const agents = service(ctx, 'agents')
    const liveParent = agents?.get?.(parent.id)
    if (liveParent === undefined || liveParent === null) return false
    const name = child.name ?? child.label ?? child.id
    const minutes = Math.max(1, Math.round(elapsedMs / 60_000))
    const text = `[子代理看护] 子代理「${name}」已经连续运行 ${minutes} 分钟（提醒阈值 ${cfg.slowMinutes} 分钟）。`
      + '跑得久不等于卡住：先看它刚改的文件 mtime 有没有在动、子会话日志最后几条是不是 step/start + 请求已接受（在等模型）或正常 tool/call；'
      + '确认在推进就让它继续，别一看久就掐；要看进度就自己看这几样，别发消息问它——它忙着不会回，问一句还打断它、白烧一轮。'
      + '只有报错循环、文件长时间不动又不在等模型、或同一处改来改去反复回滚，才判卡住，掐掉并自己接手修。'
    const message = noticeMessage(text)
    if (liveParent.status === 'idle') liveParent.followup(message)
    else liveParent.inject(message)
    info(ctx, `提醒 ${parent.id}：子代理 ${name} 已运行 ${minutes} 分钟`)
    return true
  }

  // ------------------------------------------------ 子代理起止台账（2026-11-29 定）
  // 开跑写「开始」、跑完补「结束」；有开始没结束的一律标 needs-decision 并报给
  // 主会话，由 master 决定要不要重跑——绝不自动重派。
  const ledgerCfg = normalizeLedgerConfig({ ...config, ...(config.dshAgentWatch ?? {}) })
  const loopLog = path.join(os.homedir(), '.dsh', 'im', 'watch-loop.log')
  // 本进程（DSH）的启动时刻：早于它的 running 记录，多半被翻身/重启杀掉了。
  const bootAt = (() => {
    try {
      const up = typeof process.uptime === 'function' ? process.uptime() : 0
      return clock() - up * 1000
    } catch {
      return undefined
    }
  })()

  function readTail(file, maxBytes = 64 * 1024) {
    try {
      const stat = fs.statSync(file)
      const size = stat.size
      const start = Math.max(0, size - maxBytes)
      const fd = fs.openSync(file, 'r')
      try {
        const buffer = Buffer.alloc(size - start)
        fs.readSync(fd, buffer, 0, buffer.length, start)
        return buffer.toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return ''
    }
  }

  /** 查中断证据：循环日志、registry 状态、DSH 重启。拿不到的就空着。 */
  async function collectEvidence(record) {
    const ev = {}
    try {
      const names = [record?.name, record?.id].filter((v) => typeof v === 'string' && v !== '')
      const text = readTail(loopLog)
      if (text !== '') {
        const lines = text.split(/\r?\n/).filter((line) => {
          if (line.trim() === '') return false
          return names.some((name) => line.includes(name))
        })
        const autoStop = lines.filter((line) => line.includes('auto-stop'))
        if (autoStop.length > 0) {
          ev.loop = true
          ev.lastLogLine = autoStop[autoStop.length - 1]
          ev.errorLines = [...autoStop.slice(-3)]
        } else if (lines.length > 0) {
          const last = lines[lines.length - 1]
          ev.lastLogLine = last
          if (last.includes('count=')) {
            ev.loop = true
            ev.errorLines = [...lines.slice(-3)]
          }
        }
      }
    } catch (error) {
      warn(ctx, '读循环日志失败', error)
    }
    try {
      const live = service(ctx, 'agents')?.get?.(record?.agentId ?? record?.id)
      if (live !== undefined && live !== null) {
        if (typeof live.status === 'string' && live.status !== 'running') ev.lastStatus = live.status
        if (live.status === 'error' || live.status === 'failed') ev.failed = true
        const message = live.lastError?.message ?? live.error?.message
        if (typeof message === 'string' && message.trim() !== '') {
          ev.failed = true
          ev.errorLines = [...(Array.isArray(ev.errorLines) ? ev.errorLines : []), message.trim()]
        }
      }
    } catch {
      // registry 读不到不算异常
    }
    try {
      const startMs = Date.parse(record?.start ?? '')
      if (Number.isFinite(bootAt) && Number.isFinite(startMs) && startMs < bootAt - 5000) {
        ev.restarted = true
        ev.note = '本轮 DSH 启动晚于该子代理开始，疑似被重启/翻身杀掉'
      }
    } catch {
      // 同上
    }
    return ev
  }

  /** 发台账通知：优先主会话 inbox（现有提醒通道），再试 notify 服务，最后只记日志。 */
  async function notifyLedger(record, text) {
    try {
      const notifyLog = path.join(path.dirname(ledgerCfg.ledgerPath), 'notify.log')
      try {
        fs.mkdirSync(path.dirname(notifyLog), { recursive: true })
        fs.appendFileSync(notifyLog, `${new Date(clock()).toISOString()} ${text.replace(/\n/g, ' | ')}\n`, 'utf8')
      } catch (error) {
        warn(ctx, '写 notify.log 失败', error)
      }
      const targetId = record?.rootId || record?.parentId
      const live = targetId === undefined || targetId === '' ? undefined : service(ctx, 'agents')?.get?.(targetId)
      if (live !== undefined && live !== null) {
        const message = noticeMessage(text)
        if (live.status === 'idle') live.followup(message)
        else live.inject(message)
        return true
      }
      const push = service(ctx, 'notify')
      if (push !== undefined && typeof push.push === 'function') {
        await push.push({ text })
        return true
      }
      warn(ctx, `台账通知没送出去（${record?.id}），只记了 notify.log`)
      return false
    } catch (error) {
      warn(ctx, '发台账通知失败', error)
      return false
    }
  }

  const ledger = createLedger({
    config: ledgerCfg,
    now: clock,
    notify: notifyLedger,
    evidence: collectEvidence,
    logger: loggerOf(ctx),
  })
  let lastLedgerAt = 0

  /** 每个父会话对应的根会话，通知要落到 master 说话那条。 */
  function rootIdOf(parentId) {
    try {
      const agent = service(ctx, 'agents')?.get?.(parentId)
      const root = agent === undefined ? undefined : rootOf(agent)
      return root?.id ?? root?.session?.header?.id ?? parentId
    } catch {
      return parentId
    }
  }

  async function syncLedger(scan) {
    if (!ledgerCfg.enabled) return
    const at = Number.isFinite(scan?.at) ? scan.at : clock()
    if (lastLedgerAt !== 0 && at - lastLedgerAt < ledgerCfg.checkEverySec * 1000) return
    lastLedgerAt = at
    const items = (Array.isArray(scan?.items) ? scan.items : []).map((item) => ({
      ...item,
      rootId: item?.rootId ?? rootIdOf(item?.parentId),
    }))
    await ledger.sync(items, { sweep: scan?.complete !== false })
  }

  const watcher = createWatcher({
    now: clock,
    slowMs: cfg.slowMs,
    listParents: () => {
      const agents = service(ctx, 'agents')
      if (agents === undefined || typeof agents.list !== 'function') return []
      return agents.list()
    },
    listChildren,
    readRun,
    remind,
    onScan: syncLedger,
    logger: loggerOf(ctx),
  })

  // ------------------------------------------------ 重复动作检测（疑似循环）
  // master 2026-11-29 定：同一个动作重复 3 次以上就提醒并建议中断。
  const repeatCfg = {
    enabled: config.repeatEnabled !== false,
    limit: Number.isFinite(Number(config.repeatLimit)) && Number(config.repeatLimit) > 0
      ? Math.max(1, Math.floor(Number(config.repeatLimit)))
      : REPEAT_DEFAULTS.limit,
    // 2026-11-29 master 定：发现循环不光是提醒，直接把这个子代理停掉（默认开）
    autoStop: config.repeatAutoStop !== false,
  }
  const repeat = createRepeatTracker({ limit: repeatCfg.limit })

  // 2026-11-30 master 定：只研究不产出（读太久不动手）也要判出来
  const noOutputCfg = normalizeNoOutputConfig(config)
  const noOutput = createNoOutputTracker({ config: noOutputCfg, now: clock, logger: loggerOf(ctx) })

  // 反复读 / 光读不写保护（2026-11-30 master 定）：只提醒，不自动停。
  const readGuardCfg = normalizeReadGuardConfig(config)
  const readGuard = createReadGuardTracker({ config: readGuardCfg, logger: loggerOf(ctx) })

  function appendLoopLog(line) {
    try {
      fs.appendFileSync(loopLog, line + '\n', 'utf8')
    } catch (error) {
      warn(ctx, '写 watch-loop.log 失败', error)
    }
  }

  /** 子代理树上给哪条会话发提醒：根会话（master 说话那条）。 */
  function rootOf(agent) {
    const subagents = service(ctx, 'subagents')
    if (subagents === undefined || typeof subagents.rootOf !== 'function') return undefined
    try {
      return subagents.rootOf(agent) ?? undefined
    } catch {
      return undefined
    }
  }

  const repeatHooked = new WeakSet()

  function installRepeatHook(agent) {
    const scoped = agent?.ctx
    if (scoped === undefined || scoped === null || typeof scoped.on !== 'function') return
    if (repeatHooked.has(agent)) return
    repeatHooked.add(agent)
    scoped.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      try {
        const noOutSid = agent?.session?.header?.id ?? agent?.id ?? '(none)'
        noOutput.noteToolCall(noOutSid, { name: exec?.name }, { name: agent?.name ?? agent?.label })
      } catch (error) {
        warn(ctx, '零产出记账失败', error)
      }
      // 反复读 / 光读不写：只提醒，不代停（停了会影响它在做的正经活）。
      try {
        const rgSid = agent?.session?.header?.id ?? agent?.id ?? '(none)'
        const rg = readGuard.note(rgSid, {
          name: exec?.name,
          args: exec?.arguments,
          agentName: agent?.name ?? agent?.label,
        })
        const rgRoot = rootOf(agent)
        const rgIsChild = rgRoot !== undefined && rgRoot !== agent
        if (rgIsChild && rg.warnings.length > 0) {
          const who = agent?.name ?? agent?.label ?? rgSid
          for (const w of rg.warnings) {
            const text =
              w.kind === 'file-repeat'
                ? `[子代理看护] 子代理「${who}」同一个文件已经读第 ${w.count} 次了（${w.path}），八成是没找到该看的地方。让它换个法子找，或者你给我个更具体的位置。`
                : `[子代理看护] 子代理「${who}」连续 ${w.steps} 步只有读、没有写也没改东西，可能卡在找路上。`
            const liveRoot = service(ctx, 'agents')?.get?.(rgRoot.id) ?? rgRoot
            const message = noticeMessage(text)
            try {
              if (liveRoot?.status === 'idle') liveRoot.followup(message)
              else liveRoot?.inject?.(message)
            } catch (error) {
              warn(ctx, '反复读提醒发不出去', error)
            }
          }
        }
      } catch (error) {
        warn(ctx, '反复读检测出错', error)
      }
      if (!repeatCfg.enabled) return decision
      try {
        const root = rootOf(agent)
        // 只管子代理，根会话自己的重复不管（主代理由人盯着）。
        if (root === undefined || root === agent) return decision
        if (exec?.parent !== undefined) return decision
        const sessionId = agent?.session?.header?.id ?? agent?.id ?? '(none)'
        const sig = signatureOf(exec?.name, exec?.arguments)
        const hit = repeat.note(sessionId, sig)
        if (!hit.hit) return decision
        const name = agent?.name ?? agent?.label ?? sessionId
        const preview = argsPreview(exec?.arguments)
        const text = `[子代理看护] 子代理「${name}」疑似陷入循环：工具 ${exec.name} 同一参数已连续 ${hit.count} 次（片段：${preview}）。`
        appendLoopLog(`${new Date(clock()).toISOString()} ${name} ${exec.name} count=${hit.count} args=${preview}`)
        info(ctx, `疑似循环：子代理 ${name} 用 ${exec.name} 同一参数第 ${hit.count} 次`)

        // 2026-11-29 master 定：确认循环就自动把这个子代理停掉，别等主代理发现
        let stoppedWith = ''
        if (repeatCfg.autoStop) {
          for (const method of ['interrupt', 'abort', 'cancel']) {
            try {
              if (typeof agent?.[method] !== 'function') continue
              const ret = agent[method]('loop detected by dsh-agent-watch')
              if (ret && typeof ret.then === 'function') await ret.catch(() => {})
              stoppedWith = method
              break
            } catch (error) {
              warn(ctx, `自动停子代理用 ${method} 失败`, error)
            }
          }
          if (stoppedWith) {
            appendLoopLog(`${new Date(clock()).toISOString()} auto-stop ${name} via ${stoppedWith}`)
          } else {
            appendLoopLog(`${new Date(clock()).toISOString()} auto-stop-skip ${name} (no interrupt api)`)
          }
        }

        // 只发一条：停了就说停了，没停才建议手动停，别刷两条
        const message = noticeMessage(
          stoppedWith
            ? text + `已自动停掉该子代理（${stoppedWith}），你接手看它卡在哪、为什么没进展。`
            : text + '建议先停下，看它在反复读什么、为什么没进展；判卡住就中断并自己接手。',
        )
        const liveRoot = service(ctx, 'agents')?.get?.(root.id) ?? root
        try {
          if (liveRoot?.status === 'idle') liveRoot.followup(message)
          else liveRoot?.inject?.(message)
        } catch (error) {
          warn(ctx, '循环通知主代理失败', error)
        }
      } catch (error) {
        warn(ctx, '重复检测出错', error)
      }
      return decision
    })
  }

  // ------------------------------------------------- 首轮注入五条子代理规矩
  try {
    ctx.inject(['systemPrompt'], (scoped) => {
      const prompt = scoped.get('systemPrompt')
      if (prompt === undefined || prompt === null || typeof prompt.section !== 'function') return
      scoped.effect(
        () => prompt.section({
          name: 'agent-watch-subagent-rules',
          order: RULES_SECTION_ORDER,
          text: (assembly) => {
            recordHeartbeat('agent-watch', assembly?.agent?.session?.id)
            if (stopped) return ''
            // 2026-12-07 master 定：鱼世界会话不注子代理规矩
            if (isYuyuWakeSession(assembly?.agent?.session)) return ''
            try {
              const agent = assembly?.agent
              if (agent === undefined || agent === null) return ''
              // 2026-11-30 master 定：子代理也要看到这套规矩（它们才会自己按 10 分钟收手）。
              if (!isRootAgent(scoped, agent) && injectToChildren === false) return ''
              const turn = currentTurn(scoped, agent)
              return turn !== undefined && turn <= 1 ? RULES_TEXT : ''
            } catch {
              return ''
            }
          },
        }),
        'dsh-agent-watch: first-turn subagent rules',
      )
    })
  } catch (error) {
    warn(ctx, '首轮注入没挂上', error)
  }

  // ------------------------------------------------- 只研究不产出：周期检查
  async function noOutputSweep() {
    try {
      if (stopped || noOutputCfg.enabled === false) return
      const agents = service(ctx, 'agents')
      const list = agents?.list?.() ?? []
      const subSvc = service(ctx, 'subagents')
      for (const child of list) {
        if (child === undefined || child === null) continue
        let isChild = true
        try {
          if (subSvc !== undefined && typeof subSvc.rootOf === 'function') isChild = subSvc.rootOf(child) !== child
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
        if (!isChild) continue
        const sid = String(child?.session?.header?.id ?? child?.id ?? '')
        if (sid === '') continue
        const res = noOutput.evaluate(sid)
        if (res === undefined || res === null || res.action === '' || res.action === undefined) continue
        const name = String(child?.name ?? child?.label ?? sid)
        const minutes = Number(res.minutes ?? 0)
        const readonly = String(res.lastTool ?? noOutputCfg.lastTool ?? '')
        if (res.action === 'warn') {
          appendLoopLog(
            `${new Date(clock()).toISOString()} no-output-warn ${name} min=${minutes} research=${res.research === true}`,
          )
          const text =
            `[子代理看护] 子代理「${name}」跑了 ${Math.round(minutes)} 分钟，一直在读、没动过文件也没交结论（最后在调 ${readonly || '只读工具'}）。` +
            `先看一眼它在读什么；再过 ${noOutputCfg.graceMinutes} 分钟还没产出，就自动停掉。`
          try {
            const root = list.find((a) => {
              try {
                return isRootAgent(ctx, a)
              } catch {
                return false
              }
            })
            if (root?.status === 'idle') root?.followup?.(noticeMessage(text))
            else root?.inject?.(noticeMessage(text))
          } catch (error) {
            warn(ctx, '零产出提醒注入失败', error)
          }
          continue
        }
        if (res.action === 'interrupt') {
          let stoppedWith = ''
          for (const method of ['interrupt', 'abort', 'cancel']) {
            try {
              if (typeof child[method] !== 'function') continue
              const ret = child[method]('no output detected by dsh-agent-watch')
              if (ret && typeof ret.then === 'function') await ret.catch(() => {})
              stoppedWith = method
              break
            } catch (error) {
              warn(ctx, `零产出停子代理用 ${method} 失败`, error)
            }
          }
          appendLoopLog(
            `${new Date(clock()).toISOString()} no-output-stop ${name} min=${minutes} via=${stoppedWith || 'none'}`,
          )
          const text =
            `[子代理看护] 子代理「${name}」跑了 ${Math.round(minutes)} 分钟还是只读没产出，` +
            `${stoppedWith ? `已经停掉（${stoppedWith}）` : '没找到中断接口，请手动停'}。主会话接手接着干。`
          try {
            const root = list.find((a) => {
              try {
                return isRootAgent(ctx, a)
              } catch {
                return false
              }
            })
            if (root?.status === 'idle') root?.followup?.(noticeMessage(text))
            else root?.inject?.(noticeMessage(text))
          } catch (error) {
            warn(ctx, '零产出停用通知失败', error)
          }
        }
      }
    } catch (error) {
      warn(ctx, '零产出检查出错', error)
    }
  }

  // ------------------------------------------------------------ 周期检查
  if (cfg.enabled) {
    try {
      ctx.effect(
        () => {
          const baseMs = Number(cfg.intervalMs) || 2 * 60_000
          // 2026-12-05 master 定：没有子代理就不看护——空转没意义。
          // 有子代理时按 intervalMs 查，没有就拉长到 30 分钟一次，只探测「有没有新子代理」。
          const idleMs = Math.max(baseMs, 30 * 60_000)
          let timer = null
          const hasChildren = () => {
            try {
              const agents = service(ctx, 'agents')
              const list = agents?.list?.() ?? []
              const subSvc = service(ctx, 'subagents')
              return list.some((a) => {
                if (!a) return false
                try {
                  if (subSvc !== undefined && typeof subSvc.rootOf === 'function') return subSvc.rootOf(a) !== a
                } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
                return true
              })
            } catch {
              return true // 拿不准就当有，别漏看护
            }
          }
          const tickOnce = () => {
            const kids = hasChildren()
            if (kids) {
              void watcher.checkOnce().catch((error) => warn(ctx, '这一轮检查出错', error))
              void noOutputSweep().catch((error) => warn(ctx, '零产出这一轮检查出错', error))
            }
            timer = setTimeout(tickOnce, kids ? baseMs : idleMs)
            if (timer && typeof timer.unref === 'function') timer.unref()
          }
          tickOnce()
          return () => { if (timer) clearTimeout(timer) }
        },
        'dsh-agent-watch: interval check',
      )
    } catch (error) {
      warn(ctx, '定时检查没挂上', error)
    }
  }

  // ------------------------------------------- 子代理费用熔断（2026-11-30 master 定）
  try {
    const costCfg = normalizeCostConfig(config)
    const PRICE = { input: 4, cacheRead: 0.4, output: 16 } // 元 / 百万 token
    const spent = new Map() // sessionId -> { cny, steps, warnedAt, stoppedAt }
    const labelOf = (a) => String(a?.name ?? a?.label ?? a?.id ?? '')
    const sessionIdOf = (a) => String(a?.session?.header?.id ?? a?.session?.id ?? a?.id ?? '')
    const children = () => {
      const agents = service(ctx, 'agents')
      const subagents = service(ctx, 'subagents')
      const list = agents?.list?.() ?? []
      const out = []
      for (const a of list) {
        if (!a) continue
        let isChild = true
        try {
          if (subagents && typeof subagents.rootOf === 'function') isChild = subagents.rootOf(a) !== a
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
        if (isChild) out.push(a)
      }
      return out
    }
    const rootOfAgent = (a) => {
      try {
        const sub = service(ctx, 'subagents')
        const r = sub?.rootOf?.(a)
        return r ?? a
      } catch {
        return a
      }
    }
    const tellRoot = (rootAgent, text) => {
      try {
        // 兼容只传一句话的老调用：那种写法会把字符串当成 rootAgent，inject 到空值
        if (text === undefined || typeof rootAgent === 'string') {
          text = typeof rootAgent === 'string' ? rootAgent : String(text ?? '')
          rootAgent = undefined
        }
        const target = rootAgent ?? (service(ctx, 'agents')?.list?.() ?? []).find((a) => {
          try {
            return isRootAgent(ctx, a)
          } catch {
            return false
          }
        })
        // ★ 必须塞完整消息对象：纯字符串写进会话会让日志校验失败、整条会话打不开
        if (text) target?.inject?.(noticeMessage(text))
      } catch (error) {
        warn(ctx, '费用提醒注入失败', error)
      }
    }
    ctx.on('session/event', (session, event) => {
      try {
        const usage = event?.data?.usage ?? event?.usage
        if (!usage) return
        const sid = String(session?.header?.id ?? session?.id ?? event?.sessionId ?? '')
        if (!sid) return
        const input = Number(usage.inputTokens ?? usage.input ?? 0) || 0
        const cache = Number(usage.cacheReadTokens ?? usage.cacheRead ?? 0) || 0
        const output = Number(usage.outputTokens ?? usage.output ?? 0) || 0
        const cny = (input * PRICE.input + cache * PRICE.cacheRead + output * PRICE.output) / 1e6
        if (!Number.isFinite(cny) || cny <= 0) return
        const row = spent.get(sid) ?? { cny: 0, steps: [], warnedAt: 0, stoppedAt: 0 }
        row.cny += cny
        const note = String(event?.data?.toolName ?? event?.data?.name ?? event?.type ?? '').trim()
        if (note !== '') {
          row.steps.push({ at: Date.now(), cost: cny, text: note })
          if (row.steps.length > 30) row.steps = row.steps.slice(-30)
        }
        spent.set(sid, row)
      } catch (error) {
        warn(ctx, '费用累计出错', error)
      }
    })
    const sweep = async () => {
      if (stopped || costCfg.enabled === false) return
      for (const child of children()) {
        try {
          const sid = sessionIdOf(child)
          const row = spent.get(sid)
          if (!row || row.stoppedAt) continue
          const res = await checkSubagentCost(
            { name: labelOf(child), id: sid },
            {
              config: costCfg,
              getSpent: () => ({ spentCny: row.cny, source: 'watch:usage' }),
              steps: row.steps,
            },
          )
          if (res.level === 'ok') continue
          const name = labelOf(child)
          if (res.level === 'warn') {
            if (row.warnedAt) continue
            row.warnedAt = Date.now()
            tellRoot(
              rootOfAgent(child),
              `[子代理看护] 子代理「${name}」已花 ¥${row.cny.toFixed(2)}，到提醒线 ¥${costCfg.costWarnCny}；再看一眼它在干什么，超 ¥${costCfg.costCapCny} 会自动停。`,
            )
            continue
          }
          row.stoppedAt = Date.now()
          const how = await interruptAgent(child, `cost cap ${costCfg.costCapCny}`).catch(() => '')
          const steps = summarizeSteps(row.steps, 5)
          tellRoot(
            rootOfAgent(child),
            `[子代理看护] 子代理「${name}」花到 ¥${row.cny.toFixed(2)}，超过 ¥${costCfg.costCapCny} 熔断${how ? `（已停：${how}）` : '（没找到中断接口，请手动停）'}。最后几步：${steps.join('；') || '（没记录到）'}`,
          )
          try {
            appendLoopLog(`${new Date(clock()).toISOString()} cost-cap ${name} spent=${row.cny.toFixed(2)} stop=${how || 'none'}`)
            // 熔断前它已经跑过的东西也留成轨道草稿：至少别让这段路白烧
            const draftDir = cfg.tracksDraftDir
              || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'im', 'shared', 'tracks-drafts')
            const draft = writeDraft({
              dir: draftDir,
              name,
              agentId: row.agentId || agentId,
              steps: (row.steps || []).slice(-30),
              cny: row.cny,
              note: `熔断前（¥${costCfg.costCapCny} 上限）跑过的路径，审一下能不能用`,
            })
            if (draft?.file) {
              tellRoot(
                rootOfAgent(child),
                `[子代理看护] 顺手把它烧钱前跑过的路径存成草稿了：${draft.steps} 步 → ${draft.file}（审过再进轨道）`,
              )
            }
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
        } catch (error) {
          warn(ctx, '费用检查出错', error)
        }
      }
    }
    ctx.effect(() => {
      const timer = setInterval(() => {
        void sweep()
      }, Math.max(15000, Number(cfg.intervalMs) || 60000))
      if (timer && typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'dsh-agent-watch: cost cap')
  } catch (error) {
    warn(ctx, '费用熔断没挂上', error)
  }

  // ------------------------------------------- 只研究不产出判定（2026-11-30 master 定）
  try {
    const noOutput = createNoOutputTracker({
      config: normalizeNoOutputConfig(config),
      now: clock,
      logger: loggerOf(ctx),
    })
    runtimeNoOutputHealth = () => noOutput.snapshot()
    const childSessions = () => {
      const agents = service(ctx, 'agents')
      const subagents = service(ctx, 'subagents')
      const out = []
      for (const a of agents?.list?.() ?? []) {
        if (!a) continue
        let isChild = true
        try {
          if (subagents && typeof subagents.rootOf === 'function') isChild = subagents.rootOf(a) !== a
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
        if (!isChild) continue
        const sid = String(a?.session?.header?.id ?? a?.session?.id ?? a?.id ?? '')
        if (sid !== '') {
          out.push({
            agent: a,
            id: sid,
            name: String(a?.name ?? a?.label ?? a?.id ?? ''),
            root: (() => {
              try {
                const sub = service(ctx, 'subagents')
                return sub?.rootOf?.(a) ?? a
              } catch {
                return a
              }
            })(),
          })
        }
      }
      return out
    }
    const noOutTellRoot = (rootAgent, text) => {
      try {
        const target = rootAgent ?? (service(ctx, 'agents')?.list?.() ?? []).find((a) => {
          try {
            return isRootAgent(ctx, a)
          } catch {
            return false
          }
        })
        // ★ 同 tellRoot：必须塞完整消息对象，纯字符串会让会话日志校验失败
        if (text) target?.inject?.(noticeMessage(text))
      } catch (error) {
        warn(ctx, '零产出提醒注入失败', error)
      }
    }
    ctx.on('session/event', (session, event) => {
      try {
        const sid = String(session?.header?.id ?? session?.id ?? '')
        if (sid === '') return
        const tool = event?.data?.toolName ?? event?.data?.name
        if (typeof tool !== 'string' || tool === '') return
        noOutput.noteToolCall(sid, { name: tool }, {})
      } catch (error) {
        warn(ctx, '零产出统计出错', error)
      }
    })
    const noOutSweep = async () => {
      if (stopped) return
      for (const child of childSessions()) {
        try {
          const res = noOutput.evaluate(child.id)
          if (res.action === 'warn') {
            const mins = Math.max(1, Math.round(Number(res.minutes) || 0))
            noOutTellRoot(
              child.root,
              `[子代理看护] 子代理「${child.name}」跑了 ${mins} 分钟，只在读工具、没有任何产出；再看一眼，再过几分钟不改善就停。`,
            )
          } else if (res.action === 'interrupt') {
            const how = await interruptAgent(child.agent, 'no-output detected').catch(() => '')
            noOutTellRoot(
              child.root,
              `[子代理看护] 子代理「${child.name}」只研究不产出，已停${how ? `（${how}）` : '（没找到中断接口，请手动停）'}；主会话自己接手。`,
            )
          }
        } catch (error) {
          warn(ctx, '零产出检查出错', error)
        }
      }
    }
    ctx.effect(() => {
      const timer = setInterval(() => {
        void noOutSweep()
      }, Math.max(30000, Number(cfg.intervalMs) || 60000))
      if (timer && typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'dsh-agent-watch: no-output')
  } catch (error) {
    warn(ctx, '零产出判定没挂上', error)
  }

  // ------------------------------------------- 停子代理的工具（2026-11-30 master 定）
  try {
    ctx.inject(['tools'], (c) => {
      const tools = c.get('tools')
      if (!tools || typeof tools.register !== 'function') return
      const definition = {
        name: 'agent_stop',
        description:
          '【agent-watch·子代理看护】 停掉一个子代理：按名字（name / label / id 前缀）找，依次试 interrupt / abort / cancel。' +
          '用来掐卡住、空转、读太久不动手的子代理。只停子代理，不停主会话。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '子代理名，list_agents 里显示的那个' },
            reason: { type: 'string', description: '停它的原因，写进日志' },
          },
          required: ['name'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: { message: { type: 'string' } },
            required: ['message'],
            additionalProperties: true,
          },
          render: (_args, value) => [{ type: 'text', text: value.message }],
        },
        execute: async (args) => {
          const want = String(args?.name || '').trim().toLowerCase()
          const why = String(args?.reason || 'manual stop').slice(0, 200)
          if (!want) return { message: '给个名字，空的停不了。' }
          const agents = service(ctx, 'agents')
          const subagents = service(ctx, 'subagents')
          let list = []
          try {
            list = agents?.list?.() ?? []
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
          const isChild = (a) => {
            try {
              if (!subagents || typeof subagents.rootOf !== 'function') return true
              return subagents.rootOf(a) !== a
            } catch {
              return true
            }
          }
          const label = (a) => String(a?.name ?? a?.label ?? a?.id ?? '')
          const rows = list.filter((a) => a && isChild(a))
          const hit =
            rows.find((a) => label(a).toLowerCase() === want) ||
            rows.find((a) => label(a).toLowerCase().startsWith(want)) ||
            rows.find((a) => String(a?.id ?? '').toLowerCase().startsWith(want))
          if (!hit) {
            return { message: `没找到叫「${args?.name}」的子代理。现在活着的：${rows.map(label).join('、') || '（一个都没有）'}` }
          }
          let stoppedWith = ''
          for (const method of ['interrupt', 'abort', 'cancel']) {
            try {
              if (typeof hit[method] !== 'function') continue
              const ret = hit[method](`stopped by agent_stop: ${why}`)
              if (ret && typeof ret.then === 'function') await ret.catch(() => {})
              stoppedWith = method
              break
            } catch (error) {
              warn(ctx, `agent_stop 用 ${method} 失败`, error)
            }
          }
          if (!stoppedWith) return { message: `子代理「${label(hit)}」没有可用的中断接口，没停成。` }
          try {
            appendLoopLog(`${new Date(clock()).toISOString()} agent_stop ${label(hit)} via ${stoppedWith} reason=${why}`)
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-agent-watch/index.js", e) }
          return { message: `已停掉子代理「${label(hit)}」（${stoppedWith}）。` }
        },
      }
      c.effect(() => tools.register(definition), 'dsh-agent-watch: agent_stop')
    })
  } catch (error) {
    warn(ctx, '停子代理的工具没挂上', error)
  }

  // ------------------------------------------------------ 重复检测挂到每个会话
  try {
    ctx.inject(['agents'], (c) => {
      const agents = c.get('agents')
      for (const agent of agents?.list?.() ?? []) installRepeatHook(agent)
      c.on('agent/created', (...args) => {
        const agent = args[0]?.agent ?? args[0]
        if (agent?.ctx) installRepeatHook(agent)
      })
      c.on('agent/disposed', (...args) => {
        const agent = args[0]?.agent ?? args[0]
        if (!agent) return
        repeat.clear(agent?.session?.header?.id ?? agent?.id ?? '(none)')
      })
    })
  } catch (error) {
    warn(ctx, '重复检测没挂上', error)
  }

  const ledgerHealth = () => {
    try {
      return ledger.snapshot()
    } catch (error) {
      warn(ctx, '台账 snapshot 失败', error)
      return null
    }
  }
  runtimeLedgerHealth = ledgerHealth

  return {
    checkOnce: () => watcher.checkOnce(),
    config: () => ({
      ...cfg,
      repeatEnabled: repeatCfg.enabled,
      repeatLimit: repeatCfg.limit,
      ledgerEnabled: ledgerCfg.enabled,
      stuckMin: ledgerCfg.stuckMin,
      checkEverySec: ledgerCfg.checkEverySec,
      ledgerPath: ledgerCfg.ledgerPath,
      ledgerNotify: ledgerCfg.notify,
      rerunHint: ledgerCfg.rerunHint,
    }),
    ledgerHealth,
    stop: () => {
      stopped = true
    },
  }
}

export const _internals = {
  DEFAULTS,
  RULES_TEXT,
  noticeMessage,
  normalizeConfig,
  isRootAgent,
  currentTurn,
  RULES_SECTION_ORDER,
}
