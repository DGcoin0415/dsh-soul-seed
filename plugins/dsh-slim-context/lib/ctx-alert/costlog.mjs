// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../../_shared/silent.mjs'

/**
 * lib/costlog.mjs —— 按轮记账（2026-12-01 master 定：鱼世界一天花多少要能算）
 * 每轮花费追加一行到 `~/.dsh/memory-index/costs.jsonl`，按 turn+时间 去重。
 */
import fs from 'node:fs'
import path from 'node:path'

function defaultFile() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  return path.join(home, '.dsh', 'memory-index', 'costs.jsonl')
}

export function recordCost({ cny = 0, calls = 0, at = '', turn = null, sid = '', inputTokens = 0, outputTokens = 0, reason = '' } = {}, file = defaultFile()) {
  try {
    const n = Number(cny)
    if (!Number.isFinite(n) || n <= 0) return false
    const rec = {
      at: at || new Date().toISOString(),
      cny: Math.round(n * 10000) / 10000,
      calls: Number(calls) || 0,
      turn,
      sid: String(sid || ''),
      inputTokens: Number(inputTokens) || 0,
      outputTokens: Number(outputTokens) || 0,
      reason: String(reason || ''),
    }
    let last = null
    try {
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
      last = lines.length ? JSON.parse(lines[lines.length - 1]) : null
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/costlog.mjs", e) }
    if (last && last.turn === rec.turn && Math.abs(last.cny - rec.cny) < 1e-9) return false
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify(rec)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function dailySummary(file = defaultFile()) {
  const by = new Map()
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      let r
      try { r = JSON.parse(line) } catch { continue }
      const day = String(r.at || '').slice(0, 10)
      if (!day) continue
      const cur = by.get(day) || { day, cny: 0, rounds: 0, calls: 0, inputTokens: 0, outputTokens: 0 }
      cur.cny += Number(r.cny) || 0
      cur.rounds += 1
      cur.calls += Number(r.calls) || 0
      cur.inputTokens += Number(r.inputTokens) || 0
      cur.outputTokens += Number(r.outputTokens) || 0
      by.set(day, cur)
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/costlog.mjs", e) }
  return [...by.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).map((d) => ({ ...d, cny: Math.round(d.cny * 100) / 100 }))
}
