// attention.mjs — 通用注意力/插队闸（2026-12-17 master 定：通用，不只鱼世界）
// 解决的问题：提醒/事件一来就把当前目标拉走（注意力涣散），但又不能锁死目标。
// 不维护"目标"，只维护两样：①当前这一步（step: label + startedAt + stepMaxMs）②本轮已经插了几次（interruptsThisRound）。
// 规则（纯函数，任何调用方都能用）：
//   - 急件才准插队：fromMaster || irreversible || missIfWait || priority>=3（再带 10 分钟新鲜度衰减：age>10min 降一级）
//   - 非急件：当前小步没超时 → 进池等这一步完；小步超时（elapsed>=stepMaxMs，默认 5 分钟）→ 不算插队，直接排
//   - 每轮最多插 2 次；第 3 次只进池（master 说的 / 不可逆的除外）
//   - 同类提醒 10 分钟内合并，只留最新一条；超过 60 分钟自动过期丢弃（防"攒下一条永远不清"）
//   - 插队时把被打断的当前步压栈 resume，办完自动回来
// 与鱼世界现有 execute-chain（快完的等、刚开始可打断、超时作废）的关系：由调用方把它的结论喂进 current（canBreak/stepMaxMs），本模块不重复判。
export function ageDecay(priority, ageMs) {
  let p = Number(priority) || 0
  if (ageMs > 10 * 60_000) p = Math.max(0, p - 1)
  return p
}

export function isEligibleToInterrupt(item = {}, now = Date.now()) {
  const age = now - Number(item.at || now)
  const p = ageDecay(item.priority, age)
  if (item.fromMaster || item.irreversible || item.missIfWait) return true
  return p >= 3
}

// 2026-12-17 池子上限（第 10 条）：默认最多 20 条。超限时先丢过期、再丢最低优先级/最旧的，
// 急件（isEligibleToInterrupt：master/不可逆/错过就没/priority>=3）优先保留。第四参可改上限。
export function dedupePool(pool = [], now = Date.now(), ttlMs = 60 * 60_000, maxSize = 20) {
  const cap = Number(maxSize) > 0 ? Math.floor(Number(maxSize)) : 20
  const map = new Map()
  for (const it of pool) {
    if (!it) continue
    const at = Number(it.at || now)
    if (now - at > ttlMs) continue
    if (!isValidAt(it, { now })) continue // 已过期 / 还没生效的提醒不进池
    const k = String(it.key || it.id || it.title || JSON.stringify(it))
    const prev = map.get(k)
    if (!prev || at >= Number(prev.at || 0)) map.set(k, it)
  }
  const kept = [...map.values()]
    .sort((a, b) => {
      const ua = isEligibleToInterrupt(a, now) ? 1 : 0
      const ub = isEligibleToInterrupt(b, now) ? 1 : 0
      if (ua !== ub) return ub - ua
      const p = (Number(b.priority) || 0) - (Number(a.priority) || 0)
      if (p) return p
      return Number(b.at || 0) - Number(a.at || 0)
    })
    .slice(0, cap)
  return kept.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || Number(a.at || 0) - Number(b.at || 0))
}

export function decide({ item, current, state = {}, now = Date.now() } = {}) {
  const interrupts = Number(state.interruptsThisRound || 0)
  const pool = Array.isArray(state.pool) ? state.pool.slice() : []
  const poolMax = Number(state.poolMax) > 0 ? Number(state.poolMax) : 20
  const dedup = (p) => dedupePool(p, now, undefined, poolMax)
  const elapsed = current ? now - Number(current.startedAt || now) : Infinity
  const stepMaxMs = Number(current && current.stepMaxMs) || 300_000
  const stepStale = !current || elapsed >= stepMaxMs
  const urgent = isEligibleToInterrupt(item, now)
  const capOk = interrupts < 2 || item.fromMaster || item.irreversible
  // 非急件：进池（同类合并去重）
  const queueIt = (why) => {
    pool.push(item)
    return { action: 'queue', why, pool: dedup(pool), interruptsThisRound: interrupts }
  }
  if (!item) return { action: 'ignore', why: 'no item', pool: dedup(pool), interruptsThisRound: interrupts }
  if (urgent && capOk) {
    // 插队：当前步没超时、且正在做，压栈等回来
    const resume = current && !stepStale ? [...(state.resume || []), current] : (state.resume || [])
    return { action: 'interrupt', why: item.fromMaster ? 'master 发话' : item.irreversible ? '不可逆' : item.missIfWait ? '错过就没了' : '急件', resume, pool: dedup(pool), interruptsThisRound: interrupts + 1 }
  }
  if (!urgent && !stepStale) return queueIt('当前小步还没做完，先排池里等它完')
  if (urgent && !capOk) return queueIt(`本轮已插 ${interrupts} 次，急件也等这轮完`)
  // 非急件但小步已超时/不在做事 → 可以直接做（不算插队）
  return { action: 'run', why: '当前没在做事或小步超时，直接做', pool: dedup(pool), interruptsThisRound: interrupts }
}

export function popResume(state = {}) {
  const r = Array.isArray(state.resume) ? state.resume.slice() : []
  const cur = r.pop() || null
  return { current: cur, resume: r }
}

// 2026-12-17 master 定：携带闸 + 未来时间携带闸（通用）
// 一条约束/决定带 { scope, by, validFrom, validUntil, text }：
//   - 还没到 validFrom → 不生效（未来才生效）
//   - 过了 validUntil → 自动失效（不许把过期授权当现在用）
//   - scope 不匹配（如 scope:'yuyu' 却拿来管别的插件）→ 不生效
export function isValidAt(item = {}, { now = Date.now(), scope = '' } = {}) {
  const toMs = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string') {
      const n = Number(v)
      if (Number.isFinite(n)) return n
      const t = Date.parse(v)
      if (Number.isFinite(t)) return t
    }
    return NaN
  }
  if (item.scope && scope && item.scope !== scope) return false
  if (item.validFrom != null && item.validFrom !== '') {
    const f = toMs(item.validFrom)
    if (Number.isFinite(f) && now < f) return false
  }
  if (item.validUntil != null && item.validUntil !== '') { // scan-assume-ok：isValidAt 闸本体
    const u = toMs(item.validUntil) // scan-assume-ok：闸本体
    if (Number.isFinite(u) && now > u) return false
  }
  return true
}
export function activeCarry(list = [], { now = Date.now(), scope = '' } = {}) {
  return (Array.isArray(list) ? list : []).filter((it) => it && isValidAt(it, { now, scope }))
}

// CLI：node attention.mjs 跑一组演示断言
if (process.argv[1] && process.argv[1].endsWith('attention.mjs')) {
  const now = 1_760_000_000_000
  const cur = { label: '吃饭', startedAt: now - 60_000, stepMaxMs: 300_000 }
  const r1 = decide({ item: { key: 'order', priority: 1, at: now }, current: cur, state: {}, now })
  const r2 = decide({ item: { key: 'bill', priority: 0, irreversible: true, at: now }, current: cur, state: { interruptsThisRound: 0 }, now })
  const r3 = decide({ item: { key: 'x', priority: 9, at: now }, current: cur, state: { interruptsThisRound: 2 }, now })
  const r4 = decide({ item: { key: 'old', priority: 3, at: now - 15 * 60_000 }, current: cur, state: {}, now })
  console.log(JSON.stringify({ queue: r1.action, interrupt: r2.action, cap: r3.action, decay: r4.action }))
}
