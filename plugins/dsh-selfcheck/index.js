// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

// dsh-selfcheck —— 把 im 下已有的四个自检脚本包成一个插件：手动跑 + 每日定时跑 + 结果留档。
//
// 只调用、不改动 im 下的 scan-self.mjs / path-check.mjs / bom-check.mjs / tree-check.mjs。
// 落盘目录：C:\Users\Administrator\.dsh\selfcheck
//   config.json      定时开关与时间，默认 { enabled: true, hour: 4, minute: 30 }
//   last-report.md   最近一轮的完整报告（覆盖写）
//   history.jsonl    每轮一行 JSON
//   state.json       定时轮次的 lastDay/ok（同一天成功过就不重跑）
//   run-<target>.log 逐类完整输出
import path from 'node:path'
import { appendLine } from './lib/atomic.mjs'
import { scheduleBootCheck } from './lib/boot.mjs'
import { ensureConfig, fmtTime, readConfig, selfcheckDir } from './lib/config.mjs'
import { searchFeature } from './lib/feature.mjs'
import { checkMojibake } from './lib/mojibake.mjs'
import { checkPrefix } from './lib/prefix.mjs'
import { checkLoaded, formatLoaded } from './lib/reload.mjs'
import { CHECKS } from './lib/checks.mjs'
import { readLast } from './lib/report.mjs'
import { isBusy, runSelfCheck } from './lib/run.mjs'
import { startDailySelfCheck } from './lib/schedule.mjs'

export const name = 'dsh-selfcheck'

function logPath() {
  return path.join(selfcheckDir(), 'wake.log')
}

function log(msg) {
  const line = `[${fmtTime()}] ${msg}`
  try {
    appendLine(logPath(), line)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
  return line
}

const TARGETS = CHECKS.map((c) => c.target)

function listText(dir) {
  const cfg = readConfig(dir)
  const when = cfg.enabled === false
    ? '定时已关（config.json 里 enabled=false）'
    : `每天 ${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')}（本地时间）`
  const rows = CHECKS.map(
    (c) => `- ${c.target}（${c.desc}）：${c.note}；脚本 im\\${c.script}`,
  )
  return [
    `自检 ${CHECKS.length} 类：`,
    ...rows,
    '',
    `定时：${when}`,
    `落盘：${dir}`,
  ].join('\n')
}

function runText(res) {
  if (res && res.text) return res.text
  return '自检没跑出结论。'
}

export function apply(ctx) {
  const dir = selfcheckDir()
  let cfg
  try {
    cfg = ensureConfig(dir)
  } catch (err) {
    cfg = readConfig(dir)
    log('建/读 config.json 失败：' + (err && err.message ? err.message : err))
  }

  if (cfg.enabled === false) {
    log('dsh-selfcheck 加载：定时关着（config.json enabled=false），只留手动 selfcheck run')
  } else {
    log(
      `dsh-selfcheck 加载：每天 ${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')} 跑全部 ${CHECKS.length} 类`,
    )
  }

  let stop = () => {}
  try {
    stop = startDailySelfCheck({ dir, cfg, log })
  } catch (err) {
    log('排定时任务失败：' + (err && err.stack ? err.stack : err))
  }

  // 启动（翻身）自检：只在 DSH 刚起来的进程里排一次，延迟等着它完全起来。
  // agents 服务晚点才就绪，用闭包现取，这样启动自检推 notify 时能投回会话。
  let agentsRef = null
  try {
    if (ctx && typeof ctx.inject === 'function') {
      ctx.inject(['agents'], (c) => {
        try { agentsRef = c.get('agents') || null } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
      })
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
  let stopBoot = () => {}
  try {
    stopBoot = scheduleBootCheck({ dir, cfg, log, getAgents: () => agentsRef })
  } catch (err) {
    log('排启动自检失败：' + (err && err.stack ? err.stack : err))
  }

  if (ctx && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        try { stop() } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
        try { stopBoot() } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
      })
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/index.js", e) }
  }

  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() =>
      tools.register({
        name: 'selfcheck',
        description:
          '跑本机自检：plugins/bom/tree/path/scan，结果写 last-report.md 与 history.jsonl。action=list|run|last|loaded|feature|prefix|mojibake。loaded 判加载状态（说重载前先跑）；feature 查有没有这功能（扫本地插件/安装包/DSH 安装目录）；prefix 看注入改没改；mojibake 扫乱码。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'run', 'last', 'loaded', 'feature', 'prefix', 'mojibake', 'self', 'narrow'], description: '默认 run；self=整体自我体检（冲突/重复/该优化的，跟常规自检分开）；narrow=扫所有插件里「只看一个判据」的写法' },
            target: {
              type: 'string',
              enum: ['all', 'plugins', 'bom', 'tree', 'path', 'scan'],
              description: 'run 用：跑哪类，默认 all',
            },
            fix: { type: 'boolean', description: '只对 bom 有意义：传 --fix 自动修' },
            plugin: { type: 'string', description: 'loaded 用：插件名（dsh- 可省），不填查全部' },
            q: { type: 'string', description: 'feature 用：要找的关键词，比如「轨迹」' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const action = args?.action || 'run'
          // 整体自我体检（2026-12-05 master 定）：跟常规自检分开，专查「我们这套」有没有冲突/重复/该优化的
          if (action === 'self') {
            try {
              const mod = await import('../dsh-memory-index/lib/self-audit.mjs')
              const r = await mod.runSelfAudit({})
              return { action, ...r }
            } catch (err) {
              return { action, ok: false, text: '自我体检失败：' + (err && err.message ? err.message : err) }
            }
          }
          // 窄判据扫描（2026-12-09 master 定）：看窄的毛病不该只在鱼世界修——
          // 扫所有插件里「只靠一个字段下结论」的写法，改一处之前先看同类还有几处。
          if (action === 'narrow') {
            try {
              const m = await import('./lib/narrow.mjs')
              const r = m.scanNarrow({ limit: 15 })
              return { action, ...r, text: m.formatNarrow(r) }
            } catch (err) {
              return { action, ok: false, text: '窄判据扫描失败：' + (err && err.message ? err.message : err) }
            }
          }
          if (action === 'list') {
            return { action, text: listText(dir) }
          }
          if (action === 'last') {
            return { action, text: readLast(dir) }
          }
          if (action === 'loaded') {
            try {
              return { action, text: formatLoaded(checkLoaded(args?.plugin)) }
            } catch (err) {
              return { action, ok: false, text: '查加载状态失败：' + (err && err.message ? err.message : err) }
            }
          }
          if (action === 'feature') {
            return { action, ...searchFeature(args?.q) }
          }
          if (action === 'prefix') {
            return { action, ...checkPrefix(dir) }
          }
          if (action === 'mojibake') {
            const home = process.env.USERPROFILE || process.env.HOME || ''
            const pluginRoots = [
              path.join(home, '.dsh', 'plugins'),
              path.join(home, '.dsh', 'im'),
            ]
            return { action, ...checkMojibake(pluginRoots) }
          }
          if (action !== 'run') {
            return { action, text: `不认识的 action：${action}（list / run / last）` }
          }

          const target = args?.target || 'all'
          if (target !== 'all' && !TARGETS.includes(target)) {
            return { action, text: `没有这类检查：${target}。现有：all、${TARGETS.join('、')}` }
          }
          if (isBusy()) {
            return { action, text: '已经有一轮自检在跑，等它跑完再看。' }
          }

          const targets = target === 'all' ? TARGETS.slice() : [target]
          const fix = args?.fix === true
          const res = await runSelfCheck({
            dir,
            targets,
            fix,
            trigger: '手动',
            boundaryDay: null,
          })
          return {
            action,
            ok: res.ok,
            at: res.at,
            report: res.report,
            history: res.history,
            text: runText(res),
          }
        },
      }),
    )
  })
}
