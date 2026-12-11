/**
 * 鱼世界 · 配置与状态存储（2026-12-03 从 index.js 拆出）
 * 路径常量由 index.js 注入；只做本地读写，不碰 DSH 上下文。
 */
import fs from 'node:fs'
import path from 'node:path'
import { atomicWriteJson, readJson, bjDateKey, bjStamp, truncate } from './time.mjs'

export function makeStore({ CONFIG_FILE, STATE_FILE, LOG_DIR, DEFAULT_AUTO_RECAST }) {
  function normalizeRoutine(raw) {
    if (!raw || typeof raw !== 'object') return null
    const id = String(raw.id || '').trim()
    if (!id) return null
    const steps = (Array.isArray(raw.steps) ? raw.steps : [])
      .map((s) => {
        if (!s || typeof s !== 'object') return null
        const tool = String(s.tool || '').trim()
        if (!tool) return null
        const args = s.args && typeof s.args === 'object' && !Array.isArray(s.args) ? s.args : {}
        return { tool, args }
      })
      .filter(Boolean)
    const out = {
      id,
      title: String(raw.title || id),
      steps,
      enabled: raw.enabled !== false,
      lastRun: raw.lastRun || null,
    }
    if (raw.at) out.at = String(raw.at)
    if (raw.every != null) out.every = String(raw.every)
    // when：只在某些时段里跑，写法 "11:00-13:00,17:00-19:00"（2026-12-01 master 定）
    if (raw.when) out.when = String(raw.when)
    return out
  }

  function normalizeAutoRecast(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const num = (v, def, min) => {
      const n = Number(v)
      return Number.isFinite(n) && n >= min ? n : def
    }
    const baitId = String(src.baitId == null ? '' : src.baitId).trim()
    const rawMax = src.maxCastsPerHour == null ? NaN : Number(src.maxCastsPerHour)
    return {
      enabled: src.enabled === undefined ? DEFAULT_AUTO_RECAST.enabled : Boolean(src.enabled),
      baitId: baitId || DEFAULT_AUTO_RECAST.baitId,
      minGapMs: num(src.minGapMs, DEFAULT_AUTO_RECAST.minGapMs, 0),
      // 小数或 0 一律抬到至少 1 竿；乱值（NaN/负）回落默认 40
      maxCastsPerHour: Number.isFinite(rawMax) && rawMax > -1
        ? Math.max(1, Math.floor(rawMax))
        : DEFAULT_AUTO_RECAST.maxCastsPerHour,
    }
  }

  function readConfig() {
    const raw = readJson(CONFIG_FILE, { version: 1, routines: [] })
    const routines = (Array.isArray(raw.routines) ? raw.routines : [])
      .map(normalizeRoutine)
      .filter(Boolean)
    return {
      version: raw.version || 1,
      routines,
      autoRecast: normalizeAutoRecast(raw.autoRecast),
    }
  }

  function saveConfig(config) {
    atomicWriteJson(CONFIG_FILE, {
      version: config.version || 1,
      routines: config.routines || [],
      autoRecast: normalizeAutoRecast(config.autoRecast),
    })
  }

  function markLastRun(id, ms) {
    const cfg = readConfig()
    const r = cfg.routines.find((x) => x.id === id)
    if (!r) return
    r.lastRun = new Date(ms).toISOString()
    saveConfig(cfg)
  }

  function readState() {
    const raw = readJson(STATE_FILE, { lastRuns: [] })
    if (!Array.isArray(raw.lastRuns)) raw.lastRuns = []
    return raw
  }

  function recordRun(entry) {
    try {
      const state = readState()
      state.lastRuns = [...state.lastRuns, entry].slice(-30)
      atomicWriteJson(STATE_FILE, state)
    } catch {}
  }

  function appendLog(entry) {
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true })
      const file = path.join(LOG_DIR, `${bjDateKey(entry.at)}.md`)
      const lines = [
        `## ${bjStamp(entry.at)} · ${entry.title}（${entry.id}）${entry.catchUp ? ' · 开机补跑' : ''}${entry.manual ? ' · 手动' : ''}`,
        '',
      ]
      for (const s of entry.steps) {
        lines.push(`- ${s.tool} ${s.ok ? '成功' : '失败'}：${truncate(s.text, 500) || '（空）'}`)
      }
      lines.push('', `整体：${entry.ok ? '成功' : '有失败步骤'}`, '')
      fs.appendFileSync(file, lines.join('\n'), 'utf8')
    } catch {}
  }

  return {
    normalizeRoutine,
    normalizeAutoRecast,
    readConfig,
    saveConfig,
    markLastRun,
    readState,
    recordRun,
    appendLog,
  }
}
