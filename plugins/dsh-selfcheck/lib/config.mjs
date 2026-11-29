// 自检目录、config.json、定时状态、时间边界工具。
//
// 目录：C:\Users\Administrator\.dsh\selfcheck
//   config.json   { enabled, hour, minute, bootCheck: { enabled, delaySeconds } }
//   state.json    { lastDay, ok, ts, report }   —— 同一天成功过就不重跑（照 backup.mjs 的 lastDay/ok）
//   boot-state.json / boot-report.md            —— 启动（翻身）自检的去重标记与报告
//   last-report.md / history.jsonl / run-<target>.log
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atomicWrite } from './atomic.mjs'

export const IM_DIR = path.join(os.homedir(), '.dsh', 'im')

export function selfcheckDir() {
  return path.join(os.homedir(), '.dsh', 'selfcheck')
}

export const DEFAULT_BOOT_CHECK = { enabled: true, delaySeconds: 25 }

export const DEFAULT_CONFIG = {
  enabled: true,
  hour: 4,
  minute: 30,
  bootCheck: { ...DEFAULT_BOOT_CHECK },
}

export const paths = (dir) => ({
  dir,
  config: path.join(dir, 'config.json'),
  state: path.join(dir, 'state.json'),
  report: path.join(dir, 'last-report.md'),
  history: path.join(dir, 'history.jsonl'),
})

function clampInt(v, lo, hi, fallback) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(hi, Math.max(lo, Math.trunc(n)))
}

/** 读 config.json；没有就按默认值建一份。读坏了按默认值，不炸。 */
export function readConfig(dir = selfcheckDir()) {
  const p = paths(dir)
  try {
    const raw = JSON.parse(fs.readFileSync(p.config, 'utf8'))
    const bc = raw.bootCheck && typeof raw.bootCheck === 'object' ? raw.bootCheck : {}
    return {
      enabled: raw.enabled !== false,
      hour: clampInt(raw.hour, 0, 23, DEFAULT_CONFIG.hour),
      minute: clampInt(raw.minute, 0, 59, DEFAULT_CONFIG.minute),
      bootCheck: {
        enabled: bc.enabled !== false,
        delaySeconds: clampInt(bc.delaySeconds, 0, 300, DEFAULT_BOOT_CHECK.delaySeconds),
      },
    }
  } catch {
    return { ...DEFAULT_CONFIG, bootCheck: { ...DEFAULT_BOOT_CHECK } }
  }
}

export function ensureConfig(dir = selfcheckDir()) {
  const p = paths(dir)
  fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(p.config)) {
    atomicWrite(p.config, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n')
  }
  return readConfig(dir)
}

export function readState(dir = selfcheckDir()) {
  const p = paths(dir)
  try { return JSON.parse(fs.readFileSync(p.state, 'utf8')) } catch { return {} }
}

export function hasState(dir = selfcheckDir()) {
  return fs.existsSync(paths(dir).state)
}

/** 只在「定时全量跑」的轮次写；手动跑不占「今天已成功」的名额。 */
export function writeState(dir, { lastDay, ok, report }) {
  atomicWrite(paths(dir).state, JSON.stringify({ lastDay, ok: !!ok, ts: new Date().toISOString(), report }, null, 2) + '\n')
}

// ---------- 时间 ----------

const pad = (n) => String(n).padStart(2, '0')

export function fmtDate(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function fmtTime(d = new Date()) {
  return `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 最近一个「local hour:minute」的日期 key（YYYY-MM-DD）；今天还没到点就是昨天。 */
export function latestBoundary(hour, minute, now = new Date()) {
  const at = new Date(now)
  at.setHours(hour, minute, 0, 0)
  if (now.getTime() < at.getTime()) at.setDate(at.getDate() - 1)
  return fmtDate(at)
}

/** 下一次「local hour:minute」的时间戳（迟了 200ms，避免边界抖动）。 */
export function nextBoundary(hour, minute, now = new Date()) {
  const at = new Date(now)
  at.setHours(hour, minute, 0, 0)
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1)
  return at.getTime() + 200
}

export function okOn(day, state) {
  return Boolean(state && state.ok === true && state.lastDay === day)
}
