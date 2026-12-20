/**
 * 鱼世界 · 最小一版自愈白名单（2026-12-16 master 定）
 *
 * 纯决策函数 + 注入 IO：只做白名单四件事，白名单外只写诊断、不自动动手。
 *  1) 补叫醒：睡觉状态且过了起床例行 ≤2 小时、当天还没补过 → world_do wake 一次
 *  2) 清过期重试：wake.manualTasks 里 retry=true 且超过 30 分钟没成的，标 expired
 *  3) 鉴权/搬家错：最近一次世界命令报错命中 → 记一条诊断 + 调 readKey 重读 fw.env
 *  4) owner 掉线：有可靠存活判据才回落最近活跃会话并记日志；判不了只诊断、不认领
 *  5) 硬拦循环/失败重复：dsh-claim-check 已有 I1/I2，这里不碰
 */
import { bjDateKey, parseAt, atSlot } from './time.mjs'

export const SELF_HEAL_WAKE_AT_DEFAULT = '07:30'
export const SELF_HEAL_WAKE_WINDOW_MS = 2 * 3600_000
export const RETRY_TTL_MS = 30 * 60_000
export const OWNER_FALLBACK_TTL_MS = 12 * 3600_000
export const SLEEPING_RE = /在做：睡觉/

/** 从 schedule.json 取起床例行的 at，缺省 07:30。 */
export function wakeUpAtFromSchedule(schedule) {
  try {
    const routines = Array.isArray(schedule?.routines) ? schedule.routines : []
    const r = routines.find((x) => x && String(x.id || '') === 'wake-up')
    if (r && parseAt(r.at)) return String(r.at).trim()
  } catch {}
  return SELF_HEAL_WAKE_AT_DEFAULT
}

/**
 * 白名单 1：该不该补叫醒。
 * @returns {{action:'wake'|'none', reason?:string, at?:string, dayKey?:string, slot?:number}}
 */
export function decideWakePatch({ nowText = '', schedule = null, wake = {}, now = Date.now() } = {}) {
  if (!SLEEPING_RE.test(String(nowText || ''))) return { action: 'none', reason: 'not-sleeping' }
  const at = wakeUpAtFromSchedule(schedule)
  const slot = atSlot(now, at)
  if (slot == null) return { action: 'none', reason: 'bad-wake-at', at }
  const diff = now - slot
  if (diff < 0) return { action: 'none', reason: 'before-wake-up', at }
  if (diff > SELF_HEAL_WAKE_WINDOW_MS) return { action: 'none', reason: 'outside-window', at }
  const dayKey = bjDateKey(now)
  if (wake?.selfHeal?.wakePatchDay === dayKey) return { action: 'none', reason: 'already-patched', at, dayKey }
  return { action: 'wake', dayKey, at, slot }
}

/** 白名单 2：找出超过 30 分钟的过期重试项（跟 world-queue 原口径一致：retry=true / !done / createdAt 超时）。 */
export function findStaleRetries(wake, now = Date.now()) {
  const list = Array.isArray(wake?.manualTasks) ? wake.manualTasks : []
  return list.filter((t) => t && !t.done && t.retry === true && Number(t.createdAt || 0) > 0 && now - Number(t.createdAt) > RETRY_TTL_MS)
}

/** 标记过期重试项（返回清掉几条）。不改非 retry 待办的 60 分钟 TTL。 */
export function expireStaleRetries(wake, now = Date.now()) {
  const stale = findStaleRetries(wake, now)
  for (const t of stale) {
    t.done = true
    t.stage = 'expired'
  }
  return stale.length
}

/** 白名单 3：这条错误是不是鉴权/搬家类。 */
export function classifyAuthError(text) {
  const s = String(text || '')
  if (!s) return ''
  if (/E_MOVED|搬家|搬到了/i.test(s)) return 'moved'
  if (/\b40[13]\b/.test(s) || /Unauthorized|Forbidden|鉴权/i.test(s) || /密钥/.test(s)) return 'auth'
  return ''
}

/** 同一条 lastFail 只诊断一次（按 at+kind 去重）。 */
export function decideAuthDiag({ lastFail = null, selfHeal = null } = {}) {
  const err = String((lastFail && lastFail.err) || '')
  const kind = classifyAuthError(err)
  if (!kind) return null
  const sig = `${Number(lastFail.at || 0)}|${kind}`
  if (selfHeal && selfHeal.authDiagKey === sig) return null
  return { kind, sig, err: err.slice(0, 160) }
}

/** 白名单 4：按最近活跃（learned 优先，其次 recentAgents 时间倒序）列回落候选。 */
export function pickOwnerFallbackCandidates({ wake = {}, ownerId = '', now = Date.now(), ttlMs = OWNER_FALLBACK_TTL_MS } = {}) {
  const out = []
  const push = (id) => {
    const s = String(id || '').trim()
    if (s && s !== ownerId && !out.includes(s)) out.push(s)
  }
  const learnedId = String(wake?.learnedAgentId || '').trim()
  const learnedAt = Number(wake?.learnedAt || 0)
  if (learnedId && learnedAt && now >= learnedAt && now - learnedAt <= ttlMs) push(learnedId)
  const recent = wake?.recentAgents && typeof wake.recentAgents === 'object' ? wake.recentAgents : {}
  const rows = Object.entries(recent)
    .map(([id, at]) => [String(id || '').trim(), Number(at)])
    .filter(([id, at]) => id && Number.isFinite(at) && now >= at && now - at <= ttlMs)
    .sort((a, b) => b[1] - a[1])
  for (const [id] of rows) push(id)
  return out
}

/**
 * 白名单 4 的纯决策：ownerAlive 只能是 true/false；null/undefined = 没有可靠判据。
 * 只有明确 false 才允许回落候选；否则只诊断。
 */
export function decideOwnerFallback({ owner = null, ownerAlive = null, wake = {}, now = Date.now(), ttlMs = OWNER_FALLBACK_TTL_MS } = {}) {
  if (!owner || !owner.sessionId) return { action: 'none', reason: 'no-owner' }
  if (ownerAlive === true) return { action: 'none', reason: 'owner-alive' }
  if (ownerAlive !== false) return { action: 'diagnose', reason: 'liveness-unknown' }
  const candidates = pickOwnerFallbackCandidates({ wake, ownerId: owner.sessionId, now, ttlMs })
  if (!candidates.length) return { action: 'diagnose', reason: 'no-active-candidate' }
  return { action: 'fallback', candidateId: candidates[0], candidates }
}

/**
 * 每拍自愈入口：所有 IO 由调用方注入。
 * appendLog 收到的每行：{ at, type, action, result, detail }
 */
export async function runSelfHeal(io = {}) {
  const {
    wake = null,
    now = () => Date.now(),
    nowText = '',
    schedule = null,
    callMcpTool = null,
    saveWake = null,
    readWake = null,
    appendLog = null,
    reloadKey = null,
    owner = null,
    probeAgent = null,
    log = () => {},
  } = io || {}
  const out = { wakePatch: null, staleRetry: 0, auth: null, owner: null }
  if (!wake || typeof wake !== 'object') return out
  const t = Number(typeof now === 'function' ? now() : now)
  if (!wake.selfHeal || typeof wake.selfHeal !== 'object') wake.selfHeal = {}
  const emit = (entry) => {
    try {
      if (typeof appendLog === 'function') appendLog({ at: new Date(t).toISOString(), ...entry })
    } catch {}
  }
  const safeLog = (msg) => { try { log(msg) } catch {} }
  let dirty = false
  // 1-8（12-16 改动单）：记一份「进来自愈时的快照」，结尾只把本次真动过的字段补回去，
  // 不再整份回写——否则这一拍新写的 lastActAt / news 会被旧快照盖掉。
  const _before = wake && typeof wake === 'object' ? { ...wake } : null

  // 1) 补叫醒：一天一次
  try {
    const dec = decideWakePatch({ nowText, schedule, wake, now: t })
    if (dec.action === 'wake') {
      wake.selfHeal.wakePatchDay = dec.dayKey
      dirty = true
      let result = 'sent'
      let detail = `起床例行 ${dec.at}，world_now 仍是睡觉，距到点 ${Math.max(0, Math.round((t - dec.slot) / 60_000))} 分钟`
      if (typeof callMcpTool !== 'function') {
        result = 'skipped-no-caller'
      } else {
        try {
          const receipt = String((await callMcpTool('world_do', { id: 'wake' })) || '')
          if (/失败|E_RULE|E_UNKNOWN|被拒/.test(receipt)) {
            result = 'failed'
            detail += `｜回执：${receipt.replace(/\s+/g, ' ').slice(0, 80)}`
          }
        } catch (e) {
          result = 'error'
          detail += `｜${String(e?.message || e).slice(0, 100)}`
        }
      }
      out.wakePatch = { action: 'world_do wake', result, dayKey: dec.dayKey }
      emit({ type: 'wake-patch', action: 'world_do wake', result, detail })
      safeLog(`自愈补叫醒：${result}（${dec.dayKey}）`)
    }
  } catch (e) { safeLog(`自愈补叫醒出错：${e?.message || e}`) }

  // 2) 清过期重试：复用 30 分钟口径
  try {
    const n = expireStaleRetries(wake, t)
    if (n > 0) {
      dirty = true
      out.staleRetry = n
      emit({ type: 'stale-retry', action: 'expire-retry', result: 'ok', detail: `清掉 ${n} 条超过 30 分钟没成的 retry，不再占队头` })
      safeLog(`自愈清过期重试：${n} 条`)
    }
  } catch (e) { safeLog(`自愈清过期重试出错：${e?.message || e}`) }

  // 3) 鉴权/搬家错：只诊断 + 触发 readKey 重读 fw.env，不改规则不改 URL
  try {
    const dec = decideAuthDiag({ lastFail: wake.lastFail, selfHeal: wake.selfHeal })
    if (dec) {
      wake.selfHeal.authDiagKey = dec.sig
      dirty = true
      let result = 'diagnose-only'
      if (typeof reloadKey === 'function') {
        try {
          const v = await reloadKey()
          result = String(v || '').trim() ? 'reloaded-key-present' : 'reloaded-key-missing'
        } catch {
          result = 'reload-error'
        }
      }
      out.auth = { kind: dec.kind, result }
      emit({
        type: 'auth-diagnose',
        action: typeof reloadKey === 'function' ? 'reload-fw.env' : 'diagnose',
        result,
        detail: `${dec.kind}: ${dec.err}`,
      })
      safeLog(`自愈鉴权诊断：${dec.kind}，结果 ${result}`)
    }
  } catch (e) { safeLog(`自愈鉴权诊断出错：${e?.message || e}`) }

  // 4) owner 掉线：有可靠存活判据才回落（只记修复日志，不改 owner.json 操作锁）；判不了只诊断
  try {
    const ownerId = String(owner?.sessionId || '')
    if (ownerId) {
      let ownerAlive = null
      if (typeof probeAgent === 'function') {
        try {
          const p = probeAgent(ownerId)
          ownerAlive = p === true ? true : p === false ? false : null
        } catch { ownerAlive = null }
      }
      const dayKey = bjDateKey(t)
      const ownerKey = `${ownerId}|${dayKey}`
      if (wake.selfHeal.ownerDiagKey !== ownerKey) {
        const dec = decideOwnerFallback({ owner, ownerAlive, wake, now: t })
        if (dec.action === 'fallback') {
          let picked = ''
          for (const cid of dec.candidates) {
            let alive = null
            try { alive = typeof probeAgent === 'function' ? probeAgent(cid) : null } catch { alive = null }
            if (alive === true) { picked = cid; break }
          }
          wake.selfHeal.ownerDiagKey = ownerKey
          dirty = true
          if (picked) {
            out.owner = { action: 'fallback', candidateId: picked }
            emit({
              type: 'owner-offline',
              action: 'fallback-to-recent',
              result: 'ok',
              detail: 'owner 会话不在，已回落最近活跃会话（只影响唤醒目标，不改 owner.json 操作锁）',
            })
            safeLog('自愈 owner 掉线：已回落最近活跃会话（不改操作锁）')
          } else {
            out.owner = { action: 'diagnose', reason: 'candidate-not-alive' }
            emit({
              type: 'owner-offline',
              action: 'diagnose',
              result: 'no-live-candidate',
              detail: 'owner 会话不在，最近活跃候选也判不出活着，不自动认领',
            })
            safeLog('自愈 owner 掉线：候选判不出活着，只诊断')
          }
        } else if (dec.action === 'diagnose') {
          wake.selfHeal.ownerDiagKey = ownerKey
          dirty = true
          out.owner = dec
          emit({
            type: 'owner-offline',
            action: 'diagnose',
            result: dec.reason,
            detail: '没有可靠的会话存活判据，不自动回落、不自动认领',
          })
          safeLog(`自愈 owner 掉线：只诊断（${dec.reason}）`)
        }
      }
    }
  } catch (e) { safeLog(`自愈 owner 诊断出错：${e?.message || e}`) }

  if (dirty && typeof saveWake === 'function') {
    try {
      // 1-8：有 readWake 就「重读 → 只补本次动过的字段 → 保存」；没有就按快照差分，至少不整份盖回去。
      const base = (typeof readWake === 'function' && readWake()) || wake
      if (_before && base && typeof base === 'object') {
        for (const k of Object.keys(wake)) {
          try {
            if (JSON.stringify(_before[k]) !== JSON.stringify(wake[k])) base[k] = wake[k]
          } catch { base[k] = wake[k] }
        }
        saveWake(base)
      } else {
        saveWake(wake)
      }
    } catch {}
  }
  return out
}
