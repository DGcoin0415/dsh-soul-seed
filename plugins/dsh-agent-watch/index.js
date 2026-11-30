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
import os from 'node:os'
import path from 'node:path'
import { RULES_TEXT } from './lib/rules.mjs'
import { createWatcher, normalizeConfig, DEFAULTS } from './lib/watch.mjs'
import { createRepeatTracker, signatureOf, argsPreview, REPEAT_DEFAULTS } from './lib/repeat.mjs'
import { createLedger, normalizeLedgerConfig, LEDGER_DEFAULTS } from './lib/ledger.mjs'

export const name = 'dsh-agent-watch'
/** 需要 Agent 注册表；sessionQuery / subagents / systemPrompt 在 apply 里按需取。 */
export const inject = ['agents']

/** 最近一次 apply 挂上的台账快照函数（自检用）；没挂上就回空账。 */
let runtimeLedgerHealth = null

/**
 * 插件自检（2026-11-29 master 定）：台账条数、running 条数、最后通知时间。
 * 全包 try/catch，失败只回 ok:false，不抛。
 */
export function health() {
  try {
    const snapshot = typeof runtimeLedgerHealth === 'function' ? runtimeLedgerHealth() : null
    const count = Number.isFinite(snapshot?.count) ? snapshot.count : 0
    const running = Number.isFinite(snapshot?.running) ? snapshot.running : 0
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
      summary: `台账 ${count} 条，running ${running} 条，最后通知 ${snapshot?.lastNotifyAt ?? '还没有'}`,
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
            if (stopped) return ''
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

  // ------------------------------------------------------------ 周期检查
  if (cfg.enabled) {
    try {
      ctx.effect(
        () => {
          const timer = setInterval(() => {
            void watcher.checkOnce().catch((error) => warn(ctx, '这一轮检查出错', error))
          }, cfg.intervalMs)
          if (timer && typeof timer.unref === 'function') timer.unref()
          return () => clearInterval(timer)
        },
        'dsh-agent-watch: interval check',
      )
    } catch (error) {
      warn(ctx, '定时检查没挂上', error)
    }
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
