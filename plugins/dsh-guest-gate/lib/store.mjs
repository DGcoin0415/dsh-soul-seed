/**
 * dsh-guest-gate · 存储层
 *
 * 三样东西：
 *   ① 客人名单（guestsFile，格式 {"guests":["<账号id>", ...]}）
 *   ② 客人会话表（sessionsFile，内存 Map + 落盘，带时间戳，默认 24 小时过期）
 *   ③ 日志（logFile，纯追加，写不进去也不抛）
 *
 * 原则：全部 fail-open —— 文件不存在 / 解析失败 / 读不了，一律当「没有客人」，什么都不拦。
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
/** 名单文件缓存多久（毫秒）；改名单后最多这么久生效，不用重启 */
export const GUESTS_CACHE_MS = 5000

function errText(e) {
  if (!e) return 'unknown'
  if (e.code === 'ENOENT') return 'ENOENT（文件不存在）'
  return String(e.message || e)
}

export function createStore(opts = {}) {
  const guestsFile = String(opts.guestsFile || '')
  const sessionsFile = String(opts.sessionsFile || '')
  const logFile = String(opts.logFile || '')
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_TTL_MS
  const now = typeof opts.now === 'function' ? opts.now : Date.now

  /** @type {{at:number, ids:Set<string>, ok:boolean, reason:string}} */
  let guestsCache = { at: 0, ids: new Set(), ok: false, reason: '未读' }
  /** @type {Map<string, {accountId:string, markedAt:number}>} */
  const sessions = new Map()
  let sessionsLoaded = false
  /** 上次读会话文件时的签名（mtime:size / missing），变了就重新读，清掉文件里已删的会话 */
  let sessionsSig = null
  const stats = { marked: 0, denied: 0, logErrors: 0 }

  function log(msg) {
    if (!logFile) return
    try {
      mkdirSync(dirname(logFile), { recursive: true })
      appendFileSync(logFile, `${new Date(now()).toISOString()} ${msg}\n`, 'utf8')
    } catch {
      stats.logErrors += 1
    }
  }

  // ---------------------------------------------------------------- 客人名单
  function loadGuests(force = false) {
    const t = now()
    if (!force && guestsCache.at && t - guestsCache.at < GUESTS_CACHE_MS) return guestsCache
    let ids = new Set()
    let ok = false
    let reason = ''
    try {
      const raw = readFileSync(guestsFile, 'utf8').replace(/^\uFEFF/, '')
      const data = JSON.parse(raw)
      const arr = Array.isArray(data) ? data : data && Array.isArray(data.guests) ? data.guests : null
      if (arr) {
        ids = new Set(
          arr
            .map((x) => (x === null || x === undefined ? '' : String(x).trim()))
            .filter(Boolean),
        )
        ok = true
        reason = ids.size ? `名单 ${ids.size} 个` : '名单为空'
      } else {
        reason = '解析失败：没有 guests 数组'
      }
    } catch (e) {
      reason = `读名单失败：${errText(e)}`
    }
    guestsCache = { at: t, ids, ok, reason }
    return guestsCache
  }

  function guestsInfo() {
    const g = loadGuests()
    return { ok: g.ok, count: g.ids.size, reason: g.reason, ids: [...g.ids] }
  }

  function isGuest(accountId) {
    const id = accountId === null || accountId === undefined ? '' : String(accountId).trim()
    if (!id) return false
    try {
      return loadGuests().ids.has(id)
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- 客人会话
  function prune() {
    const t = now()
    for (const [sid, rec] of sessions) {
      if (!rec || !Number.isFinite(rec.markedAt) || t - rec.markedAt > ttlMs) sessions.delete(sid)
    }
  }

  function fileSig() {
    try {
      const st = statSync(sessionsFile)
      return `${Math.trunc(st.mtimeMs)}:${st.size}`
    } catch {
      return 'missing'
    }
  }

  function ensureLoaded() {
    const sig = fileSig()
    if (sessionsLoaded && sig === sessionsSig) return
    sessionsLoaded = true
    sessionsSig = sig
    // 每次重读都从文件重建，清掉文件里已不在的会话
    sessions.clear()
    if (sig === 'missing') return
    try {
      const raw = readFileSync(sessionsFile, 'utf8').replace(/^\uFEFF/, '')
      const data = JSON.parse(raw)
      const list = Array.isArray(data) ? data : data && Array.isArray(data.sessions) ? data.sessions : []
      for (const item of list) {
        if (!item) continue
        const sid = String(item.sessionId || item.id || '').trim()
        if (!sid) continue
        const markedAt = Date.parse(item.markedAt || '')
        sessions.set(sid, {
          accountId: String(item.accountId || ''),
          markedAt: Number.isFinite(markedAt) ? markedAt : 0,
        })
      }
      prune()
    } catch (e) {
      // 没有文件 / 坏了都当「没有客人会话」
      sessions.clear()
      if (!(e && e.code === 'ENOENT')) log(`读客人会话失败，按空处理：${errText(e)}`)
    }
  }

  function saveSessions() {
    if (!sessionsFile) return false
    try {
      mkdirSync(dirname(sessionsFile), { recursive: true })
      const body = {
        version: 1,
        updatedAt: new Date(now()).toISOString(),
        ttlHours: Math.round(ttlMs / 3600000),
        sessions: [...sessions].map(([sid, rec]) => ({
          sessionId: sid,
          accountId: rec.accountId,
          markedAt: new Date(rec.markedAt).toISOString(),
        })),
      }
      const tmp = `${sessionsFile}.tmp`
      writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
      renameSync(tmp, sessionsFile)
      sessionsSig = fileSig()
      return true
    } catch (e) {
      log(`写客人会话失败：${errText(e)}`)
      return false
    }
  }

  /** 把若干 sessionId 记成客人会话，返回真正写进去的（去重后的）sessionId */
  function markSessions(sessionIds, accountId) {
    ensureLoaded()
    const t = now()
    const marked = []
    for (const raw of Array.isArray(sessionIds) ? sessionIds : [sessionIds]) {
      const sid = raw === null || raw === undefined ? '' : String(raw).trim()
      if (!sid) continue
      sessions.set(sid, { accountId: String(accountId || ''), markedAt: t })
      marked.push(sid)
    }
    if (!marked.length) return marked
    stats.marked += marked.length
    saveSessions()
    return marked
  }

  function isGuestSession(sessionId) {
    const sid = sessionId === null || sessionId === undefined ? '' : String(sessionId).trim()
    if (!sid) return false
    try {
      ensureLoaded()
      prune()
      return sessions.has(sid)
    } catch {
      return false
    }
  }

  function sessionInfo(sessionId) {
    ensureLoaded()
    prune()
    return sessions.get(String(sessionId || '')) || null
  }

  function sessionsSnapshot() {
    ensureLoaded()
    prune()
    return [...sessions].map(([sid, rec]) => ({
      sessionId: sid,
      accountId: rec.accountId,
      markedAt: new Date(rec.markedAt).toISOString(),
    }))
  }

  function resetSessions() {
    sessions.clear()
    sessionsLoaded = true
    sessionsSig = fileSig()
  }

  return {
    guestsFile,
    sessionsFile,
    logFile,
    ttlMs,
    stats,
    log,
    isGuest,
    guestsInfo,
    markSessions,
    isGuestSession,
    sessionInfo,
    sessionsSnapshot,
    saveSessions,
    resetSessions,
  }
}
