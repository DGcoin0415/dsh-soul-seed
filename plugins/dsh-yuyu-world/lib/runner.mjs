/**
 * runner.mjs —— 鱼世界唯一执行法官（2026-12-18 master 定：整合成一个）
 *
 * 这里只做「该不该发、发哪个、被挡换哪个」的判断，不自己调 MCP；
 * 真正发动作仍走 mcp-call（保住所有已有拦截/去重/回执校验）。
 * 默认影子模式：只算不记动作，结果写到 wake.runnerShadow，先对一晚。
 *
 * 四道闸（master 2026-12-18 点名的）：
 *  ①白名单：说明书里没见过的动作 id/地点一律不发
 *  ②防打转：同一地点/同一动作连着两拍没进展就换，换两次收手
 *  ③状态新鲜度：world_now 超过 3 分钟就当旧状态，先重拉再判
 *  ④改完未重载：插件文件比进程新就告警，别让「改了没生效」冒充故障
 */

export const RUNNER_CFG = {
  execute: true,           // 2026-12-18 22:20 master 定「全弄成自动的」：真发；候选池空就不发
  maxPerTick: 2,
  stateFreshMs: 180_000,   // world_now 新鲜度
  blockedLookaheadMs: 30 * 60_000,
  maxSwitches: 2,          // 换候选上限
  minBattery: 25,          // 低于这个电不许往远处跑
}

/** 从错误文本里抠出「最早 HH:MM」→ 时间戳；没有返回 null */
export function parseBlockedUntil(errText, now = Date.now()) {
  const m = String(errText || '').match(/最早\s*(\d{1,2}):(\d{2})/)
  if (!m) return null
  const d = new Date(now)
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  let t = d.getTime()
  // 说的钟点已经过了 → 指明天那个点（世界说的「最早 18:00」在 20:30 时就是明天）
  if (t <= now) t += 24 * 3600 * 1000
  return t
}

/** 这个 sig 现在是否还在冷却（wake.blocked 是 until 时间戳） */
export function isSigBlocked(wake, sig, now = Date.now()) {
  const until = Number((wake && wake.blocked && wake.blocked[sig]) || 0)
  return until > now ? until : 0
}

/** 单个动作能不能发 */
export function gateAction(action, ctx = {}) {
  const cfg = { ...RUNNER_CFG, ...(ctx.cfg || {}) }
  const a = action || {}
  if (a.kind === 'do') {
    const allowed = Array.isArray(ctx.allowedDo) ? ctx.allowedDo : []
    if (!a.id) return { ok: false, reason: '缺动作 id' }
    if (!allowed.length) return { ok: false, reason: '没有白名单，拒绝自动发' }
    if (!allowed.includes(String(a.id))) return { ok: false, reason: `动作不在白名单：${a.id}` }
    if (Number.isFinite(a.cost) && a.cost > 0) {
      const spend = Number(ctx.spendToday || 0) + a.cost
      if (spend > Number(ctx.maxSpend || 120)) return { ok: false, reason: '花钱上限' }
    }
    return { ok: true }
  }
  if (a.kind === 'go') {
    if (!a.place) return { ok: false, reason: '缺地点' }
    const places = Array.isArray(ctx.allowedPlaces) ? ctx.allowedPlaces : null
    if (places && !places.includes(String(a.place))) return { ok: false, reason: `地点不在白名单：${a.place}` }
    const far = !['home', 'charge'].includes(String(a.place))
    if (far && Number(ctx.battery) >= 0 && Number(ctx.battery) < cfg.minBattery) {
      return { ok: false, reason: `电 ${ctx.battery}% 不够跑远处` }
    }
    return { ok: true }
  }
  return { ok: false, reason: `不认识的动作类型：${a.kind}` }
}

/** 从候选池挑第一个能发的；被挡的连原因一起带回 */
export function pickCandidate(pool, ctx = {}) {
  const now = Number(ctx.now || Date.now())
  const skipped = []
  const list = Array.isArray(pool) ? pool : []
  for (const c of list) {
    const a = c && c.action ? c.action : c
    if (!a) continue
    const sig = a.kind === 'go' ? `world_go|${JSON.stringify({ place: a.place })}` : `world_do|${JSON.stringify({ id: a.id })}`
    const until = isSigBlocked(ctx.wake, sig, now)
    if (until) { skipped.push({ c, reason: '冷却中', until }); continue }
    const g = gateAction(a, ctx)
    if (!g.ok) { skipped.push({ c, reason: g.reason, until: 0 }); continue }
    return { picked: c, skipped }
  }
  return { picked: null, skipped }
}

/** 候选全废时的下一次检查时间（取最近一个冷却解禁点，否则 3 分钟） */
export function nextCheckAt(skipped, now = Date.now()) {
  const untils = (skipped || []).map((s) => Number(s.until || 0)).filter((t) => t > now)
  return untils.length ? Math.min(...untils) : now + 180_000
}

/** 状态够不够新 */
export function freshness(lastCallAt, now = Date.now(), freshMs = RUNNER_CFG.stateFreshMs) {
  const age = now - Number(lastCallAt || 0)
  return { ageMs: age, stale: !(age >= 0 && age <= freshMs) }
}

/** 插件文件比进程新 → 改了没生效 */
export function stalePlugin(pluginMtimeMs, bootAtMs, slackMs = 5000) {
  return Number(pluginMtimeMs || 0) - Number(bootAtMs || 0) > slackMs
}

/** 影子一拍：只算结果，不动世界 */
export function shadowTurn({ wake, pool, ctx = {}, now = Date.now() }) {
  // 2026-12-18 22:31：tick 自己每拍都拉过状态（ctx.assumeFresh），别再拿旧的 lastCall 判「要先重拉」——
  // 否则主循环里永远 needNow=true、picked 永远 null（22:28 翻身后的实况）。
  const assumeFresh = !!(ctx && ctx.assumeFresh)
  const fresh = freshness(wake && wake.lastCall && wake.lastCall.at, now)
  if (fresh.stale && !assumeFresh) return { mode: 'shadow', needNow: true, picked: null, skipped: [], nextCheckAt: now }
  const r = pickCandidate(pool, { ...ctx, wake, now })
  return {
    mode: 'shadow',
    needNow: false,
    picked: r.picked || null,
    skipped: r.skipped.map((s) => ({ reason: s.reason, until: s.until || 0 })),
    nextCheckAt: r.picked ? now : nextCheckAt(r.skipped, now),
  }
}
