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
  } catch {}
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
    '自检四类：',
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
      `dsh-selfcheck 加载：每天 ${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')} 跑全部四类`,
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
        try { agentsRef = c.get('agents') || null } catch {}
      })
    }
  } catch {}
  let stopBoot = () => {}
  try {
    stopBoot = scheduleBootCheck({ dir, cfg, log, getAgents: () => agentsRef })
  } catch (err) {
    log('排启动自检失败：' + (err && err.stack ? err.stack : err))
  }

  if (ctx && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        try { stop() } catch {}
        try { stopBoot() } catch {}
      })
    } catch {}
  }

  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() =>
      tools.register({
        name: 'selfcheck',
        description:
          '跑本机自检：bom（BOM 体检）/ tree（记忆树体检）/ path（路径体检）/ scan（家底实况），结果写 last-report.md 与 history.jsonl。action=list 看四类；run 跑（target 默认 all，fix 只对 bom）；last 看上次结果。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'run', 'last'], description: '默认 run' },
            target: {
              type: 'string',
              enum: ['all', 'bom', 'tree', 'path', 'scan'],
              description: 'run 用：跑哪类，默认 all',
            },
            fix: { type: 'boolean', description: '只对 bom 有意义：传 --fix 自动修' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const action = args?.action || 'run'
          if (action === 'list') {
            return { action, text: listText(dir) }
          }
          if (action === 'last') {
            return { action, text: readLast(dir) }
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
