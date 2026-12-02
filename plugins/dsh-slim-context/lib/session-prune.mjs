// 老会话归档：超过 N 天没动的会话目录，挪进 sessions-archive/<日期>/，侧栏只留最近几天。
// 2026-12-02 master 定：这边只显示三天，到点自动挪；挪之前写清单，随时能放回来。
import fs from 'node:fs'
import path from 'node:path'

const DAY = 24 * 3600 * 1000
const RECENT_GUARD = 3600 * 1000 // 最近 1 小时内动过的绝不挪，避免动到正在写的会话

function dayKey(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

/**
 * 扫一遍会话根目录，把超过 days 天的会话目录挪进归档。
 * 纯文件搬动，不改内容；每次写一份 manifest 方便回滚。
 */
export function pruneOldSessions(config = {}, deps = {}) {
  const log = deps.log || (() => {})
  const sessionsRoot = config.sessionsRoot || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions')
  const archiveRoot = config.sessionArchiveRoot || path.join(path.dirname(sessionsRoot), 'sessions-archive')
  const days = Number(config.pruneDays) > 0 ? Number(config.pruneDays) : 3
  const now = deps.now || Date.now()
  const cutoff = now - days * DAY
  const result = { moved: 0, mb: 0, skipped: 0, byDate: {} }
  let projects = []
  try {
    projects = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory())
  } catch (error) {
    log(`读不到会话目录，跳过：${error?.message ?? error}`)
    return result
  }
  for (const proj of projects) {
    const projDir = path.join(sessionsRoot, proj.name)
    let sessions = []
    try {
      sessions = fs.readdirSync(projDir, { withFileTypes: true }).filter((d) => d.isDirectory())
    } catch {
      continue
    }
    for (const sess of sessions) {
      const sessDir = path.join(projDir, sess.name)
      let st = null
      try {
        st = fs.statSync(sessDir)
      } catch {
        continue
      }
      if (now - st.mtimeMs < RECENT_GUARD) { result.skipped += 1; continue }
      if (st.mtimeMs >= cutoff) continue
      const key = dayKey(st.mtimeMs)
      const destDir = path.join(archiveRoot, key, proj.name)
      try {
        fs.mkdirSync(destDir, { recursive: true })
        let size = 0
        try {
          for (const f of fs.readdirSync(sessDir, { withFileTypes: true })) {
            if (f.isFile()) size += fs.statSync(path.join(sessDir, f.name)).size
          }
        } catch { /* 大小算不出就算了，不影响挪 */ }
        fs.renameSync(sessDir, path.join(destDir, sess.name))
        result.moved += 1
        result.mb += size / 1048576
        result.byDate[key] = (result.byDate[key] || 0) + 1
        log(`挪走 ${key} 的会话 ${sess.name.slice(0, 12)}（${(size / 1048576).toFixed(1)} MB）`)
      } catch (error) {
        log(`挪 ${sess.name.slice(0, 12)} 失败：${error?.message ?? error}`)
      }
    }
  }
  if (result.moved > 0) {
    try {
      const manifest = path.join(archiveRoot, `${dayKey(now)}-manifest.json`)
      fs.writeFileSync(manifest, JSON.stringify({ at: new Date(now).toISOString(), days, moved: result.moved, byDate: result.byDate, mb: Number(result.mb.toFixed(1)) }, null, 2), 'utf8')
    } catch (error) {
      log(`写清单失败：${error?.message ?? error}`)
    }
  }
  return result
}

export function installSessionPrune(ctx = {}, config = {}, deps = {}) {
  const log = (m) => { try { ctx.logger?.info?.(`[slim-context] ${m}`) } catch { /* 日志失败不算错 */ } }
  let lastRun = 0
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      // 一天最多检查一次，别每轮都扫盘
      if (Date.now() - lastRun > DAY) {
        lastRun = Date.now()
        const r = pruneOldSessions(config, { ...deps, log })
        if (r.moved > 0) log(`老会话归档：挪走 ${r.moved} 个、${r.mb.toFixed(1)} MB`)
      }
    } catch (error) {
      log(`会话归档出错，跳过：${error?.message ?? error}`)
    }
    return next()
  })
  return { pruneOldSessions }
}
