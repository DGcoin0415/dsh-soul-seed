import { remind, PRI } from './remind.mjs'
// 限速 + 格式错停手（2026-12-07 从 index.js 拆出）
export function createGates({ log, silent, truncate, readWake, saveWake }) {
  const state = { rateUntil: 0, rateText: '' }
function noteRateLimit(text) {
  const t = String(text || '')
  const m = t.match(/限速到\s*(\d{1,2}):(\d{2})/)
  if (!m) return false
  const d = new Date()
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  state.rateUntil = d.getTime()
  state.rateText = t.slice(0, 120)
  try { log(`游戏限速：到 ${d.toLocaleString('zh-CN', { hour12: false })} 前不再调用（${state.rateText}）`) } catch (e) { silent('index.js', e) }
  return true
}
function rateLimitError() {
  if (state.rateUntil <= Date.now()) return null
  return new Error(`游戏限速中，到 ${new Date(state.rateUntil).toLocaleString('zh-CN', { hour12: false })} 再试`)
}
function limitedGuard() {
  // 只留调试钩子，不再拦任何命令（队列统一管节奏）
}
  const FORMAT_STOP_MS = 10 * 60_000
  const formatStops = new Map()
function formatSig(tool, args) {
  try {
    return `${tool}|${JSON.stringify(args || {}).slice(0, 300)}`
  } catch {
    return String(tool)
  }
}
function noteFormatStop(tool, args, detail) {
  formatStops.set(formatSig(tool, args), Date.now() + FORMAT_STOP_MS)
  if (formatStops.size > 200) formatStops.clear()
  try {
    log(`格式/规则错，${FORMAT_STOP_MS / 60000} 分钟内不再试同一动作：${String(tool)}（${truncate(String(detail || ''), 160)}）`)
  } catch (e) { silent('index.js', e) }
  try {
    const w = readWake()
    w.news = Array.isArray(w.news) ? w.news : []
    const hint = '命令格式/规则不对：先查世界说明书对应那节，或问身边的人怎么弄，别原样重发'
    remind(w, { kind: 'gate', pri: PRI.HIGH, key: 'gate-format', text: hint, cooldownMs: 5 * 60 * 1000 })
    saveWake(w)
  } catch (e) { silent('index.js', e) }
}
  return { state, noteRateLimit, rateLimitError, limitedGuard, formatSig, noteFormatStop, formatStops, FORMAT_STOP_MS }
}
