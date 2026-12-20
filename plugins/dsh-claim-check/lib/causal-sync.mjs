// causal-sync.mjs — 因果回填自动跑（2026-12-18 master 定）
// 每轮事实表检查：距上次后台跑 causal-backfill.mjs 超过 55 分钟，就 detached 起一个
// 后台进程（不阻塞本轮、不调模型），把 shared/**/*.md 里的「因为…所以…」「导致」抽成边。
// 上次跑的时间落 state/causal-sync.json，重启不丢。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export const CAUSAL_SYNC_GAP_MS = 55 * 60_000

export function syncCausal({ imDir = 'C:/Users/Administrator/.dsh/im', stateDir = join(imDir, 'state'), now = Date.now(), gapMs = CAUSAL_SYNC_GAP_MS, spawnFn = spawn } = {}) {
  const stamp = join(stateDir, 'causal-sync.json')
  try {
    if (existsSync(stamp)) {
      const j = JSON.parse(readFileSync(stamp, 'utf8'))
      if (j && Number(j.at) > 0 && now - Number(j.at) < gapMs) return { ran: false, lastAt: Number(j.at) }
    }
  } catch { /* 坏文件当没跑过 */ }
  const script = join(imDir, 'causal-backfill.mjs')
  if (!existsSync(script)) return { ran: false, error: 'causal-backfill.mjs 不在' }
  try {
    if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true })
    writeFileSync(stamp, JSON.stringify({ at: now }), 'utf8')
    const child = spawnFn(process.execPath, [script], { cwd: imDir, detached: true, stdio: 'ignore', windowsHide: true })
    if (child && typeof child.unref === 'function') child.unref()
    return { ran: true, at: now }
  } catch (e) {
    return { ran: false, error: String(e && e.message || e) }
  }
}
