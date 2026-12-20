// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
const __silentSeen = new Map()
function silent(file, err) {
  try {
    const msg = String((err && (err.message || err.stack)) || err || '').slice(0, 200)
    const key = file + '|' + msg
    const now = Date.now()
    const prev = __silentSeen.get(key) || 0
    if (now - prev < 60000) return
    __silentSeen.set(key, now)
    console.error('[silent] ' + file + ' :: ' + msg)
  } catch {}
}

/**
 * 鱼世界 · 唤醒对象选择（挑哪个会话叫醒）与唤醒日志 2026-12-03 从 index.js 拆出
 * 唤醒配置由 index.js 注入；只做挑选和写日志。
 */
import fs from 'node:fs'
import path from 'node:path'
import { bjDateKey, bjStamp, truncate } from './time.mjs'
import { readOwner } from './game-lock.mjs'

/** 最近活跃记录只留 7 天内、最多 20 条，别让 wake.json 无限长。 */
const RECENT_KEEP_MS = 7 * 24 * 3600_000
const RECENT_MAX = 20

/** 收窄 recentAgents：只留有效时间戳、7 天内、最多 20 条（wake-config 也用它，所以提成模块级导出）。 */
export function pruneRecentAgents(raw, now = Date.now()) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const entries = []
  for (const [id, at] of Object.entries(src)) {
    const key = String(id || '').trim()
    const ts = Number(at)
    if (!key || !Number.isFinite(ts) || ts <= 0) continue
    if (now - ts > RECENT_KEEP_MS) continue
    entries.push([key, ts])
  }
  entries.sort((a, b) => b[1] - a[1])
  const out = {}
  for (const [id, ts] of entries.slice(0, RECENT_MAX)) out[id] = ts
  return out
}

export function makeWakeAgent({ readWake, saveWake, LOG_DIR }) {
  /** 最近一次记到唤醒对象的时间（进程内节流用） */
  const learnedState = { id: '', at: 0 }

  const WAKE_TARGET_TTL_MS = 12 * 3600_000
  /** 同一会话连着调工具时，5 分钟内不重复写盘。 */
  const WAKE_TARGET_WRITE_MS = 5 * 60_000
  
  /** 子代理会话不能当唤醒对象：既不该叫醒它，也不该挑它当目标。 */
  function agentIsSubagent(agent) {
    // 先看 origin（不碰 cordis 的注入守卫，正常情况下根本不报错）
    try {
      if (String(agent?.session?.header?.origin || '') === 'subagent') return true
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-agent.mjs", e) }
    // 再兜一层 parent：新版没 inject 时读 parent 会抛，单独吞掉、不写日志（不是错，是权限守卫）
    try {
      if (agent && agent.parent !== undefined && agent.parent !== null) return true
    } catch { /* 没注入 agents 时读不了 parent，按 origin 判就够 */ }
    return false
  }
  
  function agentIdOf(agent) {
    try {
      const id = agent && typeof agent.id === 'string' ? agent.id : ''
      if (id) return id
      return String(agent?.session?.header?.id || agent?.session?.id || '')
    } catch {
      return ''
    }
  }
  
  /** 会话 id 有裸 uuid 和 session-<uuid> 两种写法，两种都试一遍。 */
  function lookupAgent(agents, id) {
    if (!agents || typeof agents.get !== 'function') return null
    const key = String(id || '').trim()
    if (!key) return null
    const bare = key.startsWith('session-') ? key.slice('session-'.length) : key
    const keys = key.startsWith('session-') ? [key, bare] : [key, `session-${key}`]
    for (const k of keys) {
      if (!k) continue
      try {
        const agent = agents.get(k)
        if (agent) return agent
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-agent.mjs", e) }
    }
    return null
  }
  
  /** 活着的、不是子代理的会话列表（按 id 去重）。 */
  function liveAgents(agents) {
    try {
      const list = typeof agents?.list === 'function' ? agents.list() : []
      if (!Array.isArray(list)) return []
      const out = []
      const seen = new Set()
      for (const agent of list) {
        if (!agent || agentIsSubagent(agent)) continue
        const id = agentIdOf(agent)
        if (!id || seen.has(id)) continue
        seen.add(id)
        out.push(agent)
      }
      return out
    } catch {
      return []
    }
  }
  
  /** 活着的子代理（2026-12-03：打工类通知要能一并推给它们）。 */
  function subagentsOf(agents) {
    try {
      const list = typeof agents?.list === 'function' ? agents.list() : []
      if (!Array.isArray(list)) return []
      return list.filter((a) => a && agentIsSubagent(a))
    } catch {
      return []
    }
  }
  
  function touchRecentAgents(wake, id, now) {
    if (!id) return false
    const before = JSON.stringify(wake.recentAgents || {})
    wake.recentAgents = pruneRecentAgents({ ...(wake.recentAgents || {}), [id]: now }, now)
    return JSON.stringify(wake.recentAgents) !== before
  }
  
  /**
   * 记住唤醒对象：落盘到 wake.json，重启后先读回来。
   * 子代理会话不记（记了就是让子代理被叫醒）。
   */
  function noteWakeTarget(agent) {
    try {
      if (!agent || agentIsSubagent(agent)) return
      const id = agentIdOf(agent)
      if (!id) return
      const now = Date.now()
      if (id === learnedState.id && now - learnedState.at < WAKE_TARGET_WRITE_MS) return
      const wake = readWake()
      wake.learnedAgentId = id
      wake.learnedAt = now
      touchRecentAgents(wake, id, now)
      saveWake(wake)
      learnedState.id = id
      learnedState.at = now
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-agent.mjs", e) }
  }
  
  /**
   * 2026-12-10 加（自进化 P1：owner-offline 8 次，消息只能攒着）：
   * owner 会话不在了时，回落到「最近活跃的普通会话」叫一次——只回落唤醒目标，不改操作锁。
   * 优先 learned，其次 recent 里最新的；子代理一律跳过；都没有返回 null。
   */
  function pickActiveFallback(agents, wake, now = Date.now()) {
    try {
      const learnedId = String(wake?.learnedAgentId || '').trim()
      if (learnedId) {
        const a = lookupAgent(agents, learnedId)
        if (a && !agentIsSubagent(a)) return a
      }
      const recent = pruneRecentAgents(wake?.recentAgents, now)
      // 2026-12-17 修：以前只取 recent 里最新的那个 id，它要是不在了就直接 null（owner 空转）。
      // 现在按时间从新到旧逐个试，找到第一个还活着的普通会话为止。
      const ordered = Object.entries(recent || {})
        .map(([id, at]) => ({ id, ts: Number(at) }))
        .filter((x) => Number.isFinite(x.ts) && now - x.ts <= WAKE_TARGET_TTL_MS)
        .sort((a, b) => b.ts - a.ts)
      for (const { id } of ordered) {
        const a = lookupAgent(agents, id)
        if (a && !agentIsSubagent(a)) return a
      }
    } catch { /* 挑不出来就不叫 */ }
    return null
  }

  /**
   * 挑唤醒对象，返回 { agent, source, reason }：
   *   1. 配置里的 target（显式子代理也不认）
   *   2. wake.json 里记住的对象，12 小时内还活着就用它
   *   3. 都没有就按最近活跃挑（同一份 12 小时时效，子代理一律跳过）
   *   4. 只剩一个活着的普通会话时才直接用它
   * 挑不出来返回 agent=null（宁可不叫，也不乱叫）。
   */
  function pickWakeTarget(agents, wake, now = Date.now()) {
    if (!agents) return { agent: null, source: '', reason: 'no-agents' }

    // 2026-12-06 master 定（强绑定接管会话）：有操作锁就只认 owner——唤醒只投它，
    // 别的会话一律不接收；owner 不在了也不换人叫（宁可这轮不叫）。
    try {
      const owner = readOwner()
      if (owner && owner.sessionId) {
        const agent = lookupAgent(agents, owner.sessionId)
        if (agent && !agentIsSubagent(agent)) return { agent, source: 'owner', reason: '' }
        // 2026-12-20 master 定（治 owner-offline 消息只能攒着）：owner 会话不在了就回落到最近活跃的普通会话
        // 叫一次，只回落唤醒目标、不改 owner.json（锁还在原来的会话上）。
        const fb = pickActiveFallback(agents, wake, now)
        if (fb) return { agent: fb, source: 'owner-fallback', reason: 'owner-offline' }
        return { agent: null, source: '', reason: 'owner-offline' }
      }
    } catch { /* 锁文件坏了就按下面老逻辑 */ }

    const cfgTarget = String(wake?.config?.target || '').trim()
  
    if (cfgTarget) {
      const agent = lookupAgent(agents, cfgTarget)
      if (agent && !agentIsSubagent(agent)) return { agent, source: 'target', reason: '' }
    }

    // 2026-12-06 master 定（单线程）：只叫当前操作者（owner.json 里那个会话），别同时叫别的会话
    try {
      const owner = readOwner()
      if (owner && owner.sessionId) {
        const agent = lookupAgent(agents, owner.sessionId)
        if (agent && !agentIsSubagent(agent)) return { agent, source: 'owner', reason: '' }
      }
    } catch { /* 锁文件坏了就按老逻辑挑 */ }
  
    const learnedId = String(wake?.learnedAgentId || '').trim()
    const learnedAt = Number(wake?.learnedAt) || 0
    if (learnedId && learnedAt && now >= learnedAt && now - learnedAt <= WAKE_TARGET_TTL_MS) {
      const agent = lookupAgent(agents, learnedId)
      if (agent && !agentIsSubagent(agent)) return { agent, source: 'learned', reason: '' }
    }
  
    const recent = pruneRecentAgents(wake?.recentAgents, now)
    let best = null
    for (const [id, at] of Object.entries(recent)) {
      const ts = Number(at)
      if (!Number.isFinite(ts) || now - ts > WAKE_TARGET_TTL_MS) continue
      const agent = lookupAgent(agents, id)
      if (!agent || agentIsSubagent(agent)) continue
      if (!best || ts > best.at) best = { agent, at: ts }
    }
    if (best) return { agent: best.agent, source: 'recent', reason: '' }
  
    const list = liveAgents(agents)
    if (list.length === 1) return { agent: list[0], source: 'single', reason: '' }
    return { agent: null, source: '', reason: list.length ? 'ambiguous' : 'no-live' }
  }
  
  /** 兼容旧签名：resolveWakeAgent(agents, target) / (agents, target, wake)。 */
  function resolveWakeAgent(agents, target, wake = null) {
    if (wake && typeof wake === 'object') {
      const wanted = target == null || target === '' ? String(wake.config?.target || '') : String(target)
      return pickWakeTarget(agents, { ...wake, config: { ...(wake.config || {}), target: wanted } }).agent
    }
    return pickWakeTarget(agents, {
      config: { target: String(target || '') },
      learnedAgentId: '',
      learnedAt: 0,
      recentAgents: {},
    }).agent
  }
  
  /** 每次唤醒写一行日志：时间 / 为什么叫 / 内容。 */
  function appendWakeLog({ at, reason, count, text }) {
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true })
      const file = path.join(LOG_DIR, `${bjDateKey(at)}.md`)
      const said = truncate(String(text || '').replace(/^【鱼的世界】\s*/, ''), 120)
      fs.appendFileSync(file, `- ${bjStamp(at)} 自动唤醒：${reason}｜通知 ${count} 条｜${said}\n`, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-agent.mjs", e) }
  }
  
  /** 会话到点的错误等杂项写 .boot.log，别占唤醒日志。 */
  function bootLog(message) {
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true })
      const line = `- ${bjStamp(Date.now())} ${message}\n`
      fs.appendFileSync(path.join(LOG_DIR, '.boot.log'), line, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/wake-agent.mjs", e) }
  }

  return {
    agentIsSubagent,
    agentIdOf,
    lookupAgent,
    liveAgents,
    subagentsOf,
    pruneRecentAgents,
    touchRecentAgents,
    noteWakeTarget,
    pickWakeTarget,
    pickActiveFallback,
    resolveWakeAgent,
    appendWakeLog,
    bootLog,
    /** 唤醒成功后记一笔（替代原来直接改模块级变量） */
    noteLearnedNow: (id, now = Date.now()) => {
      learnedState.id = id
      learnedState.at = now
    },
    learnedState,
  }
}
