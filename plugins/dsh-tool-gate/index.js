// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * dsh-tool-gate — 工具分组 + 按需开放 + 闲置自动回收 + 用量统计。
 *
 * 平时模型只看得到「常驻」工具，其余按组藏起来，连定义都不发；
 * 需要时调 tool_gate 开一组，这组工具立刻可用，管整个会话。
 * 组只要还在用就一直留着：每调一次组里的工具就刷新 lastUsed 并落盘；
 * 距最后一次使用超过 idleMinutes（默认 30 分钟）才自动收回，省 token。
 *
 * 配置在 ~/.dsh/im/tool-groups.json：
 *   { "keep": ["常驻工具名..."], "groups": { "组名": ["工具名..."] },
 *     "trim": {...}, "autoClose": true, "idleMinutes": 30,
 *     "idle": { "keepGroups": [] } }
 * autoClose:false = 不自动关组；老配置里的 idle.minutes / idle.enabled 仍兼容。
 *
 * 用量统计写 ~/.dsh/im/tool-gate-stats.json（每次工具调用、每次开组都立刻落盘，
 * 记毫秒级 lastUsedMs，重启后还能接着算闲置），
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

// 按组给不同闲置分钟数的缺省值：协作/杂项/后台任务轻，图音视频/表情/群文件重
const IDLE_MINUTES_BY_GROUP = {
  协作: 60,
  杂项: 60,
  后台任务: 60,
  定时: 45,
  修图: 15,
  视频: 15,
  语音: 15,
  表情库: 15,
  IM群文件: 15,
}

// idle 的缺省值；配置里只写了一半也按这里补齐
const IDLE_DEFAULT = {
  autoClose: true,
  idleMinutes: 30,
  idleMinutesByGroup: { ...IDLE_MINUTES_BY_GROUP },
  keepGroups: [],
}

/**
 * 归一化配置。顶层 autoClose / idleMinutes / idleMinutesByGroup 优先，
 * 老配置的 idle.enabled / idle.minutes 仍兼容（不写就用缺省）。
 * 组名统一转小写存，取的时候也按小写比对。
 */
export function normalizeIdle(raw, top) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const root = top && typeof top === 'object' && !Array.isArray(top) ? top : {}
  const num = (value, fallback) => {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  const byGroup = {}
  const mapSrc = root.idleMinutesByGroup ?? src.idleMinutesByGroup
  if (mapSrc && typeof mapSrc === 'object' && !Array.isArray(mapSrc)) {
    for (const [k, v] of Object.entries(mapSrc)) {
      const n = Number(v)
      const key = String(k).trim().toLowerCase()
      if (key && Number.isFinite(n) && n >= 0) byGroup[key] = n
    }
  }
  for (const [k, v] of Object.entries(IDLE_MINUTES_BY_GROUP)) {
    const key = k.toLowerCase()
    if (!(key in byGroup)) byGroup[key] = v
  }
  return {
    autoClose: root.autoClose !== false && src.enabled !== false, // 只认明确写 false
    idleMinutes: num(root.idleMinutes, num(src.minutes, IDLE_DEFAULT.idleMinutes)),
    idleMinutesByGroup: byGroup,
    keepGroups: Array.isArray(src.keepGroups)
      ? src.keepGroups.map((x) => String(x)).filter(Boolean)
      : [],
  }
}

/** 取这一组的闲置分钟数：组里配了用组里的，没配用顶层 idleMinutes。 */
export function minutesForGroup(cfg, group) {
  const fallback = Number(cfg?.idleMinutes)
  const def = Number.isFinite(fallback) && fallback >= 0 ? fallback : IDLE_DEFAULT.idleMinutes
  const map = cfg?.idleMinutesByGroup
  const key = String(group ?? '').trim().toLowerCase()
  if (!key || !map || typeof map !== 'object') return def
  const n = Number(map[key])
  return Number.isFinite(n) && n >= 0 ? n : def
}

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG, 'utf8').replace(/^\uFEFF/, '')
    const json = JSON.parse(raw)
    return {
      keep: json.keep || [],
      groups: json.groups || {},
      trim: json.trim || null,
      idle: normalizeIdle(json.idle, json),
    }
  } catch {
    return { keep: [], groups: {}, trim: null, idle: normalizeIdle(null, null) }
  }
}

/**
 * 纯函数：这一组该不该按闲置关掉。
 * 只有「距最后一次使用 ≥ 该组的闲置分钟数」才关（组里配了用组里的，没配用顶层 idleMinutes）：
 * - autoClose 为 false → 永不自动关；
 * - busyElsewhere（别的会话/子代理/后台任务刚用过）→ 不关；
 * - 本轮或上一轮刚用过（turn 差 ≤ 1）→ 不关，别切正在进行中的会话。
 */
export function shouldIdleClose(lastUsedMs, lastTurn, nowMs, turn, cfg, busyElsewhere = false, group = '') {
  if (!cfg || cfg.autoClose === false || cfg.enabled === false) return false
  const used = Number(lastUsedMs)
  if (!Number.isFinite(used)) return false
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  if (now < used) return false
  if (busyElsewhere) return false
  const needMs = minutesForGroup(cfg, group) * 60000
  if (now - used < needMs) return false
  const usedTurn = Number.isFinite(Number(lastTurn)) ? Number(lastTurn) : 0
  const curTurn = Number.isFinite(Number(turn)) ? Number(turn) : 0
  return curTurn - usedTurn > 1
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
  // 内存里累加，工具一用就立刻落盘（lastUsedMs 要准），写失败只记日志。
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
    if (!Number.isFinite(Number(row.lastUsedMs))) row.lastUsedMs = 0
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
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-gate/index.js", e) }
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
    const now = Date.now()
    const st = usageOf(agent)
    st.groups.set(String(group).toLowerCase(), { at: now, turn: st.turn })
    // 内存里的启用状态立刻生效（opened 已在调用方加过），时间也落盘
    const row = statsRow(group)
    row.lastUsedMs = now
    row.lastUsed = fmtMinute(now)
    statsDirty += 1
    flushStats(true)
  }

  function noteUse(agent, group) {
    const now = Date.now()
    const st = usageOf(agent)
    st.groups.set(String(group).toLowerCase(), { at: now, turn: st.turn })
    const row = statsRow(group)
    row.calls = Number(row.calls || 0) + 1
    row.lastUsed = fmtMinute(now)
    row.lastUsedMs = now // 每次用都续命；毫秒精度，供闲置判断和重启后恢复
    statsDirty += 1
  }

  // 工具被调用就记一笔（不分成功失败，只要真的调了就算在用）
  function recordToolUse(exec) {
    const agent = exec?.agent
    const tool = exec?.name
    if (!agent || !tool) return
    const low = String(tool).toLowerCase()
    if (low === GATE) return
    const group = groupOfTool(low)
    if (!group) return
    noteUse(agent, group)
    // 立刻落盘：别等攒够次数，组刚用过就该留下时间
    flushStats(true)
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
   * 别的会话、子代理或后台任务是不是刚用过这一组。
   * 有就跳过回收，等它自己闲够久再说。
   */
  function groupBusyElsewhere(agent, group, nowMs, idle) {
    const low = String(group).toLowerCase()
    const windowMs = minutesForGroup(idle, low) * 60000
    for (const [other, st] of usage) {
      if (other === agent) continue
      const rec = st.groups.get(low)
      if (!rec) continue
      if (!openSet(other).has(low)) continue
      if (nowMs - Number(rec.at) < windowMs) return true
    }
    return false
  }

  /**
   * 把开了够久没用的组收回去：从 opened 移除 + 重新应用 restrict（真藏）。
   * 返回这次关掉的组；出错只抛给调用方记日志，不影响请求。
   */
  function checkIdle(agent, turn, nowMs) {
    const cfg = readConfig()
    const idle = cfg.idle
    if (!idle.autoClose) return []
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
        // 本会话没记录过：优先拿落盘的最后使用时间，没记录才从现在开始算
        const persisted = Number(stats.groups[group]?.lastUsedMs)
        const at = Number.isFinite(persisted) && persisted > 0 && persisted <= nowMs ? persisted : nowMs
        st.groups.set(low, { at, turn })
        continue
      }
      const busy = groupBusyElsewhere(agent, group, nowMs, idle)
      if (!shouldIdleClose(rec.at, rec.turn, nowMs, turn, idle, busy, group)) continue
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
          '【tool-gate·工具闸】 按需开工具组。不带参数=看有哪些组和每组里有什么；action=open + group=组名 打开整组（本会话一直有效）；action=close 收回。',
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
        const hiddenList = [...hiddenFor(agent)].filter((n) => {
          // 2026-12-10 修：restrict({deny}) 遇到「不在注册表里的名字」整条抛错，
          // 以前组配置里写了 schedule_delete / interrupt_agent 这类实际不存在的名字，
          // 一抛就被 catch 吞掉——工具定义照样全发。先按注册表过滤一遍。
          try {
            return typeof scoped.get === 'function' ? Boolean(scoped.get(n)) : true
          } catch {
            return true
          }
        })
        if (hiddenList.length === 0 || typeof scoped.restrict !== 'function') return
        disposeRestriction = scoped.restrict({ deny: hiddenList }) ?? null
      } catch (error) {
        ctx.logger?.warn?.(`tool-gate: restrict 失败：${error?.message ?? error}`)
      }
    }
    reapplyMap.set(agent, reapply)
    reapply()

    // 拦执行：藏起来的工具被调用就提示先开组；没被挡的一律记一次使用（用一次续一次命）
    // 注意：新版 DSH 的 guard 回调不一定给 next，用 rest 参数兜住，别再直接调 next()
    scoped.guard?.((...guardArgs) => {
      const execution = guardArgs[0] ?? {}
      const guardNext = guardArgs.find((a) => typeof a === 'function')
      if (hiddenFor(agent).has(execution.name)) {
        const { groups } = readConfig()
        const group = Object.keys(groups).find((g) =>
          groups[g].some((t) => String(t).toLowerCase() === String(execution.name).toLowerCase())
        )
        return `工具 ${execution.name} 在未打开的组「${group}」里，先调 ${GATE}({"action":"open","group":"${group}"})`
      }
      // 没被挡的调用就在用这一组：立刻把这一组的 lastUsed 续上并落盘
      try {
        const group = groupOfTool(execution.name)
        if (group) {
          noteUse(agent, group)
          flushStats(true)
        }
      } catch (error) {
        ctx.logger?.warn?.(`tool-gate: 记使用失败：${error?.message ?? error}`)
      }
      return typeof guardNext === 'function' ? guardNext() : undefined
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
    ctx.on('tools/post-execute', async (...hookArgs) => {
      const exec = hookArgs[0]
      const postNext = hookArgs.find((a) => typeof a === 'function')
      const out = typeof postNext === 'function' ? await postNext() : hookArgs[1]
      try {
        recordToolUse(exec)
      } catch (error) {
        ctx.logger?.warn?.(`tool-gate: 记录工具使用失败：${error?.message ?? error}`)
      }
      return out
    })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-gate/index.js", e) }

  // 插件卸下时把没落盘的统计写掉
  try {
    ctx.effect(() => () => flushStats())
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-gate/index.js", e) }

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
