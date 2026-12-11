// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-slim-context — 上下文管家（裁剪 / 真实占用 / 交接 / 首轮注入 / 告警）
 *
 * 这个文件只做装配：把配置归一化，按开关把各模块挂上；业务都在 lib/ 里。
 *
 *   裁剪   lib/trim.mjs     占用 75% 起压，一次压到 20% 左右；压完低于 20% 不再动，涨回 75% 才再压
 *   测量   lib/meter.mjs    真实占用百分比（tokenMeter → projections → usage → 会话文件）
 *   交接   lib/handoff.mjs  只在兜底压缩真的发生之后写一次 shared/交接.md（照接续写法，不调模型）
 *   首轮   lib/boot.mjs     新会话第一轮注入「没完的活」（任务.md + 接续.md）
 *   告警   lib/alarm.mjs    旧告警代码留着，默认 enableAlarm=false；就算开了也默认只写日志、不推送
 *
 * 2026-11-28 master 定（四合一）：把 dsh-ctx-alert / dsh-boot-brief / @local/dsh-compact-self
 * 三块并进来，用 enableXxx 统一开关；旧插件只停用、不删。
 *
 * 所有开关和阈值都在插件目录的 cordis.patch.yml 里；每个模块可以单独 false 关掉。
 * 关掉某个模块不影响别的模块；关掉 enableMeter 时，需要百分比的裁剪会安静待着，
 * 首轮注入照常工作；关掉 enableTrim 时，交接也不会写（它只跟着压缩走）。
 *
 * 被压掉的原工具输出：<archiveDir>/dropped-YYYYMMDD.jsonl，一条不丢。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'
import { DEFAULTS as PLAN_DEFAULTS, planTrim, buildPlaceholder, dropFileName, isPlaceholder, classify, messageChars } from './lib/plan.mjs'
import { TRIM_DEFAULTS, installTrim, makePlaceholderMessage } from './lib/trim.mjs'
import { installSafeAppend } from './lib/safe-append.mjs'
import { METER_DEFAULTS, createMeter } from './lib/meter.mjs'
import { HANDOFF_DEFAULTS, installHandoff, buildHandoffText } from './lib/handoff.mjs'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'
import { FOLD_DEFAULTS, appendFoldNode, searchFolds, healthFold } from './lib/folds.mjs'
import {
  FOLD_ROUNDS_DEFAULTS, normalizeFoldRounds, planFoldRounds, installFoldRounds,
  renderArchiveDoc, renderCard, writeFoldArchive, healthFoldRounds,
} from './lib/fold-rounds.mjs'
import { BOOT_DEFAULTS, installBoot, buildBrief, claimOne, releaseOne, claimsStatus } from './lib/boot.mjs'
import { FINGERPRINT_DEFAULTS, fingerprintFile, buildFingerprintCard } from './lib/fingerprint.mjs'
import { ALARM_DEFAULTS, installAlarm, alarmPaths } from './lib/alarm.mjs'
import { installSessionPrune } from './lib/session-prune.mjs'
import { installOverflowRescue } from './lib/overflow.mjs'
// 入口压缩的 import 已摘（2026-12-04）：钩子接法破坏工具层，实现保留在 lib/ 里不调用
import { MEMGUARD_DEFAULTS, installMemGuard } from './lib/memguard.mjs'
import { installPanel } from './lib/panel.mjs'
import {
  IDLE_DEFAULTS, normalizeIdle, planIdleArchive, planToolBatchArchive, createIdleArchive, installIdleArchive,
  detectDoneWords, diffTaskDone, parseTaskStatus, turnHasToolCall,
} from './lib/idle.mjs'
import {
  PREFIX_DEFAULTS, normalizePrefix, splitStablePrefix, segmentMessages,
  hashSegment, compressionCost, canonicalMessage,
} from './lib/prefix.mjs'
import { registerCtxAlert, ctxAlertHealth } from './lib/ctx-alert/index.mjs'

export const name = 'dsh-slim-context'

// 不强制依赖任何服务：拿不到 agent.session / tokenMeter 就安静待着
export const inject = []

export {
  PLAN_DEFAULTS as DEFAULTS,
  IDLE_DEFAULTS,
  PREFIX_DEFAULTS,
  planTrim,
  planIdleArchive,
  planToolBatchArchive,
  normalizeIdle,
  normalizePrefix,
  splitStablePrefix,
  segmentMessages,
  hashSegment,
  compressionCost,
  canonicalMessage,
  detectDoneWords,
  diffTaskDone,
  parseTaskStatus,
  turnHasToolCall,
  buildPlaceholder,
  dropFileName,
  isPlaceholder,
  classify,
  messageChars,
  makePlaceholderMessage,
  buildHandoffText,
  appendFoldNode,
  searchFolds,
  healthFold,
  normalizeFoldRounds,
  planFoldRounds,
  renderArchiveDoc,
  renderCard,
  writeFoldArchive,
  healthFoldRounds,
  buildBrief,
  alarmPaths,
}

const TOGGLES = ['enableTrim', 'enableMeter', 'enableHandoff', 'enableBoot', 'enableAlarm', 'enableIdleArchive']
// 默认只有这五块是开的；告警是 opt-in（master 2026-11-28 定：告警停掉）
const ON_BY_DEFAULT = new Set(['enableTrim', 'enableMeter', 'enableHandoff', 'enableBoot', 'enableIdleArchive'])

/** 把散在各模块的默认值和配置合并成一份，顺手补全所有绝对路径。 */
export function resolveConfig(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const home = os.homedir()
  // 2026-11-28 定：workspace 不再写死 im。配置留空时，各模块按「当前会话的 cwd」自己解析，
  // 拿不到 cwd 才回退 ~/.dsh/im。这里只记下「人有没有显式指定」，并把派生路径填成 im 那套
  // 作为最后兜底（模块看到 workspaceExplicit=false 时会优先用会话 cwd）。
  const rawWorkspace = String(src.workspace || process.env.DSH_SLIM_CONTEXT_HOME || '').trim()
  const workspace = path.resolve(rawWorkspace || path.join(home, '.dsh', 'im'))
  const cfg = {
    ...PLAN_DEFAULTS,
    ...IDLE_DEFAULTS,
    ...METER_DEFAULTS,
    ...HANDOFF_DEFAULTS,
    ...FOLD_DEFAULTS,
    ...FOLD_ROUNDS_DEFAULTS,
    ...BOOT_DEFAULTS,
    ...FINGERPRINT_DEFAULTS,
    ...ALARM_DEFAULTS,
    ...src,
  }

  cfg.workspace = workspace
  cfg.workspaceExplicit = Boolean(rawWorkspace)
  // 哪些路径是人在配置里显式写死的（写了就原样用，不按会话 cwd 重算）
  const has = (key) => Boolean(String(src[key] ?? '').trim())
  cfg.explicit = {
    handoffFile: has('handoffFile'),
    handoffDir: has('handoffDir'),
    handoffLogFile: has('handoffLogFile'),
    handoffTasksFile: has('handoffTasksFile'),
    handoffContinuityFile: has('handoffContinuityFile'),
    bootTasksFile: has('bootTasksFile'),
    bootContinuityFile: has('bootContinuityFile'),
    bootSeenFile: has('bootSeenFile'),
    idleTasksFile: has('idleTasksFile'),
    idleStateFile: has('idleStateFile'),
  }
  cfg.enabled = cfg.enabled !== false
  // 2026-12-07：每日提炼的轨道/问题草稿默认不写（与提炼 v2 重叠）；要写配 writeDrafts: true
  cfg.writeDrafts = cfg.writeDrafts === true
  for (const key of TOGGLES) {
    cfg[key] = ON_BY_DEFAULT.has(key) ? cfg[key] !== false : cfg[key] === true
  }

  // 裁剪
  cfg.archiveDir = cfg.archiveDir || path.join(home, '.dsh', 'slim-context')
  // 测量
  cfg.sessionsRoot = cfg.sessionsRoot || path.join(home, '.dsh', 'sessions')
  // 交接（只在压缩后写；来源是任务账 + 接续，不读现在.md 也不用状态文件）
  // handoffFile 是「最近一份」镜像（兼容老读法），每会话的权威副本在 handoffDir/<会话id>.md
  cfg.handoffFile = cfg.handoffFile || path.join(workspace, 'shared', '交接.md')
  cfg.handoffDir = cfg.handoffDir || path.join(workspace, 'shared', '交接')
  cfg.handoffLogFile = cfg.handoffLogFile || path.join(workspace, 'state', 'handoff.log')
  cfg.handoffTasksFile = cfg.handoffTasksFile || path.join(workspace, '任务.md')
  cfg.handoffContinuityFile = cfg.handoffContinuityFile || path.join(workspace, 'shared', '接续.md')
  // 闲置/事件归档
  cfg.idleTasksFile = cfg.idleTasksFile || path.join(workspace, '任务.md')
  cfg.idleStateFile = cfg.idleStateFile || path.join(workspace, 'state', 'idle-archive.json')
  // 首轮
  cfg.bootTasksFile = cfg.bootTasksFile || path.join(workspace, '任务.md')
  cfg.bootContinuityFile = cfg.bootContinuityFile || path.join(workspace, 'shared', '接续.md')
  cfg.bootSeenFile = cfg.bootSeenFile || path.join(workspace, 'state', 'boot-brief-seen.json')
  // 告警（默认关；路径留着，万一显式 opt-in 也只写日志）
  const ap = alarmPaths(workspace)
  cfg.alarmStateFile = cfg.alarmStateFile || ap.state
  cfg.alarmLogFile = cfg.alarmLogFile || ap.log
  cfg.alarmHistoryDir = cfg.alarmHistoryDir || ap.history
  cfg.inboxDir = cfg.inboxDir || ap.inbox

  return cfg
}

/**
 * 插件自检：折叠节点最近写入时间 + 检索是否可用。
 * 只读、不写文件、不抛异常；配置缺省时跟现有 workspace 解析走（不写死路径）。
 * @param {object} config cordis.patch.yml 里 config: 那一块（可省略）
 * @returns {object} healthFold 的结果（ok / lastFoldAt / lastWriteAt / searchable / files / note）
 */
export function health(config = {}) {
  const out = {
    ok: false, foldFile: '', foldNodes: 0, lastFoldAt: '', lastWriteAt: '',
    searchable: false, files: 0, note: '',
    foldRounds: null,
  }
  try {
    const cfg = resolveConfig(config)
    // workspaceExplicit=false 时传空串，让模块按会话 cwd / 默认 ws 解析，跟别的模块保持一致
    const fold = healthFold({ workspace: cfg.workspaceExplicit ? cfg.workspace : '', config: cfg })
    Object.assign(out, fold || {})
    out.ok = Boolean(fold && fold.ok)
    try {
      out.foldRounds = healthFoldRounds({ config: cfg })
    } catch (e) {
      out.note = `折叠轮次 health 失败：${String(e?.message || e)}`
    }
  } catch (e) {
    out.note = `health 失败：${String(e?.message || e)}`
  }
  return out
}

/**
 * 插件入口。
 * @param {object} ctx DSH 插件上下文
 * @param {object} config cordis.patch.yml 里 config: 那一块
 * @returns {{cfg:object, modules:object, enabled:string[]}}
 */
export function apply(ctx = {}, config = {}) {
  // 上下文占用告警（2026-12-03 由 dsh-ctx-alert 并入）
  try { registerCtxAlert(ctx) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/index.js", e) }
  const cfg = resolveConfig(config)
  const modules = {}

  if (!cfg.enabled) {
    ctx.logger?.info?.('[slim-context] disabled by config')
    return { cfg, modules, enabled: [] }
  }

  let meter = null
  if (cfg.enableMeter) {
    meter = createMeter(ctx, cfg)
    modules.meter = meter
  }

  // 写会话日志的唯一入口：只在实际开着的 step 里写，没开着的步就排队等 step/start 补写
  const appender = installSafeAppend(ctx, { tag: 'slim-context', logFile: path.join(cfg.archiveDir, 'slim-context.log') })
  modules.appender = appender

  // 会话面板（2026-12-02 master 定）：宿主 API + slim_retrieve 工具；客户端在 lib/panel-client.js
  try {
    modules.panel = installPanel(ctx, cfg)
  } catch (error) {
    ctx.logger?.warn?.('[slim-context] 面板挂载失败（不影响裁剪）：' + (error?.message ?? error))
  }

  // 交接只跟着归档/压缩走：先建 writer，再把它交给 idle / trim
  let handoff = null
  if (cfg.enableHandoff) {
    // 记忆页收拢（2026-11-30 master 定）：只写每会话一份 shared/交接/<会话id>.md，
    // 不再往 shared/交接.md 做「最近一份」镜像——那份文件从此由 记忆.md 接管入口。
    handoff = installHandoff(ctx, { ...cfg, handoffMirror: false })
    // 写入目标切换（2026-12-01 master 定）：每写一份交接，就往 shared\记忆.md 追加一行指针，
    // 记忆页从此是唯一入口；交接原文仍按会话单独落盘，不搬动。
    try {
      const origWrite = typeof handoff?.write === 'function' ? handoff.write.bind(handoff) : null
      if (origWrite) {
        const memoryPage = path.join(cfg.workspace, 'shared', '记忆.md')
        const counterFile = path.join(cfg.workspace, 'state', 'handoff-count.json')
        const readCount = () => { try { return JSON.parse(fs.readFileSync(counterFile, 'utf8')) || {} } catch { return {} } }
        handoff.write = (input = {}) => {
          const out = origWrite(input)
          try {
            // 2026-12-02 master 定：记忆页一天只记一条，带累计次数；别每写一份交接就追加一行刷屏。
            const day = new Date().toISOString().slice(0, 10)
            const c = readCount()
            const total = Number(c.total || 0) + 1
            const today = c.day === day ? Number(c.today || 0) + 1 : 1
            try {
              fs.mkdirSync(path.dirname(counterFile), { recursive: true })
              fs.writeFileSync(counterFile, JSON.stringify({ day, today, total }), 'utf8')
            } catch { /* 计数写不进去不影响写交接 */ }
            if (today === 1) {
              const file = out?.file || out?.path || ''
              const tail = file ? `，首份 ${path.basename(String(file))}` : ''
              const line = `- ${day} · 今天开始写交接（此前累计 ${total - 1} 次）；原文在 shared\\交接\\<会话id>.md${tail}\n`
              fs.appendFileSync(memoryPage, line, 'utf8')
            }
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/index.js", e) }
          return out
        }
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/index.js", e) }
    modules.handoff = handoff
  }

  // 闲置/事件归档；trim 开着就搭同一个 pre-step，trim 关掉才自己挂一个
  let idle = null
  if (cfg.enableIdleArchive) {
    idle = createIdleArchive(ctx, cfg, { handoff, appender })
    modules.idle = idle
  }

  if (cfg.enableTrim) modules.trim = installTrim(ctx, cfg, { meter, handoff, idle, appender })
  else if (idle) installIdleArchive(ctx, cfg, { handoff, idle, appender })
  // 对话轮次折叠：平台 compact 之后还压不下去时接上（2026-11-30 master 定）
  if (cfg.enableFoldRounds !== false) {
    modules.foldRounds = installFoldRounds(ctx, cfg, {
      meter, appender, appendFold: appendFoldNode, workspace: cfg.workspaceExplicit ? cfg.workspace : '',
      logFile: path.join(cfg.archiveDir, 'slim-context.log'),
    })
  }
  // 溢出抢救（2026-12-02 master 定）：接口报上下文超限时，跳过阈值强制折一轮再放行
  if (cfg.enableOverflowRescue !== false && modules.foldRounds?.force) {
    try {
      modules.overflow = installOverflowRescue(ctx, cfg, {
        log: (m) => ctx.logger?.info?.(`[slim-context] ${m}`),
        forceCompact: async (agent) => {
          const r = modules.foldRounds.force(agent)
          return { ok: Boolean(r && r.folded), reason: r?.reason || '' }
        },
      })
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 溢出抢救没挂上：${error?.message ?? error}`)
    }
  }
  if (cfg.enableBoot) modules.boot = installBoot(ctx, cfg)
  // 任务认领工具（2026-12-03 由 dsh-boot-brief 并入）：认领 / 放掉 / 看状态，
  // 认领表在 <workspace>/state/claims.json，跨会话共享。跟首轮注入共用 enableBoot 闸门。
  if (cfg.enableBoot) {
    try {
      ctx.inject(['tools'], (toolCtx) => {
        const tools = toolCtx.get('tools')
        if (!tools || typeof tools.register !== 'function') return
        const ws = cfg.workspace
        toolCtx.effect(
          () =>
            tools.register({
              name: 'task_claim',
              description:
                '【slim-context·首轮简报】 接着干：从 任务.md 的进行中/待办里认领一条还没人认领的活，返回接了哪条。' +
                '新会话接管旧任务先跑这个，别抢【已认领】的；action=release 放掉自己认的、status 看谁认了哪条。',
              parameters: {
                type: 'object',
                properties: {
                  action: {
                    type: 'string',
                    enum: ['claim', 'release', 'status'],
                    description: 'claim 认领一条（默认）；release 放掉自己认领的；status 看谁认了哪条',
                  },
                },
                required: [],
                additionalProperties: false,
              },
              output: {
                schema: {
                  type: 'object',
                  properties: { message: { type: 'string' } },
                  required: ['message'],
                  additionalProperties: true,
                },
                render: (_a, v) => [{ type: 'text', text: String(v?.message ?? '') }],
              },
              execute: async (args) => {
                const action = String(args?.action || 'claim')
                try {
                  if (action === 'release') return releaseOne(ws)
                  if (action === 'status') return { ok: true, message: claimsStatus(ws) }
                  return claimOne(ws)
                } catch (e) {
                  return { ok: false, message: `认领出错：${e?.message ?? e}` }
                }
              },
            }),
          'dsh-slim-context: task claim',
        )
      })
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 任务认领工具没挂上：${error?.message ?? error}`)
    }
  }
  // 裁剪指纹卡（2026-12-03 master 定）：把裁剪时的要点补回 systemPrompt 最前面。
  // 只读 <workspace>/state/fingerprint/<sid>.json，不碰会话 surface，不影响裁剪判定。
  // 跟首轮注入共用 enableBoot 闸门：关首轮时 systemPrompt 一个 section 都不注册。
  if (cfg.enableBoot && cfg.enableFingerprint !== false) {
    try {
      ctx.inject(['systemPrompt'], (guardCtx) => {
        const prompt = guardCtx.get('systemPrompt')
        if (!prompt || typeof prompt.section !== 'function') return
        guardCtx.effect(
          () =>
            prompt.section({
              name: 'slim-fingerprint',
              order: 165,
              text: (context) => {
                try {
                  const sid = String(context?.agent?.session?.id ?? '')
                  if (!sid) return ''
                  // 2026-12-07 master 定：鱼世界会话不注指纹卡
                  if (isYuyuWakeSession(context?.agent?.session)) return ''
                  const __card = buildFingerprintCard(cfg.workspace, sid, { maxChars: cfg.fingerprintMaxChars })
                  recordHeartbeat('slim-context', sid, String(__card || '').length)
                  return __card
                } catch {
                  return ''
                }
              },
            }),
          'dsh-slim-context: fingerprint card (trim recap)',
        )
      })
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 指纹卡没挂上：${error?.message ?? error}`)
    }
  }
  if (cfg.enableAlarm) modules.alarm = installAlarm(ctx, cfg, { meter })
  // 老会话归档（2026-12-02 master 定）：超过 pruneDays 天的会话目录每天挪一次，侧栏只留最近几天
  if (cfg.enableSessionPrune !== false) {
    try {
      modules.sessionPrune = installSessionPrune(ctx, cfg, { log: (m) => ctx.logger?.info?.(`[slim-context] ${m}`) })
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 老会话归档没挂上：${error?.message ?? error}`)
    }
  }

  // 原文归档瘦身（2026-12-01 master 定）：落盘只留聊天，超过 7 天的 dropped-*.jsonl 自动压成 .zst
  void import('./lib/archive.mjs')
    .then(({ compressOldDropped }) => { try { compressOldDropped(cfg.archiveDir, { days: 7 }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/index.js", e) } })
    .catch(() => {})

  // 每日提炼（2026-12-01 master 定）：攒满一天的归档 → 抽成轨道草稿/问题草稿，原文只留聊天
  if (cfg.enableDailyDistill !== false) {
    void import('./lib/distill.mjs')
      .then(({ installDailyDistill }) => {
        try {
          modules.distill = installDailyDistill(ctx, {
            droppedDir: cfg.archiveDir,
            sessionsRoot: path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions'),
            outDir: path.join(cfg.workspace, 'shared', 'tracks-drafts'),
            // 2026-12-07：轨道草稿/问题草稿默认不写（与提炼 v2 重叠）；配 writeDrafts: true 才写
            writeDrafts: cfg.writeDrafts === true,
            // 全自动：命令进运维页固定轨道，报错进问题集（2026-12-01 master 定）
            trackFile: path.join(cfg.workspace, 'shared', '资料', '运维.md'),
            issueFile: path.join(cfg.workspace, '问题集.md'),
            stateFile: path.join(path.dirname(cfg.stateFile || path.join(cfg.workspace, 'state', 'x')), 'distill.json'),
          })
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/index.js", e) }
      })
      .catch(() => {})
  }

  // 记忆页守卫生（2026-11-30 master 定）：体积体检 + 大日志按月切档，只动体积不动内容
  if (cfg.enableMemGuard !== false) {
    modules.memGuard = installMemGuard(ctx, {
      sharedDir: path.join(cfg.workspace, 'shared'),
      archiveDir: path.join(cfg.workspace, 'shared', '归档'),
      logFile: path.join(cfg.archiveDir, 'memguard.log'),
      ...(cfg.memGuard || {}),
    })
  }

  const enabled = TOGGLES.filter((key) => cfg[key])
  ctx.logger?.info?.(
    '[slim-context] loaded: '
    + enabled.map((k) => k.replace(/^enable/, '').toLowerCase()).join(' / ')
    + ` · 裁剪 ${cfg.mode === 'emergency' ? `占用${cfg.pressureStartPct}%起压到${cfg.pressureTargetPct}%（低于${cfg.pressureTargetPct}%不再压，涨回${cfg.pressureStartPct}%才再压）` : cfg.mode === 'off' ? '关闭（一刀不裁）' : `固定预算 重${cfg.recentTurns}轮/上限${cfg.maxChars}字`}`
    + ` · 闲置/${cfg.idleArchiveMinutes > 0 ? `${cfg.idleArchiveMinutes}分钟` : '时间规则关'}或事件办完就归档（保留最近${cfg.idleKeepTurns}轮）`
    + ` · 工具批次 ${cfg.enableToolBatchArchive ? `≥${cfg.toolBatchMinCalls}次/${cfg.toolBatchMinChars}字就归档，留${cfg.toolBatchKeep}对` : '关'}`
    + ` · 交接 ${cfg.handoffOnCompress ? '每次压缩/归档后写一次' : '关'}`
    + ` · 告警 ${cfg.enableAlarm ? (cfg.alarmPush ? '开（含推送）' : '只写日志/不推送') : '关（默认）'}`,
  )
  if (!cfg.enableMeter && cfg.enableTrim) {
    ctx.logger?.warn?.('[slim-context] enableMeter=false：裁剪拿不到真实占用，会安静待着（首轮注入不受影响）')
  }
  if (!cfg.enableTrim && cfg.enableHandoff) {
    ctx.logger?.warn?.('[slim-context] enableTrim=false：百分比压缩不跑，闲置/事件归档照常')
  }

  // 入口压缩（2026-12-04，学 CCI）：先把实现摘掉——挂 tools/post-execute 之后工具层整体报
  // Cannot read properties of undefined (reading 'kind')（工具不可用），确认是钩子接法不对。
  // 裁剪、归档、交接、面板、首轮简报等原有功能不受影响，照常工作。
  // 重新做的时候：不要是事件钩子，改在 trim 判定里顺带压「新进的大工具输出」，不碰事件层。
  // 旧实现留在 lib/intake-trim.mjs / lib/intake-hook.mjs，仅作参考，不再调用。


  return { cfg, modules, enabled }
}

export default { name, inject, apply }
