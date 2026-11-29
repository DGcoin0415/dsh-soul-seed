/**
 * dsh-tool-gate — 工具分组 + 按需开放 + 闲置自动回收 + 用量统计。
 *
 * 平时模型只看得到「常驻」工具，其余按组藏起来，连定义都不发；
 * 需要时调 tool_gate 开一组，这组工具立刻可用，管整个会话。
 * 开过的组闲置够久（idle.minutes 分钟 + idle.rounds 轮）会自动收回，省 token。
 *
 * 配置在 ~/.dsh/im/tool-groups.json：
 *   { "keep": ["常驻工具名..."], "groups": { "组名": ["工具名..."] },
 *     "trim": {...},
 *     "idle": { "enabled": true, "rounds": 3, "minutes": 30, "keepGroups": [] } }
 * 没写 idle 就用上面那组默认值；enabled:false = 这功能整个不启用（行为跟老版本一样）。
 *
 * 用量统计写 ~/.dsh/im/tool-gate-stats.json（内存累加，攒够次数或每轮开头落盘），
 * 自动关组另外记一行到 ~/.dsh/im/tool-gate.idle.log。
 * 测试用：环境变量 DSH_TOOL_GATE_DIR 能把这三个数据文件指到别的目录。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const name = 'dsh-tool-gate'

const IM_DIR = process.env.DSH_TOOL_GATE_DIR || path.join(os.homedir(), '.dsh', 'im')
const CONFIG = path.join(IM_DIR, 'tool-groups.json')
const STATS = path.join(IM_DIR, 'tool-gate-stats.json')
const IDLE_LOG = path.join(IM_DIR, 'tool-gate.idle.log')
const GATE = 'tool_gate'

// idle 的缺省值；配置里只写了一半也按这里补齐
const IDLE_DEFAULT = { enabled: true, rounds: 3, minutes: 30, keepGroups: [] }

function normalizeIdle(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const num = (value, fallback) => {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  return {
    enabled: src.enabled !== false, // 只有明确写 false 才关，缺省是开
    rounds: num(src.rounds, IDLE_DEFAULT.rounds),
    minutes: num(src.minutes, IDLE_DEFAULT.minutes),
    keepGroups: Array.isArray(src.keepGroups)
      ? src.keepGroups.map((x) => String(x)).filter(Boolean)
      : [],
  }
}

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG, 'utf8').replace(/^\uFEFF/, '')
    const json = JSON.parse(raw)
    return {
      keep: json.keep || [],
      groups: json.groups || {},
      trim: json.trim || null,
      idle: normalizeIdle(json.idle),
    }
  } catch {
    return { keep: [], groups: {}, trim: null, idle: normalizeIdle(null) }
  }
}

/**
 * 纯函数：这一组该不该按闲置关掉。
 * 两条都满足才关 —— 距最后一次使用 ≥ cfg.minutes 分钟，且距今 ≥ cfg.rounds 轮。
 * enabled 为 false 直接不关；时间/轮次参数缺省按 0 处理（即条件自动满足）。
 */
export function shouldIdleClose(lastUsedMs, lastTurn, nowMs, turn, cfg) {
  if (!cfg || cfg.enabled === false) return false
  const used = Number(lastUsedMs)
  if (!Number.isFinite(used)) return false
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const usedTurn = Number.isFinite(Number(lastTurn)) ? Number(lastTurn) : 0
  const curTurn = Number.isFinite(Number(turn)) ? Number(turn) : 0
  const minutes = Number(cfg.minutes)
  const rounds = Number(cfg.rounds)
  const needMs = (Number.isFinite(minutes) && minutes > 0 ? minutes : 0) * 60000
  const needRounds = Number.isFinite(rounds) && rounds > 0 ? rounds : 0
  return now - used >= needMs && curTurn - usedTurn >= needRounds
}

function pad(n) {
  return String(n).padStart(2, '0')
}

// 2026-11-29 02:56:12
function fmtDateTime(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

// 2026-11-29 02:56
function fmtMinute(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 压参数说明：字段名、类型、必填都留着，只把每个字段的说明砍短。
// 递归处理 properties / items，别的键原样不动。
function shrink(node, cfg, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return node
  const limit = Number(cfg.paramDesc || 0)
  if (!limit) return node
  const out = Array.isArray(node) ? [] : {}
  for (const [k, v] of Object.entries(node)) {
    if (k === 'description' && typeof v === 'string') {
      out[k] = v.length <= limit ? v : v.slice(0, limit) + '…'
      continue
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const props = {}
      for (const [pk, pv] of Object.entries(v)) {
        // 必填字段的说明给宽一点，避免用错
        props[pk] = shrink(pv, cfg, depth + 1)
      }
      out[k] = props
      continue
    }
    out[k] = v && typeof v === 'object' ? shrink(v, cfg, depth + 1) : v
  }
  return out
}

// 一个工具：顶上加一句短的（可选），参数按上面压
function shrinkTool(tool, cfg) {
  const next = { ...tool }
  if (cfg.toolDesc && typeof tool.description === 'string') {
    const full = new Set((cfg.fullDesc || []).map((x) => String(x).toLowerCase()))
    if (!full.has(String(tool.name).toLowerCase())) {
      const limit = Number(cfg.toolDesc)
      next.description = tool.description.length <= limit ? tool.description : tool.description.slice(0, limit) + '…'
    }
  }
  next.parameters = shrink(tool.parameters, cfg)
  return next
}

export function apply(ctx) {
  // agent -> 已开的组（小写）
  const opened = new Map()
  // agent -> 重新应用工具限制的函数（新版 DSH 用 tools.restrict() 真藏工具）
  const reapplyMap = new Map()
  // agent -> { turn: 当前轮次, groups: Map(小写组名 -> { at: 最后使用时间, turn: 当时轮次 }) }
  const usage = new Map()

  // ---------------------------------------------------------------- 统计
  // 内存里累加，攒够 STATS_FLUSH_EVERY 次或每轮开头落一次盘；写失败只记日志。
  const STATS_FLUSH_EVERY = 20
  let stats = loadStats()
  let statsDirty = 0

  function loadStats() {
    try {
      const raw = fs.readFileSync(STATS, 'utf8').replace(/^\uFEFF/, '')
      const json = JSON.parse(raw)
      return {
        updatedAt: typeof json.updatedAt === 'string' ? json.updatedAt : '',
        groups: json.groups && typeof json.groups === 'object' ? json.groups : {},
      }
    } catch {
      return { updatedAt: '', groups: {} }
    }
  }

  function statsRow(group) {
    const key = String(group)
    let row = stats.groups[key]
    if (!row || typeof row !== 'object') {
      row = { calls: 0, lastUsed: '', shutByIdle: 0 }
      stats.groups[key] = row
    }
    if (!Number.isFinite(Number(row.calls))) row.calls = 0
    if (!Number.isFinite(Number(row.shutByIdle))) row.shutByIdle = 0
    return row
  }

  // 原子写：先写 .tmp 再改名，避免写一半把文件弄坏
  function flushStats(force) {
    if (!force && statsDirty <= 0) return
    try {
      stats.updatedAt = fmtDateTime(Date.now())
      const tmp = `${STATS}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(stats, null, 2) + '\n', 'utf8')
      fs.renameSync(tmp, STATS)
      statsDirty = 0
    } catch (error) {
      ctx.logger?.warn?.(`tool-gate: 统计落盘失败：${error?.message ?? error}`)
    }
  }

  const openSet = (agent) => {
    let s = opened.get(agent)
    if (!s) {
      s = new Set()
      opened.set(agent, s)
    }
    return s
  }

  const usageOf = (agent) => {
    let st = usage.get(agent)
    if (!st) {
      st = { turn: 0, groups: new Map() }
      usage.set(agent, st)
    }
    return st
  }

  function agentLabel(agent) {
    try {
      const id = agent?.session?.header?.id ?? agent?.id ?? agent?.name
      if (id) return String(id)
    } catch {}
    return 'unknown'
  }

  // 哪个工具属于哪个组（大小写不敏感；一个工具配在多个组只认第一个）
  function groupOfTool(toolName) {
    const { groups } = readConfig()
    const low = String(toolName).toLowerCase()
    for (const [group, names] of Object.entries(groups)) {
      if ((names || []).some((t) => String(t).toLowerCase() === low)) return group
    }
    return null
  }

  // 手动开组也算「刚用过」，不然刚开就被闲回收
  function noteOpen(agent, group) {
    const st = usageOf(agent)
    st.groups.set(String(group).toLowerCase(), { at: Date.now(), turn: st.turn })
  }

  function noteUse(agent, group) {
    const now = Date.now()
    const st = usageOf(agent)
    st.groups.set(String(group).toLowerCase(), { at: now, turn: st.turn })
    const row = statsRow(group)
    row.calls = Number(row.calls || 0) + 1
    row.lastUsed = fmtMinute(now)
    statsDirty += 1
  }

  // 工具跑成功后记一笔：只认成功的工具调用（tools/post-execute 判 accept）
  function recordToolUse(exec) {
    const agent = exec?.agent
    const tool = exec?.name
    if (!agent || !tool) return
    const low = String(tool).toLowerCase()
    if (low === GATE) return
    const group = groupOfTool(low)
    if (!group) return
    noteUse(agent, group)
    if (statsDirty >= STATS_FLUSH_EVERY) flushStats()
  }

  function writeIdleLog(agent, item, nowMs) {
    const mins = (item.idleMs / 60000).toFixed(1)
    const line = `${fmtDateTime(nowMs)}  会话=${agentLabel(agent)}  关闭「${item.group}」  ` +
      `空闲 ${mins} 分钟 / ${item.idleTurns} 轮\n`
    try {
      fs.appendFileSync(IDLE_LOG, line, 'utf8')
    } catch (error) {
      ctx.logger?.warn?.(`tool-gate: 写闲置日志失败：${error?.message ?? error}`)
    }
  }

  /**
   * 把开了够久没用的组收回去：从 opened 移除 + 重新应用 restrict（真藏）。
   * 返回这次关掉的组；出错只抛给调用方记日志，不影响请求。
   */
  function checkIdle(agent, turn, nowMs) {
    const cfg = readConfig()
    const idle = cfg.idle
    if (!idle.enabled) return []
    const open = opened.get(agent)
    if (!open || open.size === 0) return []
    const keepSet = new Set(cfg.keep.map((x) => String(x).toLowerCase()))
    const idleKeep = new Set(idle.keepGroups.map((x) => String(x).toLowerCase()))
    const st = usageOf(agent)
    const closed = []
    for (const [group, names] of Object.entries(cfg.groups)) {
      const low = group.toLowerCase()
      if (!open.has(low)) continue
      if (idleKeep.has(low)) continue
      // 组里的工具全在常驻里（或就是 tool_gate）→ 藏了也没意义，不折腾
      const hideable = (names || []).some((t) => {
        const l = String(t).toLowerCase()
        return l !== GATE && !keepSet.has(l)
      })
      if (!hideable) continue
      let rec = st.groups.get(low)
      if (!rec) {
        // 老版本开着但没记录：从现在开始算，下一轮起才有资格关
        st.groups.set(low, { at: nowMs, turn })
        continue
      }
      if (!shouldIdleClose(rec.at, rec.turn, nowMs, turn, idle)) continue
      open.delete(low)
      closed.push({
        group,
        idleMs: Math.max(0, nowMs - rec.at),
        idleTurns: Math.max(0, turn - rec.turn),
      })
    }
    if (!closed.length) return []
    try {
      reapplyMap.get(agent)?.()
    } catch (error) {
      ctx.logger?.warn?.(`tool-gate: 闲置回收后重新限制失败：${error?.message ?? error}`)
    }
    for (const item of closed) {
      const row = statsRow(item.group)
      row.shutByIdle = Number(row.shutByIdle || 0) + 1
      statsDirty += 1
      writeIdleLog(agent, item, nowMs)
    }
    flushStats()
    return closed
  }

  // 当前该藏哪些工具：在组里、组没开、又不在 keep 里
  function hiddenFor(agent) {
    const { keep, groups } = readConfig()
    const keepSet = new Set(keep.map((x) => String(x).toLowerCase()))
    const open = openSet(agent)
    const hidden = new Set()
    for (const [group, names] of Object.entries(groups)) {
      if (open.has(group.toLowerCase())) continue
      for (const tool of names) {
        const low = String(tool).toLowerCase()
        if (!keepSet.has(low) && low !== GATE) hidden.add(tool)
      }
    }
    return hidden
  }

  // 目录给模型看：每组有哪些工具、开没开、用过几次
  function catalog(agent) {
    const { groups } = readConfig()
    const open = openSet(agent)
    return Object.entries(groups).map(([group, tools]) => ({
      group,
      open: open.has(group.toLowerCase()),
      count: tools.length,
      tools,
    }))
  }

  // ---- 注册 tool_gate ----
  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() =>
      tools.register({
        name: GATE,
        description:
          '按需开工具组。不带参数=看有哪些组和每组里有什么；action=open + group=组名 打开整组（本会话一直有效）；action=close 收回。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'open', 'close'], description: '默认 list' },
            group: { type: 'string', description: '组名，open / close 必填' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args, exec) => {
          const agent = exec?.agent
          const catalogRows = agent ? catalog(agent) : []
          const action = args?.action || 'list'
          if (action === 'list' || !args?.group) {
            const lines = catalogRows.map((r) => {
              const row = stats.groups[r.group]
              const calls = Number(row?.calls) || 0
              const last = row?.lastUsed ? `，最后 ${String(row.lastUsed).slice(-5)}` : ''
              return `${r.open ? '● 已开' : '○ 未开'} ${r.group}` +
                `（${r.count} 个，用过 ${calls} 次${last}）：${r.tools.join('、')}`
            })
            return { text: lines.length ? lines.join('\n') : '没配任何工具组' }
          }
          const wanted = String(args.group).toLowerCase()
          const hit = catalogRows.find((r) => r.group.toLowerCase() === wanted)
          if (!hit) {
            return { text: `没有这个组：${args.group}。现有：${catalogRows.map((r) => r.group).join('、')}` }
          }
          const open = openSet(agent)
          if (action === 'open') {
            open.add(wanted)
            if (agent) noteOpen(agent, hit.group)
            reapplyMap.get(agent)?.()
            return { text: `已开「${hit.group}」：${hit.tools.join('、')}。下一条消息起就能用。` }
          }
          if (action === 'close') {
            open.delete(wanted)
            reapplyMap.get(agent)?.()
            return { text: `已收回「${hit.group}」` }
          }
          return { text: `不认识的 action：${action}` }
        },
      })
    )
  })

  // ---- 每个 agent 装一层过滤 ----
  function install(agent) {
    const scoped = agent.ctx.get('tools')
    if (!scoped || typeof agent.ctx.on !== 'function') return

    // 真藏：新版 DSH 用 tools.restrict({deny}) 把工具从请求里摘掉，连定义都不发
    let disposeRestriction = null
    const reapply = () => {
      try {
        if (typeof disposeRestriction === 'function') { disposeRestriction(); disposeRestriction = null }
        const hiddenList = [...hiddenFor(agent)]
        if (hiddenList.length === 0 || typeof scoped.restrict !== 'function') return
        disposeRestriction = scoped.restrict({ deny: hiddenList }) ?? null
      } catch (error) {
        ctx.logger?.warn?.(`tool-gate: restrict 失败：${error?.message ?? error}`)
      }
    }
    reapplyMap.set(agent, reapply)
    reapply()

    // 拦执行：藏起来的工具被调用就提示先开组
    scoped.guard?.((execution) => {
      if (!hiddenFor(agent).has(execution.name)) return undefined
      const { groups } = readConfig()
      const group = Object.keys(groups).find((g) =>
        groups[g].some((t) => String(t).toLowerCase() === String(execution.name).toLowerCase())
      )
      return `工具 ${execution.name} 在未打开的组「${group}」里，先调 ${GATE}({"action":"open","group":"${group}"})`
    })

    // 每轮开头：推进轮次、把攒着的统计落盘、看看有没有该回收的组
    // （pre-step 在工具组装之前跑，回收完 restrict 立刻生效，这一轮就看不到那些工具了）
    agent.ctx.on('agent/pre-step', async (payload, next) => {
      try {
        const turn = Number(payload?.turn)
        const st = usageOf(agent)
        if (Number.isFinite(turn)) st.turn = turn
        if (payload?.step === 1) flushStats()
        checkIdle(agent, st.turn, Date.now())
      } catch (error) {
        // 回收出什么错都不能把请求弄挂
        ctx.logger?.warn?.(`tool-gate: 闲置回收失败（不影响这一轮）：${error?.message ?? error}`)
      }
      return next()
    })

    // 拦组装：把藏起来的工具定义从这一轮的提示里摘掉
    agent.ctx.on('system-prompt/assemble', async (...args) => {
      const next = args[args.length - 1]
      if (typeof next !== 'function') return args[0]
      const assembly = await next()
      if (!assembly || !Array.isArray(assembly.tools)) return assembly
      const hidden = hiddenFor(agent)
      if (hidden.size === 0) return assembly
      const { trim } = readConfig()
      const visible = assembly.tools.filter((t) => !hidden.has(t.name))
      return {
        ...assembly,
        tools: trim ? visible.map((t) => shrinkTool(t, trim)) : visible,
        sections: Array.isArray(assembly.sections)
          ? assembly.sections.filter((s) => {
              const n = typeof s?.name === 'string' && s.name.startsWith('tool:') ? s.name.slice(5) : undefined
              return n === undefined || !hidden.has(n)
            })
          : assembly.sections,
      }
    })
  }

  // ---- 使用记录（post-execute）----
  try {
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const out = await next()
      try {
        const decided = out ?? result
        if (decided && decided.kind === 'accept') recordToolUse(exec)
      } catch {}
      return out
    })
  } catch {}

  // 插件卸下时把没落盘的统计写掉
  try {
    ctx.effect(() => () => flushStats())
  } catch {}

  ctx.inject(['agents'], (c) => {
    const agents = c.get('agents')
    for (const agent of agents?.list?.() ?? []) install(agent)
    c.on('agent/created', (...args) => {
      const agent = args[0]?.agent ?? args[0]
      if (agent?.ctx) install(agent)
    })
    c.on('agent/disposed', (...args) => {
      const agent = args[0]?.agent ?? args[0]
      if (agent) {
        opened.delete(agent)
        reapplyMap.delete(agent)
        usage.delete(agent)
        flushStats()
      }
    })
  })
}
