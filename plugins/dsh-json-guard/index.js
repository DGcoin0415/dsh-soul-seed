/**
 * dsh-json-guard — 会话事件写入的兜底。
 *
 * 现象（2026-12-12）：每轮都报
 *   session event "system/message" carries non-JSON-serializable data
 *   → 本轮运行失败 / 处理失败
 * 原因：DSH 3.x 在 session.append 写入前会用 snapshotJsonValue 做「无损 JSON」校验，
 *   只要 payload 里混进 undefined / 函数 / Symbol / NaN / Infinity / -0 / Date /
 *   Map / Set / 类实例 / 环引用 / 不可枚举自有键，就 throw，整轮直接失败。
 *   抛出点在核心（session.append），不在插件里——插件侧的 append 都有 try/catch。
 *
 * 做法：把 Session 的 append 包一层。只在出现该错误时介入：
 *   1) 先把 payload 归一化成无损 JSON（规则与 snapshotJsonValue 对齐）；
 *   2) 记录被改了哪些路径（state/json-guard.log），保留证据好继续查上游；
 *   3) 用归一化后的 payload 重写一次，整轮不再失败。
 * 单条追加（append(type,data,opts)）和批量追加（append([[type,data,opts],...])）都兜。
 * 不是这个错误照旧抛出，不改别的行为；归一化后再失败就把原错误抛出，不吞异常。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-json-guard'

const LOG_DIR = path.join(os.homedir(), '.dsh', 'im', 'state')
const LOG_FILE = process.env.DSH_JSON_GUARD_LOG || path.join(LOG_DIR, 'json-guard.log')
const LOG_MAX_BYTES = 512 * 1024
const PREVIEW_MAX = 240

const patchedProtos = new WeakSet()
const patchedOwn = new WeakSet()
export const stats = { installs: 0, healed: 0, retryFailed: 0, failed: 0, fixedPaths: 0 }

// 日志里的 payload 预览只留前几条，避免把整段系统提示反复抄进日志
let previewsLeft = 5
let warnsLeft = 3

function rotate() {
  try {
    const info = fs.statSync(LOG_FILE)
    if (info.size > LOG_MAX_BYTES) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`)
  } catch { /* 文件还不存在或改不动，都不用管 */ }
}

function log(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    rotate()
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch { /* 日志写不进去不影响主流程 */ }
}

function preview(value) {
  if (previewsLeft <= 0) return '(省略)'
  previewsLeft -= 1
  try {
    const text = JSON.stringify(value)
    if (text === undefined) return 'undefined'
    return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…` : text
  } catch {
    return '[unserializable]'
  }
}

/**
 * 归一化成无损 JSON，并记下被改动的路径。
 * undefined / 函数 / symbol → 对象里删键、数组里补 null；
 * NaN / Infinity → null；-0 → 0；Date → ISO 串；
 * Map → 普通对象；Set → 数组；类实例按自有可枚举字段摊平；环引用 → null。
 * @param {unknown} root - 待归一化的值（一般是 session.append 的 data）。
 * @returns {{ value: unknown, notes: string[] }} 归一化结果与改动路径清单。
 */
export function jsonSafe(root) {
  const notes = []
  const stack = new Set()

  const walk = (value, at) => {
    const type = typeof value
    if (value === null) return null
    if (type === 'string' || type === 'boolean') return value
    if (type === 'number') {
      if (!Number.isFinite(value)) { notes.push(`${at}:${String(value)}`); return null }
      if (Object.is(value, -0)) { notes.push(`${at}:-0`); return 0 }
      return value
    }
    if (type === 'bigint') { notes.push(`${at}:bigint`); return String(value) }
    if (type === 'undefined' || type === 'function' || type === 'symbol') {
      notes.push(`${at}:${type}`)
      return undefined
    }
    if (stack.has(value)) { notes.push(`${at}:circular`); return null }
    if (value instanceof Date) {
      notes.push(`${at}:date`)
      return Number.isNaN(value.getTime()) ? null : value.toISOString()
    }
    stack.add(value)
    try {
      if (Array.isArray(value)) {
        const out = []
        for (let index = 0; index < value.length; index += 1) {
          let item
          try { item = walk(value[index], `${at}[${index}]`) } catch { item = undefined }
          out.push(item === undefined ? null : item)
        }
        return out
      }
      if (value instanceof Map) {
        const out = {}
        let count = 0
        for (const [key, item] of value) {
          let next
          try { next = walk(item, `${at}.{${String(key)}}`) } catch { next = undefined }
          if (next !== undefined) out[String(key)] = next
          count += 1
        }
        if (count === 0) notes.push(`${at}:map`)
        return out
      }
      if (value instanceof Set) {
        const out = []
        let index = 0
        for (const item of value) {
          let next
          try { next = walk(item, `${at}[${index}]`) } catch { next = undefined }
          out.push(next === undefined ? null : next)
          index += 1
        }
        notes.push(`${at}:set`)
        return out
      }
      if (typeof value.toJSON === 'function') {
        let json
        try { json = value.toJSON() } catch { notes.push(`${at}:toJSON-failed`); return null }
        return walk(json, `${at}.toJSON()`)
      }
      const proto = Object.getPrototypeOf(value)
      if (proto !== null && proto !== Object.prototype) {
        const ctor = value.constructor && value.constructor.name
        notes.push(`${at}:${ctor || 'class'}`)
      }
      const out = {}
      for (const key of Object.keys(value)) {
        let item
        try { item = walk(value[key], at ? `${at}.${key}` : key) } catch { notes.push(`${at}.${key}:read-failed`); continue }
        if (item === undefined) continue
        out[key] = item
      }
      return out
    } finally {
      stack.delete(value)
    }
  }

  const value = walk(root, 'data')
  return { value, notes }
}

/** 只拦「非无损 JSON」这一类错误，别的照旧抛。 */
export const NON_JSON = /carries non-JSON-serializable/

/**
 * 把一次 append 的入参归一化。单条追加与批量追加（数组形式）都覆盖。
 * @returns {{ args: unknown[], notes: string[] } | undefined} 重写用的入参；认不出的形态返回 undefined。
 */
function sanitizeAppendArgs(type, data, opts) {
  if (typeof type === 'string') {
    const safe = jsonSafe(data)
    return { args: [type, safe.value, opts], notes: safe.notes }
  }
  if (Array.isArray(type)) {
    const notes = []
    const inputs = type.map((input) => {
      if (!Array.isArray(input) || input.length === 0) return input
      const [memberType, memberData, memberOpts] = input
      const safe = jsonSafe(memberData)
      for (const note of safe.notes) notes.push(`${String(memberType)}:${note}`)
      return [memberType, safe.value, memberOpts]
    })
    return { args: [inputs], notes }
  }
  return undefined
}

function wrapAppend(original) {
  return function guardedAppend(type, data, opts) {
    try {
      return original.call(this, type, data, opts)
    } catch (error) {
      const message = String((error && error.message) || error)
      if (!NON_JSON.test(message)) throw error
      stats.failed += 1

      let plan
      try {
        plan = sanitizeAppendArgs(type, data, opts)
      } catch (inner) {
        log(`归一化自身出错，按原错误抛出：${(inner && inner.message) || inner}`)
        throw error
      }
      if (plan === undefined) {
        log(`入参形态认不出，按原错误抛出：${message}`)
        throw error
      }

      stats.fixedPaths += plan.notes.length
      const subject = typeof type === 'string' ? type : `batch(${type.length})`
      log(`兜底重写 type=${subject} 原因="${message}" 修正路径=${plan.notes.slice(0, 20).join(' | ') || '(无)'} 预览=${preview(plan.args[1] ?? plan.args[0])}`)
      if (warnsLeft > 0) {
        warnsLeft -= 1
        try { globalThis.console?.warn?.(`[dsh-json-guard] 已兜底重写 ${subject}：${plan.notes.slice(0, 6).join(' | ') || 'payload 已归一化'}`) } catch { /* 控制台也写不了就算了 */ }
      }

      try {
        const event = original.call(this, ...plan.args)
        stats.healed += 1
        return event
      } catch (retryError) {
        stats.retryFailed += 1
        log(`兜底重写仍失败（按原错误抛出）：${(retryError && retryError.message) || retryError}`)
        throw error
      }
    }
  }
}

/**
 * 给一个 Session 的 append 挂兜底。优先改原型（一次覆盖所有会话），
 * 实例上自己带 append 时改实例。挂不上就安静返回 false。
 * @param {object} session - 任意 DSH Session 实例。
 * @returns {boolean} 是否已挂上（含先前挂过）。
 */
export function patchSession(session) {
  if (!session || typeof session !== 'object') return false

  if (Object.prototype.hasOwnProperty.call(session, 'append')) {
    if (patchedOwn.has(session)) return true
    if (typeof session.append !== 'function') return false
    try {
      session.append = wrapAppend(session.append)
      patchedOwn.add(session)
      stats.installs += 1
      return true
    } catch (error) {
      log(`实例自己的 append 改不了：${(error && error.message) || error}`)
      return false
    }
  }

  let proto
  try { proto = Object.getPrototypeOf(session) } catch { return false }
  let hops = 0
  while (proto && proto !== Object.prototype && hops < 8) {
    if (patchedProtos.has(proto)) return true
    const desc = Object.getOwnPropertyDescriptor(proto, 'append')
    if (desc && typeof desc.value === 'function') {
      try {
        const next = { ...desc, value: wrapAppend(desc.value) }
        if (!('value' in next)) throw new Error('append 是访问器，不改')
        Object.defineProperty(proto, 'append', next)
        patchedProtos.add(proto)
        stats.installs += 1
        const ctor = proto.constructor && proto.constructor.name
        log(`挂上 session.append 兜底（原型 ${ctor || 'Session'}）`)
        return true
      } catch (error) {
        log(`append 不可改：${(error && error.message) || error}`)
        return false
      }
    }
    proto = Object.getPrototypeOf(proto)
    hops += 1
  }
  return false
}

/** 每次挂的钩子都只做一件事：拿到 session 就挂兜底，失败不挡路。 */
function tryOn(ctx, event, handler) {
  try {
    ctx.on(event, handler)
    return true
  } catch (error) {
    log(`挂 ${event} 失败：${(error && error.message) || error}`)
    return false
  }
}

export function apply(ctx) {
  log('dsh-json-guard 0.1.1 装载')
  const hooks = []

  // 越早挂上越好：会话/代理一出生就挂，别等第一轮
  if (tryOn(ctx, 'session/created', (session) => {
    try { patchSession(session) } catch { /* 兜底不挡路 */ }
  })) hooks.push('session/created')

  if (tryOn(ctx, 'agent/created', (payload) => {
    try { patchSession(payload && payload.agent && payload.agent.session) } catch { /* 兜底不挡路 */ }
  })) hooks.push('agent/created')

  if (tryOn(ctx, 'agent/pre-step', async (payload, next) => {
    try { patchSession(payload && payload.agent && payload.agent.session) } catch { /* 兜底不挡路 */ }
    return typeof next === 'function' ? next() : undefined
  })) hooks.push('agent/pre-step')

  if (tryOn(ctx, 'session/event', (session) => {
    try { patchSession(session) } catch { /* 兜底不挡路 */ }
  })) hooks.push('session/event')

  log(`钩子已挂：${hooks.join(', ') || '(无)'}`)
  return { stats }
}

export const __test = { jsonSafe, patchSession, wrapAppend, sanitizeAppendArgs, stats, NON_JSON }
export default apply