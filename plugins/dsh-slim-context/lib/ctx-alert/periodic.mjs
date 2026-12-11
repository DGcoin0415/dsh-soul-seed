// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../../_shared/silent.mjs'

/**
 * lib/periodic.mjs —— 定期体检三条（2026-11-30 master 定）
 * 1) slim 日志：最近几轮归档是不是一直「0 条」（等于没裁）
 * 2) tool-gate 统计：哪些工具组开了却几乎不用
 * 3) 上下文基线：当前占用多少、离换会话还多远
 * 只在有可报的点时推一句；同一天同一类只推一次。纯本地，不调模型。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const PERIODIC_DEFAULTS = {
  intervalMs: 30 * 60 * 1000, // 半小时扫一次
  quietHours: [], // 例如 [0,6] 表示 0-6 点不推
  slimLog: '', // 空则由 workspace 拼
  toolGateStats: '',
  zeroArchiveStreak: 3, // 连续几轮 0 条算「没在裁」
  idleGroupDays: 3, // 工具组多少天没动算闲置
}

function readText(p) {
  try { return fs.readFileSync(p, 'utf8') } catch { return '' }
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null }
}

/** 扫 slim 日志尾巴：返回最近几轮的归档条数 */
export function scanSlimLog(logPath, maxLines = 40) {
  const txt = readText(logPath)
  if (!txt) return { ok: false, counts: [], reason: 'no-log' }
  const lines = txt.split('\n').filter((l) => l.trim())
  const counts = []
  for (const line of lines.slice(-maxLines).reverse()) {
    // 两种写法都认：老日志「归档 N 条」，新日志「折掉旧边 N 轮」
    const m = line.match(/归档\s*(\d+)\s*条/) || line.match(/折掉旧边\s*(\d+)\s*轮/)
    if (m) counts.push(Number(m[1]))
    if (counts.length >= 5) break
  }
  return { ok: true, counts, reason: '' }
}

/** 工具组：读了统计，找出「开着且很多天没动」的 */
export function scanToolGroups(statsPath, idleDays = 3, now = Date.now()) {
  const st = readJson(statsPath)
  if (!st || typeof st !== 'object') return { ok: false, idle: [], reason: 'no-stats' }
  // 真格式是 { updatedAt, groups: { 组名: {calls,lastUsed,lastUsedMs} } }；
  // 也兼容直接的 { 组名: {...} }（自测用）。
  const src = (st.groups && typeof st.groups === 'object') ? st.groups : st
  const idle = []
  const dayMs = 24 * 3600 * 1000
  for (const [name, rec] of Object.entries(src)) {
    if (!rec || typeof rec !== 'object') continue
    if (name === 'updatedAt') continue
    const lastMs = Number(rec.lastUsedMs || 0)
    let last = Number(rec.lastUsedAt || 0)
    if (!last && lastMs) last = lastMs
    if (!last && typeof rec.lastUsed === 'string') {
      const parsed = Date.parse(rec.lastUsed.replace(' ', 'T'))
      if (Number.isFinite(parsed)) last = parsed
    }
    const count = Number(rec.calls ?? rec.count ?? 0)
    const open = rec.open !== false
    if (!open) continue
    if (count === 0) idle.push({ name, count, days: null, why: '从没用过' })
    else if (last > 0 && now - last > idleDays * dayMs) {
      idle.push({ name, count, days: Math.floor((now - last) / dayMs), why: '很久没动' })
    }
  }
  return { ok: true, idle, reason: '' }
}

/** 上下文基线：pct + 是否该换会话 */
export function scanContext(pct, warnPct = 70) {
  if (!Number.isFinite(pct)) return { ok: false, pct: null, reason: 'no-pct' }
  return { ok: true, pct, nearLimit: pct >= warnPct, reason: '' }
}

function inQuietHours(hour, quietHours) {
  if (!Array.isArray(quietHours) || quietHours.length < 2) return false
  const [from, to] = quietHours
  if (from === to) return false
  return from < to ? hour >= from && hour < to : hour >= from || hour < to
}

/** 真裁没裁：看 dropped-*.jsonl 最近长没长（比读日志文字可靠） */
export function scanDropped(dir, quietMin = 60, now = Date.now()) {
  try {
    if (!dir) return { ok: false, reason: 'no-dir' }
    const files = fs.readdirSync(dir).filter((f) => /^dropped-.*\.jsonl$/i.test(f))
    if (!files.length) return { ok: false, reason: 'no-dropped-file' }
    let newest = 0
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(dir, f))
        if (st.mtimeMs > newest) newest = st.mtimeMs
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/periodic.mjs", e) }
    }
    if (!newest) return { ok: false, reason: 'stat-failed' }
    const idleMin = Math.floor((now - newest) / 60000)
    return { ok: true, idleMin, active: idleMin <= quietMin, reason: '' }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/** 只算一次：返回报告 + 该推的条目 */
export function runOnce(opts = {}) {
  const cfg = { ...PERIODIC_DEFAULTS, ...opts }
  const now = Number(opts.now) || Date.now()
  const report = { at: new Date(now).toISOString(), items: [], alerts: [], errors: [] }

  try {
    // 先看真裁没裁：dropped-*.jsonl 最近有没有长
    const drop = scanDropped(cfg.droppedDir, cfg.droppedQuietMin || 60, now)
    const slim = scanSlimLog(cfg.slimLog)
    if (drop.ok) {
      report.items.push(drop.active ? `剔除归档：${drop.idleMin} 分钟前还在裁` : `剔除归档：已经 ${drop.idleMin} 分钟没动`)
      if (!drop.active) report.alerts.push(`剔除归档 ${drop.idleMin} 分钟没长，可能停了`)
    } else if (slim.ok && slim.counts.length) {
      const zero = slim.counts.filter((c) => c === 0).length
      report.items.push(`归档最近 ${slim.counts.length} 轮：${slim.counts.join('/')}`)
      if (zero >= cfg.zeroArchiveStreak) {
        report.alerts.push(`剔除归档连续 ${zero} 轮都是 0 条，等于没在裁`)
      } else {
        report.items.push(`剔除归档：最近几轮有裁`)
      }
    } else {
      report.errors.push(`归档日志和 dropped 文件都读不到：${drop.reason}/${slim.reason}`)
    }
  } catch (e) {
    report.errors.push(`slim 检查出错：${e && e.message}`)
  }

  try {
    const tg = scanToolGroups(cfg.toolGateStats, cfg.idleGroupDays, now)
    if (tg.ok) {
      report.items.push(`工具组闲置 ${tg.idle.length} 个`)
      for (const g of tg.idle.slice(0, 3)) {
        report.alerts.push(`工具组「${g.name}」开着但${g.why}${g.days ? `（${g.days} 天）` : ''}`)
      }
    } else {
      report.errors.push(`工具组统计读不到：${tg.reason}`)
    }
  } catch (e) {
    report.errors.push(`工具组检查出错：${e && e.message}`)
  }

  try {
    const cx = scanContext(Number(opts.pct), Number(opts.warnPct) || 70)
    if (cx.ok) {
      report.items.push(`上下文 ${cx.pct.toFixed(1)}%`)
      if (cx.nearLimit) report.alerts.push(`上下文 ${cx.pct.toFixed(1)}%，该收尾换会话了`)
    } else {
      report.errors.push(`上下文占用读不到：${cx.reason}`)
    }
  } catch (e) {
    report.errors.push(`上下文检查出错：${e && e.message}`)
  }

  // 小补：每小时把新会话切进当日页 + 刷新检索索引（纯本地，不花 token）
  try {
    const mt = opts.memTick
    if (mt && mt.enabled && mt.script && fs.existsSync(mt.script)) {
      const last = Number(mt.lastRunMs || 0)
      const every = Math.max(10, Number(mt.everyMin) || 60) * 60000
      if (now - last >= every) {
        const r = spawnSync(process.execPath, [mt.script, '--quiet'], {
          cwd: path.dirname(mt.script),
          encoding: 'utf8',
          timeout: 180000,
        })
        if (r.status === 0) report.items.push('记忆切页+索引：已跑')
        else report.errors.push(`记忆切页失败：${(r.stderr || '').slice(-200) || r.status}`)
        report.memTickAt = now
      }
    }
  } catch (e) {
    report.errors.push(`记忆切页出错：${e && e.message}`)
  }

  return report
}

export function formatReport(report) {
  if (!report) return '没有报告'
  const head = `体检 ${report.items.join('｜') || '（空）'}`
  if (!report.alerts.length) return `${head}，没有要报的`
  return `${head}；要报：${report.alerts.join('；')}`
}

/**
 * 挂上定时器：每 intervalMs 跑一次，有 alerts 就通过 notify 服务推一句。
 * 同一天同一类（按 alert 前缀）只推一次。
 */
export function installPeriodic(ctx, opts = {}) {
  const cfg = { ...PERIODIC_DEFAULTS, ...opts }
  const log = (msg) => {
    try {
      if (cfg.logFile) fs.appendFileSync(cfg.logFile, `${new Date().toISOString()} ${msg}\n`, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/ctx-alert/periodic.mjs", e) }
  }
  const pushed = new Map()
  let lastReport = null
  let memTickLast = 0
  let timer = null
  let stopped = false

  const tick = () => {
    if (stopped) return lastReport
    try {
      const hour = new Date().getHours()
      if (inQuietHours(hour, cfg.quietHours)) return lastReport
      const pct = typeof cfg.getPct === 'function' ? cfg.getPct() : NaN
      const mt = cfg.memTick
        ? { ...cfg.memTick, lastRunMs: memTickLast || Number(cfg.memTick.lastRunMs) || 0 }
        : null
      const report = runOnce({ ...cfg, pct, now: Date.now(), memTick: mt })
      if (report && report.memTickAt) {
        memTickLast = report.memTickAt
        delete report.memTickAt
      }
      lastReport = report
      const day = new Date().toDateString()
      const fresh = report.alerts.filter((a) => {
        const key = `${day}|${a.slice(0, 12)}`
        if (pushed.has(key)) return false
        pushed.set(key, true)
        return true
      })
      if (fresh.length) {
        const text = `【定期体检】${fresh.join('；')}`
        log(`report: ${text}`)
        // 默认只写日志，不往 master 手机推（2026-11-30 教训：体检结论一天能推好几条）；
        // 要推就把 cfg.push 设成 true。
        if (cfg.push === true) {
          try {
            const push = typeof cfg.notify === 'function' ? cfg.notify : null
            if (push) push(text)
            else {
              const svc = ctx?.get ? ctx.get('notify') : null
              if (svc && typeof svc.push === 'function') void svc.push({ text })
              else log(`没找到 notify 服务，只记日志：${text}`)
            }
          } catch (e) {
            log(`推送失败：${e && e.message}`)
          }
        }
      }
      return report
    } catch (e) {
      log(`体检出错：${e && e.message}`)
      return lastReport
    }
  }

  timer = setInterval(tick, Math.max(60_000, Number(cfg.intervalMs) || PERIODIC_DEFAULTS.intervalMs))
  if (timer && typeof timer.unref === 'function') timer.unref()
  // 启动 90 秒后先跑一次，别等到半小时
  const boot = setTimeout(tick, 90_000)
  if (boot && typeof boot.unref === 'function') boot.unref()

  return {
    runOnce: tick,
    lastReport: () => lastReport,
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
    },
    health() {
      return {
        ok: true,
        intervalMs: cfg.intervalMs,
        lastReportAt: lastReport?.at || null,
        lastAlerts: lastReport?.alerts?.length || 0,
        errors: lastReport?.errors || [],
      }
    },
  }
}
