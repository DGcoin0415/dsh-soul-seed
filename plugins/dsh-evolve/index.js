// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-evolve · 自进化（通用插件，2026-12-09 master 定）
 *
 * 一句话：按主体收集本机证据 → 查问题 → 只在白名单内调参数（有界、可回滚）→
 * 要人批的写待批清单。全程本地，不调模型、不花 token。
 *
 * 工具 `evolve`：
 *   run     跑一轮（主体默认 yuyu，也可传别的主体）
 *   dry     干跑（只看不改）
 *   status  看当前参数、上次跑的结果、可回滚记录
 *   rollback 回滚最近一次参数调整
 *   subjects 列出已注册的主体
 *
 * 主体注册：别的插件 import { registerSubject } 把自己的适配器塞进来即可。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runEvolution, rollbackLast as engineRollback } from './lib/engine.mjs'
import { runBoundedEvolution } from './lib/auto-apply.mjs'
import { loadConfigSubjects, SUBJECTS_FILE } from './lib/subjects.mjs'
import { makeSystemSubject } from './lib/system.mjs'
import { makeGatesSubject } from './lib/gates.mjs'

const HOME = os.homedir()
const DSH = path.join(HOME, '.dsh')
const PLUGINS = path.join(DSH, 'plugins')

/** 已注册主体：name → { subject, loadState, saveState } */
const SUBJECTS = new Map()

export function registerSubject(name, adapter) {
  if (!name || !adapter) return false
  SUBJECTS.set(String(name), adapter)
  return true
}

/** 内置主体：鱼世界（懒加载，避免循环依赖）。 */
async function builtinYuyu() {
  try {
    const mod = await import('../dsh-yuyu-world/lib/evolve.mjs')
    const yuyuDir = path.join(DSH, 'yuyu')
    const subject = mod.makeSubject(yuyuDir)
    // 2026-12-17 交接单第 ④ 条：白名单内自动改要先跑全套 selftest，红就回滚
    if (!subject.selftest) {
      subject.selftest = { command: process.execPath, args: ['selftest.mjs'], cwd: path.join(PLUGINS, 'dsh-yuyu-world'), timeoutMs: 180000 }
    }
    return {
      subject,
      stateFile: path.join(yuyuDir, 'wake.json'),
      dir: yuyuDir,
    }
  } catch (e) {
    return null
  }
}

function readJson(p, dflt) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return dflt }
}
function writeJson(p, v) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify(v, null, 2), 'utf8')
}

async function resolveTarget(name) {
  const key = String(name || 'yuyu')
  const reg = SUBJECTS.get(key)
  if (reg) return { key, ...reg }
  // 配置化主体（2026-12-09：不一定只干鱼世界——写一段 JSON 就能接）
  try {
    const cfgList = loadConfigSubjects()
    const hit = cfgList.find((s) => s && (s.name === key || String(s.name) === key))
    if (hit) {
      const db = JSON.parse(fs.readFileSync(SUBJECTS_FILE, 'utf8'))
      const raw = (db.subjects || []).find((x) => x && (x.name === key || x.title === key))
      const stateFile = raw?.stateFile || path.join(DSH, 'evolve', `${key}.json`)
      return { key, subject: hit, stateFile, dir: path.dirname(stateFile), configPath: raw?.configPath || '' }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) }
  if (key === 'yuyu') {
    const b = await builtinYuyu()
    if (!b) throw new Error('鱼世界主体加载失败（dsh-yuyu-world 没装或路径不对）')
    return {
      key,
      subject: b.subject,
      stateFile: b.stateFile,
      dir: b.dir,
    }
  }
  if (key === 'system') {
    const subject = makeSystemSubject({ dsh: DSH, im: path.join(DSH, 'im') })
    const stateFile = path.join(DSH, 'evolve', 'system.json')
    return { key, subject, stateFile, dir: path.dirname(stateFile) }
  }
  // 2026-12-17 master 定：通用「闸 + 因果」主体（读 claim-check 拦截/提示 + 因果库；不限鱼世界）
  if (key === 'gates') {
    const subject = makeGatesSubject({ dsh: DSH, im: path.join(DSH, 'im') })
    const stateFile = path.join(DSH, 'evolve', 'gates.json')
    return { key, subject, stateFile, dir: path.dirname(stateFile) }
  }
  throw new Error(`没有这个主体：${key}（已注册：${[...SUBJECTS.keys()].join('、') || '无'}；配置：${SUBJECTS_FILE}）`)
}

function getPath(obj, dotted) {
  if (!dotted) return obj
  return String(dotted).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj)
}
function setPath(obj, dotted, val) {
  const keys = String(dotted).split('.')
  let cur = obj
  for (let i = 0; i < keys.length - 1; i++) {
    if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {}
    cur = cur[keys[i]]
  }
  cur[keys[keys.length - 1]] = val
}

async function doRun({ name = 'yuyu', dryRun = false, force = false } = {}) {
  const t = await resolveTarget(name)
  const state = readJson(t.stateFile, {})
  // 配置化主体可以指定参数在哪个嵌套路径（默认就在 state.config）
  const cfgPath = t.configPath || ''
  if (cfgPath) {
    const nested = getPath(state, cfgPath)
    state.config = nested && typeof nested === 'object' ? { ...nested } : {}
  }
  const r = runBoundedEvolution({
    subject: t.subject,
    state,
    stateFile: t.stateFile,
    dryRun,
    force,
    selftest: t.subject.selftest,
    causalFile: path.join(DSH, 'memory-index', 'causal.jsonl'),
    failuresFile: path.join(DSH, 'evolve', 'failures.jsonl'),
    save: (s) => {
      if (cfgPath) {
        setPath(s, cfgPath, s.config || {})
        delete s.config
      }
      writeJson(t.stateFile, s)
    },
  })
  return r
}

const TOOL = 'evolve'
const PARAMS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['run', 'dry', 'status', 'rollback', 'subjects'], description: 'run 跑一轮；dry 干跑；status 看现状；rollback 回滚最近一次调参；subjects 列主体' },
    subject: { type: 'string', description: '主体名，默认 yuyu（鱼世界）' },
    force: { type: 'boolean', description: 'run 用：今天已经调过也再调一次' },
  },
  required: ['action'],
  additionalProperties: false,
}

export function apply(ctx) {
  let cfg = {}
  try { cfg = ctx.config || {} } catch { cfg = {} }
  const log = (m) => { try { ctx.logger?.info?.(`[evolve] ${m}`) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) } }

  /** 所有主体：内置两个 + 配置里的。 */
  const subjectNames = async () => {
    const names = ['yuyu', 'system', 'gates']
    try {
      for (const s of loadConfigSubjects()) if (s.name && !names.includes(s.name)) names.push(s.name)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) }
    return names
  }
  /** 一轮跑全部主体（一个挂了不影响其余）。 */
  const runAll = async ({ dryRun = false, force = false } = {}) => {
    const outs = []
    for (const n of await subjectNames()) {
      try {
        const r = await doRun({ name: n, dryRun, force })
        outs.push(`## ${n}\n${r.report}`)
      } catch (e) {
        outs.push(`## ${n}\n失败：${e?.message || e}`)
      }
    }
    return outs.join('\n\n')
  }

  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools')
    if (!tools) return
    tools.register({
      name: TOOL,
      description: '【evolve·自进化】 按主体收本机证据、查问题、只在白名单内调参数（有界可回滚）、要人批的写待批清单。全程本地不花 token。action=run|dry|status|rollback|subjects。',
      parameters: PARAMS,
      output: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: true,
        },
        render: (_a, v) => [{ type: 'text', text: v.message }],
      },
      execute: async (args) => {
        const input = args || {}
        const action = String(input.action || 'status')
        const name = String(input.subject || 'yuyu')
        try {
          if (action === 'subjects') {
            const list = [...SUBJECTS.keys()]
            const builtin = (await builtinYuyu()) ? 'yuyu（鱼世界，内置）' : ''
            let fromCfg = []
            try {
              fromCfg = loadConfigSubjects().map((s) => `${s.name}（配置：${SUBJECTS_FILE}）`)
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) }
            return { message: [builtin, 'system（系统/其它插件，内置）', ...list.filter((x) => x !== 'yuyu'), ...fromCfg].filter(Boolean).join('\n') || '没有主体' }
          }

          if (action === 'status') {
            const t = await resolveTarget(name)
            const state = readJson(t.stateFile, {})
            const hist = Array.isArray(state[t.subject.historyKey || 'evolveHistory']) ? state[t.subject.historyKey || 'evolveHistory'] : []
            const bounds = t.subject.paramBounds || {}
            const lines = [`主体：${name}（${t.subject.name || ''}）`]
            lines.push('参数：' + Object.keys(bounds).map((k) => `${k}=${state.config?.[k] ?? '?'}`).join(' / '))
            lines.push(`上次跑：${state.lastEvolve ? `${state.lastEvolve.day}（${state.lastEvolve.findings} 条问题、调了 ${state.lastEvolve.applied} 个参数）` : '还没跑过'}`)
            lines.push(`可回滚记录：${hist.length} 条${hist.length ? `，最近 ${hist[hist.length - 1].key} ${hist[hist.length - 1].from}→${hist[hist.length - 1].to}` : ''}`)
            return { message: lines.join('\n') }
          }

          if (action === 'rollback') {
            const t = await resolveTarget(name)
            const state = readJson(t.stateFile, {})
            const r = engineRollback(state, t.subject)
            if (!r) return { message: '没有可回滚的参数调整' }
            writeJson(t.stateFile, state)
            return { message: `回滚：${r.key} ${r.was} → ${r.restored}` }
          }

          const dryRun = action === 'dry'
          if (name === 'all') {
            const msg = await runAll({ dryRun, force: Boolean(input.force) })
            return { message: msg }
          }
          const r = await doRun({ name, dryRun, force: Boolean(input.force) })
          const extra = []
          if (r.skipped === 'today-done') extra.push('（今天已经调过了，没再动；要重调传 force）')
          if (r.autoApply?.rolledBack) extra.push(`（自动改已回滚：${r.autoApply.stage === 'selftest' ? 'selftest 没过' : '写因果边失败'}，没写边，记了失败）`)
          if (r.causal?.written) extra.push(`（因果边已写 ${r.causal.written} 条）`)
          return { message: r.report + (extra.length ? '\n' + extra.join('\n') : '') }
        } catch (e) {
          return { message: `自进化失败：${e?.message || e}` }
        }
      },
    })
    log('工具 evolve 已注册')
  })

  // 顺带注册一个每轮注入：只在有未批条目时提醒一句（可选，默认开）
  if (cfg.enableInject !== false) {
    try {
      ctx.inject(['systemPrompt'], (promptCtx) => {
        const prompt = promptCtx.get('systemPrompt')
        if (!prompt) return
        promptCtx.effect(() => prompt.section({
          name: 'dsh-evolve',
          order: 146,
          text: () => {
            try {
              const dir = path.join(DSH, 'im', 'shared', '资料')
              const pend = []
              for (const f of fs.readdirSync(dir)) {
                if (!/^进化建议.*\.md$/.test(f)) continue
                for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/)) {
                  if (l.startsWith('- [ ]')) pend.push(l)
                }
              }
              if (!pend.length) return ''
              return `## 自进化待批（${pend.length} 条，等 master 点头）\n${pend.slice(-3).map((l) => l.replace(/^- \[ \] /, '- ')).join('\n')}`
            } catch {
              return ''
            }
          },
        }), 'dsh-evolve: 待批提醒')
      })
    } catch (e) {
      log(`注入挂不上：${e?.message || e}`)
    }
  }

  // 每天 21:40（北京时间）自己跑一轮全部主体（2026-12-10 master 定：不用人喊）
  try {
    let lastDay = ''
    const timer = setInterval(() => {
      try {
        const bj = new Date(Date.now() + 8 * 3600e3)
        const day = bj.toISOString().slice(0, 10)
        const h = bj.getUTCHours()
        const m = bj.getUTCMinutes()
        if (h < 21 || (h === 21 && m < 40)) return
        if (lastDay === day) return
        lastDay = day
        runAll({})
          .then((msg) => log(`每日自进化完成（${msg.length} 字）`))
          .catch((e) => log(`每日自进化失败：${e?.message || e}`))
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) }
    }, 60_000)
    try { ctx.effect?.(() => () => clearInterval(timer)) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/index.js", e) }
    log('每日自进化定时器已挂（21:40 北京时间）')
  } catch (e) {
    log(`定时器挂不上：${e?.message || e}`)
  }
}
