/**
 * 鱼世界 · 每轮花费记账（2026-12-11 master 定：A40 落地）
 *
 * 以前是「模型记得跑 node cost-turn.mjs」，不跑就漏（今天 state/cost-per-turn.jsonl 缺了一堆）。
 * 这里把逻辑收进插件，auto-job 每拍带节流调一次，不再靠记性。
 *
 * 逻辑和 im/cost-turn.mjs 完全一致：读 cost-meter 的 ledger.json，
 * 算「今天总花费/总调用」与上一笔的增量，追加一行到 state/cost-per-turn.jsonl。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const pad = (n) => String(n).padStart(2, '0')
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function costPaths() {
  const im = String(process.env.DSH_IM_HOME || '').trim() || path.join(os.homedir(), '.dsh', 'im')
  return {
    ledger: path.join(os.homedir(), '.dsh', 'storages', 'cost-meter', 'ledger.json'),
    out: path.join(im, 'state', 'cost-per-turn.jsonl'),
  }
}

function readLedger(ledgerFile) {
  const j = JSON.parse(fs.readFileSync(ledgerFile, 'utf8').replace(/^\uFEFF/, ''))
  const day = localDay()
  const t = (j.days && j.days[day]) || {}
  return {
    day,
    costCny: Number(t.costCny ?? 0),
    calls: Number(t.calls ?? 0),
    input: Number(t.input ?? 0),
    cacheRead: Number(t.cacheRead ?? 0),
    output: Number(t.output ?? 0),
  }
}

function lastEntry(outFile) {
  try {
    const lines = fs.readFileSync(outFile, 'utf8').trim().split('\n')
    if (!lines.length) return null
    return JSON.parse(lines[lines.length - 1])
  } catch { return null }
}

/**
 * 记一笔。返回 { entry, skipped } 或 null（账本读不到）。
 * 5 分钟内已有记录就跳过（节流），避免 30 秒一拍刷满。
 */
export function recordTurnCost({ now = Date.now(), minGapMs = 5 * 60_000, force = false } = {}) {
  const { ledger, out } = costPaths()
  const cur = readLedger(ledger)
  const prev = lastEntry(out)
  if (!force && prev && prev.at && now - Number(prev.at) < minGapMs) return { skipped: true }
  const baseCny = prev && prev.totalCny != null ? Number(prev.totalCny) : 0
  const baseCalls = prev && prev.totalCalls != null ? Number(prev.totalCalls) : 0
  // 2026-12-12 master 定（治「命中率掉到 0 事后查不到」）：记增量时把 token 也记下来，
  // 命中率 = cacheRead / (cacheRead + input)，都是这一段的增量。
  const dIn = Math.max(0, cur.input - Number(prev && prev.totalInput != null ? prev.totalInput : cur.input))
  const dCache = Math.max(0, cur.cacheRead - Number(prev && prev.totalCacheRead != null ? prev.totalCacheRead : cur.cacheRead))
  const hitRate = dCache + dIn > 0 ? Number((dCache / (dCache + dIn)).toFixed(4)) : null
  const entry = {
    at: now,
    day: cur.day,
    totalCny: Number(cur.costCny.toFixed(4)),
    totalCalls: cur.calls,
    totalInput: cur.input,
    totalCacheRead: cur.cacheRead,
    totalOutput: cur.output,
    deltaCny: Number(Math.max(0, cur.costCny - baseCny).toFixed(4)),
    deltaCalls: Math.max(0, cur.calls - baseCalls),
    deltaInput: dIn,
    deltaCacheRead: dCache,
    hitRate,
  }
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.appendFileSync(out, JSON.stringify(entry) + '\n', 'utf8')
  return { entry }
}
