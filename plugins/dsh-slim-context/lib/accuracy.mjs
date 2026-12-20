/**
 * 裁剪精度账本（2026-12-04 master 定：加「估算 vs 真实」对照，越裁越准）
 *
 * 每次兜底裁剪先记一条 estimate（裁前百分比、估算裁后百分比、估省百分点）；
 * 下一步 pre-step 拿真实占用再记一条 settle（真实百分比、误差、真省多少）。
 * 之后用最近几条 settle 的中位倍数校准估算，不再拿写死的系数硬套。
 *
 * 文件：<archiveDir>/trim-accuracy.jsonl，一行一条，只追加不重写。
 * 读的时候只取最后 MAX_LINES 行，坏行直接跳过——账本坏了不影响裁剪。
 */
import fs from 'node:fs'
import path from 'node:path'

export const ACCURACY_FILE = 'trim-accuracy.jsonl'
const MAX_LINES = 1000
const CALIB_SAMPLES = 6
// 2026-12-13 master 定（按精确裁剪的实测结果修）：校准样本先过「物理带」——
// 只认这一刀裁剪自己能解释的省幅。实测 12-13 凌晨：一条 1537 字的工具结果估省 0.3 点、
// settle 却记成 8.2 点，多出来的是入口压缩/系统提示副本/平台压缩混进来的；
// 这种样本会把 factor 抬到上限 5，反过来让强制压的 needChars 少算、压不到位。
// 倍数落在 [0.25, 4] 之外的样本直接丢掉，不算校准。
const CALIB_TRUST_MIN = 0.25
const CALIB_TRUST_MAX = 4
const FACTOR_MIN = 0.5
const FACTOR_MAX = 3

function round1(v) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null
}

export function accuracyPath(dir) {
  return path.join(String(dir || ''), ACCURACY_FILE)
}

function append(dir, row) {
  const file = accuracyPath(dir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
    return row
  } catch {
    return row
  }
}

function readRows(dir) {
  try {
    const text = fs.readFileSync(accuracyPath(dir), 'utf8')
    const lines = text.split(/\r?\n/).filter(Boolean)
    const tail = lines.slice(-MAX_LINES)
    const out = []
    for (const line of tail) {
      try { out.push(JSON.parse(line)) } catch { /* 坏行跳过 */ }
    }
    return out
  } catch {
    return []
  }
}

/** 记一条「裁前 → 估算裁后」。estAfterPct 是校准后给日志用的值，estAfterRaw 是没校准的。 */
export function recordEstimate(dir, rec = {}) {
  const beforePct = round1(rec.beforePct)
  const estAfterPct = round1(rec.estAfterPct)
  const savedPctRaw = round1(rec.savedPctRaw)
  return append(dir, {
    at: Number(rec.at) || Date.now(),
    session: String(rec.session || ''),
    event: 'estimate',
    beforePct,
    estAfterPct,
    estAfterRaw: round1(rec.estAfterRaw),
    savedPctRaw,
    savedChars: Math.max(0, Number(rec.savedChars) || 0),
    window: Math.max(0, Number(rec.window) || 0),
    pruned: Math.max(0, Number(rec.pruned) || 0),
    factor: Number(rec.factor) || 1,
  })
}

/**
 * 给最近一条还没结算的 estimate 记真实值。
 * 只认「压缩之后才发生」的测量：至少间隔 minAgeMs（默认 4 秒），
 * 免得同一轮里拿裁前的读数当裁后。
 */
export function settleEstimate(dir, rec = {}) {
  const session = String(rec.session || '')
  const actualPct = round1(rec.actualPct)
  if (actualPct == null || actualPct < 0) return null
  const minAge = rec.minAgeMs === undefined ? 4000 : Math.max(0, Number(rec.minAgeMs) || 0)
  const rows = readRows(dir)
  const settled = new Set(rows.filter((r) => r && r.event === 'settle').map((r) => String(r.of)))
  let target = null
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i]
    if (!r || r.event !== 'estimate') continue
    if (String(r.session || '') !== session) continue
    if (settled.has(String(r.at))) continue
    target = r
    break
  }
  if (!target) return null
  if (Number(target.at) + minAge > Date.now()) return null
  const actual = actualPct
  const estAfter = Number(target.estAfterRaw != null ? target.estAfterRaw : target.estAfterPct)
  const savedActual = Number(target.beforePct) - actual
  return append(dir, {
    at: Date.now(),
    session,
    event: 'settle',
    of: target.at,
    beforePct: target.beforePct,
    estAfterPct: target.estAfterPct,
    actualPct: actual,
    actualTokens: Math.max(0, Number(rec.actualTokens) || 0),
    source: String(rec.source || ''),
    errPct: round1(actual - Number(target.estAfterPct)),
    savedPctRaw: Number(target.savedPctRaw) || 0,
    savedPctActual: round1(savedActual),
  })
}

/**
 * 回看最近几条 settle，算校准倍数和误差。
 * 倍数 = 真省百分点 / 估省百分点，取中位数，夹在 0.2~5；
 * 样本不足 2 条就返回 1（不校准），别拿一条噪声瞎调。
 */
export function calibration(dir, session = '') {
  const rows = readRows(dir)
  const settles = rows.filter((r) => r && r.event === 'settle')
  const same = settles.filter((r) => String(r.session || '') === String(session || ''))
  let use = same.length >= 2 ? same : settles
  if (!session) use = settles
  const lastN = use.slice(-CALIB_SAMPLES)
  const factors = []
  let dirty = 0
  for (const r of lastN) {
    const est = Number(r.savedPctRaw)
    const act = Number(r.savedPctActual)
    if (!(est > 0.3) || !(act > 0.3)) continue
    const ratio = act / est
    // 2026-12-13 master 定：倍数超过物理带 → 说明省的不全是这一刀裁的，丢掉当噪声
    if (ratio < CALIB_TRUST_MIN || ratio > CALIB_TRUST_MAX) { dirty += 1; continue }
    factors.push(ratio)
  }
  let factor = 1
  if (factors.length >= 2) {
    factors.sort((a, b) => a - b)
    const mid = factors.length % 2
      ? factors[(factors.length - 1) / 2]
      : (factors[factors.length / 2 - 1] + factors[factors.length / 2]) / 2
    factor = Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, mid))
  }
  const errs = lastN.map((r) => Number(r.errPct)).filter(Number.isFinite)
  const meanErr = errs.length ? round1(errs.reduce((a, b) => a + b, 0) / errs.length) : null
  return {
    samples: errs.length,
    factor: Math.round(factor * 100) / 100,
    meanErr,
    lastErr: errs.length ? round1(errs[errs.length - 1]) : null,
  }
}
