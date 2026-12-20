// attention-gate.mjs — 推送前过通用注意力闸（2026-12-17 第 5 条）
// 复用 dsh-claim-check/lib/attention.mjs 的纯函数：isValidAt / decide / isEligibleToInterrupt。
// 边界：核心 DSH 的 schedule 调度器改不了；这里管的是「推送入口」——
//   - 不在有效期（validFrom/validUntil）→ 不推
//   - 急件（fromMaster / irreversible / missIfWait / priority>=3）→ 立即推
//   - 非急件且调用方给了 current（当前正在做的小步）→ 进池，不立即推；等 drainAttention 再排
//   - 无 current 的普通 push（长活跑完/收件箱等）→ decide 直接 run，照常推
import { decide, isValidAt } from '../../dsh-claim-check/lib/attention.mjs'

export function itemOf(event = {}, now = Date.now()) {
  return {
    key: String(event.key || `${event.source || 'notify'}|${String(event.text || '').slice(0, 80)}`),
    title: String(event.text || '').slice(0, 80),
    priority: Number.isFinite(Number(event.priority)) ? Number(event.priority) : 1,
    at: Number(event.at) > 0 ? Number(event.at) : now,
    fromMaster: Boolean(event.fromMaster),
    irreversible: Boolean(event.irreversible),
    missIfWait: Boolean(event.missIfWait),
    validFrom: event.validFrom,
    validUntil: event.validUntil, // scan-assume-ok：组装 item，下面 gatePush 紧接着 isValidAt(item)
    payload: event.payload,
  }
}

/** 判定一条推送：返回 { allow, action, why, pool }；pool 是处理后的注意力池。 */
export function gatePush(event = {}, { state = {}, current = null, now = Date.now() } = {}) {
  const pool = Array.isArray(state.pool) ? state.pool.slice() : []
  const item = itemOf(event, now)
  if (!isValidAt(item, { now })) {
    return { allow: false, action: 'expired', why: '不在有效期内（过期或还没生效）', pool }
  }
  const r = decide({ item, current, state: { ...state, pool }, now })
  const allow = r.action === 'interrupt' || r.action === 'run'
  return { allow, action: r.action, why: r.why, pool: r.pool, interruptsThisRound: r.interruptsThisRound }
}

export { isValidAt }
