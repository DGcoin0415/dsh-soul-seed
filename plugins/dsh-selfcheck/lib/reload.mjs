// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 插件加载状态：文件最新 mtime vs 注入心跳（2026-12-04 master 定）
// 用途：说「要重载/重启才生效」之前先问这里；全部「已加载」就不许再提重载。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// 2026-12-10 修（体检报告第 6 条读取侧）：心跳每进程各写 injections.<pid>.json，
// 只读旧的单文件 injections.json 会读不到新进程写的，误报「插件没注入」。
// 统一走 _shared 的 readHeartbeat()，它会把旧单文件 + 所有进程文件合并。
import { readHeartbeat } from '../../_shared/inject-heartbeat.mjs'

const HOME = os.homedir()
const PLUGINS = path.join(HOME, '.dsh', 'plugins')
const SKIP = /\.bak|node_modules|\.git|[\\/]tmp-|\.log$|\.map$/
const GRACE_MS = 5 * 1000
// 进程启动时间：插件代码是进程起来时加载的，改在这之后就是「需重载」。
// 心跳有 30 秒节流，拿它当基准会把「刚改的」误判成「已加载」。
function processStartedAt() {
  try {
    return Date.now() - Number(process.uptime() || 0) * 1000
  } catch {
    return 0
  }
}

function newestMtime(dir) {
  let newest = 0
  const walk = (d) => {
    let entries = []
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (SKIP.test(p)) continue
      if (e.isDirectory()) walk(p)
      else {
        try {
          const t = fs.statSync(p).mtimeMs
          if (t > newest) newest = t
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/reload.mjs", e) }
      }
    }
  }
  walk(dir)
  return newest
}

function readHeartbeats() {
  try {
    return readHeartbeat().plugins || {}
  } catch {
    return {}
  }
}

function fmt(t) {
  if (!t) return '—'
  const d = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 查一个或全部插件：state = loaded | needs-reload | not-loaded */
export function checkLoaded(name) {
  const hb = readHeartbeats()
  const wanted = String(name || '').trim()
  const names = wanted
    ? [wanted.startsWith('dsh-') ? wanted : `dsh-${wanted}`]
    : fs
        .readdirSync(PLUGINS, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name.startsWith('dsh-') && !SKIP.test(e.name))
        .map((e) => e.name)
  const rows = []
  const started = processStartedAt()
  for (const plugin of names) {
    const dir = path.join(PLUGINS, plugin)
    if (!fs.existsSync(dir)) {
      rows.push({ plugin, state: 'not-loaded', note: '目录不存在' })
      continue
    }
    const mtime = newestMtime(dir)
    const key = plugin.replace(/^dsh-/, '')
    const beats = Object.entries(hb)
      .filter(([k]) => k === key || k.startsWith(`${key}:`))
      .map(([, v]) => Date.parse(v.at || 0))
    const beat = beats.length ? Math.max(...beats) : 0
    if (!beat) {
      // 不挂 prompt 的插件没有心跳：按进程启动时间判；判不了就 unknown
      if (!started) rows.push({ plugin, state: 'not-loaded', fileAt: mtime, beatAt: 0, note: '没有心跳，也拿不到启动时间' })
      else if (mtime > started + GRACE_MS) rows.push({ plugin, state: 'needs-reload', fileAt: mtime, beatAt: 0, note: '无心跳，文件比启动新' })
      else rows.push({ plugin, state: 'loaded', fileAt: mtime, beatAt: 0, note: '无心跳，按启动时间判断' })
    } else if (mtime > started + GRACE_MS && started > 0) {
      rows.push({ plugin, state: 'needs-reload', fileAt: mtime, beatAt: beat, note: '文件比进程启动新' })
    } else {
      rows.push({ plugin, state: 'loaded', fileAt: mtime, beatAt: beat })
    }
  }
  return rows
}

export function formatLoaded(rows) {
  const label = { loaded: '已加载', 'needs-reload': '需重载', 'not-loaded': '未加载' }
  const lines = rows.map((r) => {
    const pad = ' '.repeat(Math.max(0, 26 - r.plugin.length))
    const t = r.note ? r.note : `心跳 ${fmt(r.beatAt)}，文件最新 ${fmt(r.fileAt)}`
    return `${r.state === 'loaded' ? '✓' : r.state === 'needs-reload' ? '!' : '✗'} ${r.plugin}${pad}${label[r.state]}（${t}）`
  })
  const bad = rows.filter((r) => r.state !== 'loaded').length
  lines.push('')
  lines.push(bad ? '→ 有「需重载/未加载」的：说「要重载才生效」是成立的。' : '→ 全部已加载：不许再说「要重载才生效」。')
  return lines.join('\n')
}
