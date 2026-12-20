// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../../_shared/silent.mjs'

// 费用告警的纯计算 + 状态读取（dsh-ctx-alert 用）
// 2026-11-29 master 定：
//   - 看最近 N 轮（默认 5）平均费用，超 0.5 元就告警；
//   - 百分比用界面右下角同一套（contextPressure 采样，这里只读不重算）；
//   - 三档归因，并联动读出三个插件真实状态，按「平台压缩 → 剔除归档 → 工具组关停」顺序给建议。
import fs from 'node:fs'
import { recordCost } from './costlog.mjs'
import path from 'node:path'
import os from 'node:os'

/**
 * 这一轮是不是鱼世界唤醒叫起来的（2026-12-01 米芾定：唤醒轮要单独标 reason=wake）
 * 判断法：读 ~/.dsh/yuyu/wake.json 的 fired，最近一次唤醒离这轮开始不到 5 分钟就算。
 */
export function wakeReason(atIso) {
  try {
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const f = path.join(home, '.dsh', 'yuyu', 'wake.json')
    const j = JSON.parse(fs.readFileSync(f, 'utf8'))
    const fired = Array.isArray(j.fired) ? j.fired : []
    const last = fired[fired.length - 1]
    if (!last) return ''
    const t = Number(last.at || last.time || 0)
    if (!t) return ''
    const roundAt = atIso ? new Date(atIso).getTime() : Date.now()
    if (!Number.isFinite(roundAt)) return ''
    return Math.abs(roundAt - t) <= 5 * 60 * 1000 ? 'wake' : ''
  } catch {
    return ''
  }
}

export const COST_DEFAULTS = {
  enabled: true,
  rounds: 1,
  // 2026-12-01 master 定：按轮 5 毛报太吵（一轮基础量就 25 万 token），
  // 改成「同一会话一小时累计超 ¥1 才报一次」；按轮线也一起抬到 1。
  thresholdCny: 1,
  hourlyCapCny: 1,
  callsPerRoundHigh: 6,
  contextPctForContext: 40,
  // 会话开头这几轮不报：新会话缓存是冷的，头几轮一定贵（2026-11-29 master 定）
  guardRounds: 3,
  // 只算主会话这一轮的账，子代理那几路剔掉（2026-11-30 master 定）
  excludeSubagents: true,
  // 保护线：剔完剩不到这个比例就当判错了，退回不剔（2026-11-30 master 定）
  subagentMaxRatio: 0.5,
  // 每百万 token 的价（元）：按 deepseek-flash 现价，变了直接改配置
  pricePerMillion: { input: 4, cacheRead: 0.4, output: 16 },
}

function price(x) {
  const n = Number(x)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/** 把配置里的 costAlert 补全、转成数字；缺省用 COST_DEFAULTS，非法值当缺省 */
export function normalizeCost(raw) {
  const c = { ...COST_DEFAULTS, ...(raw || {}) }
  const num = (v, d, min = 0) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= min ? n : d
  }
  c.enabled = c.enabled !== false
  c.rounds = num(c.rounds, COST_DEFAULTS.rounds, 1)
  c.thresholdCny = num(c.thresholdCny, COST_DEFAULTS.thresholdCny, 0)
  c.hourlyCapCny = num(c.hourlyCapCny, COST_DEFAULTS.hourlyCapCny, 0)
  c.callsPerRoundHigh = num(c.callsPerRoundHigh, COST_DEFAULTS.callsPerRoundHigh, 1)
  c.contextPctForContext = num(c.contextPctForContext, COST_DEFAULTS.contextPctForContext, 0)
  c.excludeSubagents = c.excludeSubagents !== false
  c.subagentMaxRatio = num(c.subagentMaxRatio, COST_DEFAULTS.subagentMaxRatio, 0)
  const p = raw?.pricePerMillion || {}
  c.pricePerMillion = {
    input: price(p.input ?? COST_DEFAULTS.pricePerMillion.input),
    cacheRead: price(p.cacheRead ?? COST_DEFAULTS.pricePerMillion.cacheRead),
    output: price(p.output ?? COST_DEFAULTS.pricePerMillion.output),
  }
  return c
}

/** 单次调用的费用（元） */
export function costOfUsage(usage, p = COST_DEFAULTS.pricePerMillion) {
  const u = usage || {}
  // 走订阅额度（opencode Go 这类）的调用不扣钱：接口会带 billing_source / cost=0 的标记，
  // 按 token 单价硬算会算出根本不存在的钱，所以先认这个标记（2026-12-01 master 定）。
  const bs = u?.opencode?.billing_source ?? u?.billing_source ?? u?.billingSource
  if (typeof bs === 'string' && /^(go|subscription|free)$/i.test(bs.trim())) return 0
  if (u?.cost === 0 && (u?.opencode || bs)) return 0
  const pin = price(p?.input)
  const pc = price(p?.cacheRead)
  const po = price(p?.output)
  const v =
    (Number(u.inputTokens || 0) * pin +
      Number(u.cacheReadTokens || 0) * pc +
      Number(u.cacheWriteTokens || 0) * pin +
      Number(u.outputTokens || 0) * po) /
    1_000_000
  return Number.isFinite(v) ? v : 0
}

/**
 * 判断这条 usage 记录是不是子代理那一轮（2026-11-30 master 定：只算主会话的账）。
 *
 * 判法（从强到弱，判不准就不剔）：
 *   1. 记录里带 agent / role / kind / source / subagent 这类字段，值里出现 subagent、child、delegate、spawn；
 *   2. 记录里的 sessionId / session.id 跟当前会话不是同一个（子代理跑在别的会话里）；
 *   3. 带 parentSessionId / parentId 并且指向当前会话；
 *   4. 弱判断：同一会话里轮次号比上一条还小（轮次 id 不连续，像是另一条流）。
 * @returns {{isSub:boolean, sure:boolean, why:string}}
 */
export function subagentHint({ session = null, event = null, sid = '', lastTurn = null } = {}) {
  const no = { isSub: false, sure: false, why: '' }
  try {
    const d = event?.data || {}
    const s = session && typeof session === 'object' ? session : {}
    const str = (v) => (typeof v === 'string' ? v.trim() : '')
    const flags = [
      d.agentName, d.agent, d.agentId, d.subagent, d.subagentName, d.subagentId,
      d.parentAgent, d.role, d.kind, d.source,
      s.agentName, s.agent, s.kind, s.role,
    ]
    for (const v of flags) {
      if (v === true) return { isSub: true, sure: true, why: '记录带 subagent 标记' }
      const t = str(v)
      if (!t) continue
      if (/^(sub|child|delegate|spawn)/i.test(t) || /subagent|child-?session|delegated/i.test(t)) {
        return { isSub: true, sure: true, why: `记录带标记 ${t.slice(0, 32)}` }
      }
    }
    const own = [str(d.sessionId), str(d.sessionID), str(d.session?.id), str(d.session)]
      .filter(Boolean)
    if (own.length && sid && own.every((x) => x !== String(sid))) {
      return { isSub: true, sure: true, why: `归属会话 ${own[0].slice(0, 20)} 不是当前会话` }
    }
    const parents = [str(d.parentSessionId), str(d.parentId), str(s.parentSessionId), str(s.parentId)]
      .filter(Boolean)
    if (parents.length && parents.some((x) => x === String(sid))) {
      return { isSub: true, sure: true, why: '带父会话标记' }
    }
    const turn = Number(d.turn)
    if (Number.isFinite(turn) && Number.isFinite(Number(lastTurn)) && turn < Number(lastTurn)) {
      return { isSub: true, sure: false, why: `轮次 ${turn} 比上一轮 ${lastTurn} 小，像是另行` }
    }
    return no
  } catch {
    return no
  }
}

/**
 * 只留主会话的账：把每轮里子代理那部分剔掉。
 * 两类：
 *   - subCost / subCalls：强判断（记录带 agent / parent / 会话标记），可靠，直接剔；
 *     子代理占掉八成开销是常态，所以强判断不受保护线限制。
 *   - weakCost / weakCalls：弱判断（同一会话里轮次号回退），不可靠；
 *     剔完如果主会话剩不到 subagentMaxRatio，就退回不剔并说明原因。
 */
export function pickMainRounds(rounds, cfg = {}) {
  const res = { keep: rounds, droppedRounds: 0, droppedCalls: 0, droppedCost: 0, droppedSureCost: 0, droppedWeakCost: 0, totalCost: 0, ratio: 1, reverted: false, weakReverted: false, note: '' }
  try {
    const c = { ...COST_DEFAULTS, ...cfg }
    const arr = Array.isArray(rounds) ? rounds : []
    res.keep = arr
    if (!arr.length) return res
    if (c.excludeSubagents === false) return res
    let total = 0, sure = 0, weak = 0, sureCalls = 0, weakCalls = 0
    for (const r of arr) {
      const cost = Math.max(0, Number(r?.cost) || 0)
      const calls = Math.max(0, Number(r?.calls) || 0)
      const s = Math.max(0, Math.min(cost, Number(r?.subCost) || 0))
      const w = Math.max(0, Math.min(cost - s, Number(r?.weakCost) || 0))
      total += cost
      sure += s
      weak += w
      sureCalls += Math.max(0, Math.min(calls, Number(r?.subCalls) || 0))
      weakCalls += Math.max(0, Math.min(calls, Number(r?.weakCalls) || 0))
    }
    res.totalCost = total
    if (!(sure > 0 || weak > 0)) return res
    const maxRatio = Number(c.subagentMaxRatio)
    const keptIfAll = total > 0 ? (total - sure - weak) / total : 1
    if (weak > 0 && Number.isFinite(maxRatio) && keptIfAll < maxRatio) {
      res.weakReverted = true
      res.reverted = true
      res.note = `弱判断剔完只剩 ${Math.round(keptIfAll * 100)}% 的账，低于保护线 ${Math.round(maxRatio * 100)}%，弱判断的子代理账先不剔`
      // 退回不剔：主会话原样保留（强判断仍照剔，但弱判断这笔账一分不动）
      res.droppedSureCost = sure
      res.droppedWeakCost = 0
      res.droppedCost = sure
      res.droppedCalls = sureCalls
      res.droppedRounds = arr.filter((r) => (Number(r?.subCost) || 0) > 0).length
      res.ratio = total > 0 ? (total - sure) / total : 1
      if (!(sure > 0)) {
        res.keep = arr
        return res
      }
      weak = 0
      weakCalls = 0
    }
    res.droppedSureCost = sure
    res.droppedWeakCost = weak
    res.droppedCost = sure + weak
    res.droppedCalls = sureCalls + weakCalls
    res.droppedRounds = arr.filter((r) => (Number(r?.subCost) || 0) > 0 || (Number(r?.weakCost) || 0) > 0).length
    res.ratio = total > 0 ? (total - res.droppedCost) / total : 1
    res.keep = arr.map((r) => {
      const cost = Math.max(0, Number(r?.cost) || 0)
      const calls = Math.max(0, Number(r?.calls) || 0)
      const s = Math.max(0, Math.min(cost, Number(r?.subCost) || 0))
      const w = res.weakReverted ? 0 : Math.max(0, Math.min(cost - s, Number(r?.weakCost) || 0))
      const subCalls = Math.max(0, Math.min(calls, Number(r?.subCalls) || 0))
      const weakCallsN = res.weakReverted ? 0 : Math.max(0, Math.min(calls - subCalls, Number(r?.weakCalls) || 0))
      const next = { ...r, cost: +(cost - s - w).toFixed(6), calls: calls - subCalls - weakCallsN }
      delete next.subCost
      delete next.subCalls
      delete next.weakCost
      delete next.weakCalls
      return next
    }).filter((r) => (Number(r.cost) || 0) > 0 || (Number(r.calls) || 0) > 0)
    if (!res.keep.length) {
      // 主会话一分不剩，说明判断错了：退回原样
      res.keep = arr
      res.reverted = true
      res.note = '剔完主会话一分不剩，判断可能错了，这次按原样统计'
      return res
    }
    if (!(res.note && res.weakReverted)) res.note = `已剔除 ${res.droppedRounds} 轮里的子代理调用`
    return res
  } catch {
    res.keep = rounds
    res.reverted = true
    res.note = '剔除子代理时出错，这次按原样统计'
    return res
  }
}

/** 读三个插件的真实状态，用来判断链条断在哪 */export function readChainHints(workspace = path.join(os.homedir(), '.dsh', 'im')) {
  const hints = {}
  // 1) 咱的剔除归档：slim-context 日志尾部
  try {
    const log = path.join(os.homedir(), '.dsh', 'slim-context', 'slim-context.log')
    const text = fs.readFileSync(log, 'utf8').trimEnd().split(/\r?\n/).slice(-3).join('\n')
    hints.slimTail = text
    hints.slimFreedZero = /腾出约?\s*0\s*字/.test(text)
  } catch { hints.slimTail = '' }
  // 2) 工具组统计
  try {
    const f = path.join(workspace, 'tool-gate-stats.json')
    const j = JSON.parse(fs.readFileSync(f, 'utf8'))
    const groups = j?.groups || {}
    const n = Object.keys(groups).length
    let shut = 0
    let top = ''
    let topCalls = -1
    for (const [name, v] of Object.entries(groups)) {
      shut += Number(v?.shutByIdle || 0)
      const calls = Number(v?.calls || 0)
      if (calls > topCalls) { topCalls = calls; top = name }
    }
    hints.toolGate = { groups: n, shutByIdle: shut, top, topCalls: Math.max(0, topCalls) }
  } catch { hints.toolGate = null }
  // 3) 平台压缩轮次（ctx-alert 自己状态里记着）
  try {
    const st = path.join(workspace, 'state', 'ctx-alert.json')
    const j = JSON.parse(fs.readFileSync(st, 'utf8'))
    const vals = Object.values(j?.sessions || {})
    let round = 0
    let pct = null
    for (const v of vals) {
      round = Math.max(round, Number(v?.round) || 0)
      const samples = Array.isArray(v?.samples) ? v.samples : []
      const last = samples[samples.length - 1]
      if (last && last.pct != null) pct = last.pct
    }
    // 2026-12-17：把「上下文告警是否开着」一起带出来——关着的时候 pct 永远是空，
    // 原来只写一句「当前 ?%」，看的人会以为读不到数。
    let ctxEnabled = true
    try {
      const cf = JSON.parse(fs.readFileSync(path.join(workspace, '.ctx-alert-config.json'), 'utf8'))
      ctxEnabled = cf?.enabled !== false
    } catch {}
    hints.platform = { round, pct, enabled: ctxEnabled }
  } catch { hints.platform = null }
  return hints
}

export function fmtCny(n) {
  const v = Number(n) || 0
  return '¥' + (v >= 1 ? v.toFixed(2) : v.toFixed(2))
}

/**
 * 判定 + 生成告警文案
 * @returns {{alert:boolean, level:string|null, avgCny:number, avgCalls:number, sampled:number, text:string, chain:object}}
 */
export function costVerdict({ rounds, pct, cfg = {}, hints = {}, turn = null, excludeNote = '', sid = '' }) {
  const c = { ...COST_DEFAULTS, ...cfg }
  const list = Array.isArray(rounds) ? rounds.filter((r) => Number(r.calls) > 0) : []
  try {
    const last = list[list.length - 1]
    if (last) {
      const atIso = last.at || last.time || ''
      recordCost({ cny: last.cny, calls: last.calls, at: atIso, turn: last.turn ?? turn, sid, inputTokens: last.inputTokens, outputTokens: last.outputTokens, reason: wakeReason(atIso) })
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/cost.mjs", e) }
  // rounds<=1 时按「单轮」判：只看最近一轮的实际花费，不再用几轮平均（2026-11-30 master 定）
  const singleTurn = (Number(c.rounds) || 5) <= 1
  const sampled = singleTurn
    ? Math.min(list.length, 1)
    : Math.min(list.length, Math.max(1, Number(c.rounds) || 5))
  const use = list.slice(-sampled)
  const totalCost = use.reduce((s, r) => s + (Number(r.cost) || 0), 0)
  const totalCalls = use.reduce((s, r) => s + (Number(r.calls) || 0), 0)
  const avgCny = sampled ? totalCost / sampled : 0
  const avgCalls = sampled ? totalCalls / sampled : 0

  const chain = {
    platform: hints.platform
      ? `平台压缩已压过 ${hints.platform.round} 轮，${(hints.platform.pct ?? pct) != null
        ? `当前 ${hints.platform.pct ?? pct}%`
        : (hints.platform.enabled === false ? '当前占比没在测（上下文告警关着）' : '当前占比读不到')}`
      : '平台压缩状态读不到',
    slim: hints.slimTail
      ? (hints.slimFreedZero ? '剔除归档还没生效（日志里还是「腾出 0 字」）' : '剔除归档有在腾空间')
      : '剔除归档日志读不到',
    toolGate: hints.toolGate
      ? `工具组统计有 ${hints.toolGate.groups} 组，闲置自动关过 ${hints.toolGate.shutByIdle} 次（用得最多：${hints.toolGate.top} ${hints.toolGate.topCalls} 次）`
      : '工具组统计还没生成',
  }

  const guard = Number(c.guardRounds || 0)
  if (turn != null && guard > 0 && Number(turn) <= guard) {
    return { alert: false, level: null, avgCny, avgCalls, sampled, text: '', chain, guard: `会话第 ${turn} 轮，前 ${guard} 轮不报（缓存冷）` }
  }
  if (!c.enabled || sampled < (singleTurn ? 1 : Math.max(2, Math.min(3, c.rounds))) || avgCny - Number(c.thresholdCny || 0.5) < 0.02) {
    return { alert: false, level: null, avgCny, avgCalls, sampled, text: '', chain }
  }

  const pctNum = pct == null ? null : Number(pct)
  let level
  let reason
  if (pctNum != null && pctNum >= Number(c.contextPctForContext || 40)) {
    level = '上下文'
    reason = `上下文 ${pctNum}%，是上下文太大导致的`
  } else if (avgCalls >= Number(c.callsPerRoundHigh || 6)) {
    level = '工具'
    reason = `上下文才 ${pctNum == null ? '?' : pctNum}%，但一轮平均 ${avgCalls.toFixed(1)} 次调用，是工具调用太多`
  } else {
    level = '模型'
    reason = `上下文 ${pctNum == null ? '?' : pctNum}%、一轮 ${avgCalls.toFixed(1)} 次调用，都不高，是单次价格或输出太长`
  }

  let advice
  if (level === '上下文' || level === '工具') {
    advice =
      '按顺序处理：①先让平台 compact 压一次；②平台压不动了再用 dsh-slim-context 剔除归档；③dsh-tool-gate 关闲置组跟在平台压缩后头，别抢在前面。'
  } else {
    advice = '查模型档位和输出长度（reasoningEffort / 单轮工具回传太多）。'
  }

  const subNote = excludeNote ? `（只算主会话，${excludeNote}）` : ''
  const head = singleTurn
    ? `[费用告警] 这一轮花了 ${fmtCny(avgCny)}（${avgCalls.toFixed(0)} 次调用），超过 ${fmtCny(c.thresholdCny)} 的线。`
    : `[费用告警] 最近 ${sampled} 轮平均 ${fmtCny(avgCny)}/轮，超过 ${fmtCny(c.thresholdCny)} 的线。`
  const text =
    head +
    `${reason}。${advice}${subNote}` +
    `（链条：${chain.platform}；${chain.slim}；${chain.toolGate}）`

  return { alert: true, level, avgCny, avgCalls, sampled, text, chain, subNote }
}
