/**
 * eval-tune.mjs —— 评测自动迭代（2026-12-05 master 定：规则版，0 token，不准乱调）
 *
 * 读 memory-eval 的结果，按固定规则微调检索参数，写 tune.json：
 *   - 语义召回 < 0.3 → 语义门槛降 0.05（下限 0.55）
 *   - 语义召回 > 0.5 → 语义门槛升 0.03（上限 0.75）
 * 每次只动一格，历史留 20 条；参数范围写死，不许越界。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const TUNE_FILE = path.join(INDEX_DIR, 'tune.json')

export const TUNE_DEFAULTS = {
  semanticStrict: 0.65, // memory_semantic 判「确定」的相似度线
  dupThreshold: 0.65, // memory_dup 判重复的线
}

export const TUNE_BOUNDS = {
  semanticStrict: [0.55, 0.75],
  dupThreshold: [0.6, 0.75],
}

function clamp(name, v) {
  const [lo, hi] = TUNE_BOUNDS[name] || [0, 1]
  return Math.max(lo, Math.min(hi, Number(v)))
}

/** 读当前参数（没有就用默认）。 */
export function loadTune() {
  try {
    const j = JSON.parse(fs.readFileSync(TUNE_FILE, 'utf8'))
    return {
      ...TUNE_DEFAULTS,
      ...j,
      semanticStrict: clamp('semanticStrict', j.semanticStrict ?? TUNE_DEFAULTS.semanticStrict),
      dupThreshold: clamp('dupThreshold', j.dupThreshold ?? TUNE_DEFAULTS.dupThreshold),
    }
  } catch {
    return { ...TUNE_DEFAULTS, history: [] }
  }
}

function saveTune(t) {
  try {
    fs.mkdirSync(INDEX_DIR, { recursive: true })
    fs.writeFileSync(TUNE_FILE, JSON.stringify(t, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * 按评测结果微调。每次最多动一格，防抖。
 * @param {{semantic?:{recall?:number}}} evalResult
 */
export function tuneFromEval(evalResult = {}) {
  const t = loadTune()
  const changes = []
  const sem = evalResult?.semantic?.recall
  if (typeof sem === 'number' && Number.isFinite(sem)) {
    if (sem < 0.3) {
      const next = clamp('semanticStrict', t.semanticStrict - 0.05)
      if (next !== t.semanticStrict) {
        changes.push(`语义门槛 ${t.semanticStrict} → ${next}（召回 ${sem.toFixed(2)} 偏低）`)
        t.semanticStrict = next
      }
    } else if (sem > 0.5) {
      const next = clamp('semanticStrict', t.semanticStrict + 0.03)
      if (next !== t.semanticStrict) {
        changes.push(`语义门槛 ${t.semanticStrict} → ${next}（召回 ${sem.toFixed(2)} 够高）`)
        t.semanticStrict = next
      }
    }
  }
  if (changes.length) {
    t.lastAdjust = new Date().toISOString()
    t.history = [...(Array.isArray(t.history) ? t.history : []).slice(-19), { at: t.lastAdjust, recall: sem, changes }]
    saveTune(t)
  }
  return { ok: true, changed: changes.length > 0, changes, tune: { semanticStrict: t.semanticStrict, dupThreshold: t.dupThreshold } }
}
