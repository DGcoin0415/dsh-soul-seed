// 费用告警的纯计算 + 状态读取（dsh-ctx-alert 用）
// 2026-11-29 master 定：
//   - 看最近 N 轮（默认 5）平均费用，超 0.5 元就告警；
//   - 百分比用界面右下角同一套（contextPressure 采样，这里只读不重算）；
//   - 三档归因，并联动读出三个插件真实状态，按「平台压缩 → 剔除归档 → 工具组关停」顺序给建议。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const COST_DEFAULTS = {
  enabled: true,
  rounds: 5,
  thresholdCny: 0.5,
  callsPerRoundHigh: 6,
  contextPctForContext: 40,
  // 会话开头这几轮不报：新会话缓存是冷的，头几轮一定贵（2026-11-29 master 定）
  guardRounds: 3,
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
  c.callsPerRoundHigh = num(c.callsPerRoundHigh, COST_DEFAULTS.callsPerRoundHigh, 1)
  c.contextPctForContext = num(c.contextPctForContext, COST_DEFAULTS.contextPctForContext, 0)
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

/** 读三个插件的真实状态，用来判断链条断在哪 */
export function readChainHints(workspace = path.join(os.homedir(), '.dsh', 'im')) {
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
    hints.platform = { round, pct }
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
export function costVerdict({ rounds, pct, cfg = {}, hints = {}, turn = null }) {
  const c = { ...COST_DEFAULTS, ...cfg }
  const list = Array.isArray(rounds) ? rounds.filter((r) => Number(r.calls) > 0) : []
  const sampled = Math.min(list.length, Math.max(1, Number(c.rounds) || 5))
  const use = list.slice(-sampled)
  const totalCost = use.reduce((s, r) => s + (Number(r.cost) || 0), 0)
  const totalCalls = use.reduce((s, r) => s + (Number(r.calls) || 0), 0)
  const avgCny = sampled ? totalCost / sampled : 0
  const avgCalls = sampled ? totalCalls / sampled : 0

  const chain = {
    platform: hints.platform ? `平台压缩已压过 ${hints.platform.round} 轮，当前 ${hints.platform.pct ?? pct ?? '?'}%` : '平台压缩状态读不到',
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
  if (!c.enabled || sampled < Math.max(2, Math.min(3, c.rounds)) || avgCny - Number(c.thresholdCny || 0.5) < 0.02) {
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

  const text =
    `[费用告警] 最近 ${sampled} 轮平均 ${fmtCny(avgCny)}/轮，超过 ${fmtCny(c.thresholdCny)} 的线。` +
    `${reason}。${advice}` +
    `（链条：${chain.platform}；${chain.slim}；${chain.toolGate}）`

  return { alert: true, level, avgCny, avgCalls, sampled, text, chain }
}
