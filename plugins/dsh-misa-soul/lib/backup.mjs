// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 灵魂备份：每天 03:30 把 ~/.dsh/im 压到 D:\AI\soul-backup，只留最新 7 份。
//
// 2026-11-29 master 定：从「定时任务起新会话让 agent 跑脚本」改成插件内计时器——
// DSH 只要活着就自己跑，不开会话、不花 token。
// 压包本身还是工作区里的 backup-soul.ps1，插件只负责「什么时候跑」；
// 状态写 ~/.dsh/misa-soul/backup-state.json，同一天成功过就跳过（重启不重复备份）；
// 开关和时刻写 ~/.dsh/misa-soul/backup.json {"enabled":true,"hour":3,"minute":30}。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { atomicWrite } from './atomic.mjs'
import { soulDir } from './soul.mjs'

const DEFAULT_HOUR = 3
const DEFAULT_MINUTE = 30
const RUN_TIMEOUT = 30 * 60 * 1000
const OUT_DIR = 'D:\\AI\\soul-backup'

/** 状态和开关放这儿：~/.dsh/misa-soul/。 */
export function backupHome() {
  return path.join(os.homedir(), '.dsh', 'misa-soul')
}

/** 压包脚本认工作区里的 backup-soul.ps1；写死的老路径优先，跟根页写的对得上。 */
export function backupScript() {
  const cands = [path.join(os.homedir(), '.dsh', 'im', 'backup-soul.ps1'), path.join(soulDir(), 'backup-soul.ps1')]
  return cands.find((p) => fs.existsSync(p)) || cands[0]
}

const pad = (n) => String(n).padStart(2, '0')
const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`

/** 开关文件没有就写一份默认的，坏掉的按默认跑。 */
export function ensureBackupConfig(home = backupHome()) {
  const file = path.join(home, 'backup.json')
  if (fs.existsSync(file)) return file
  try {
    fs.mkdirSync(home, { recursive: true })
    atomicWrite(file, { enabled: true, hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/backup.mjs", e) }
  return file
}

export function readBackupConfig(home = backupHome()) {
  const cfg = { enabled: true, hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE }
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'backup.json'), 'utf8'))
    if (raw && typeof raw === 'object') {
      if (typeof raw.enabled === 'boolean') cfg.enabled = raw.enabled
      const h = Number(raw.hour)
      const m = Number(raw.minute)
      if (Number.isInteger(h) && h >= 0 && h <= 23) cfg.hour = h
      if (Number.isInteger(m) && m >= 0 && m <= 59) cfg.minute = m
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/backup.mjs", e) }
  return cfg
}

export function readBackupState(home = backupHome()) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'backup-state.json'), 'utf8'))
    if (raw && typeof raw === 'object') return raw
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/backup.mjs", e) }
  return {}
}

function writeBackupState(home, value) {
  try {
    fs.mkdirSync(home, { recursive: true })
    atomicWrite(path.join(home, 'backup-state.json'), value)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/backup.mjs", e) }
}

/**
 * day 这一天的备份成功过没有：状态里 lastDay 记的是「跑的是哪天的那个 03:30」，
 * 老状态只有 lastRun（'YYYY-MM-DD HH:mm'）时拿日期的前半截兜底。
 */
export function okOn(day, state) {
  if (!state || state.ok !== true) return false
  const key = stamp(day).slice(0, 10)
  const done = String(state.lastDay || state.lastRun || '').slice(0, 10)
  // 状态里记的是最近一次成功覆盖的那个点；比 key 晚的（改过时刻跑过）也算这一天覆盖过，
  // 不然改完 hour/minute 重启会白再跑一次。
  return done.length === 10 && done >= key
}

/** 最近一个该跑的时间点（今天这个点过了就是今天，没过就是昨天）。 */
export function latestBackupBoundary(hour = DEFAULT_HOUR, minute = DEFAULT_MINUTE, now = Date.now()) {
  const d = new Date(now)
  d.setHours(hour, minute, 0, 0)
  if (d.getTime() > now) d.setDate(d.getDate() - 1)
  return d.getTime()
}

/** 下一个该跑的时间点。 */
export function nextBackupBoundary(hour = DEFAULT_HOUR, minute = DEFAULT_MINUTE, now = Date.now()) {
  const d = new Date(now)
  d.setHours(hour, minute, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** 跑完去目录里找刚出的那份包：脚本把名字打在日志里，但 stdio 是 ignore，抓不到输出。 */
function newestArchive(sinceMs) {
  try {
    return (
      fs
        .readdirSync(OUT_DIR)
        .filter((f) => /^soul-.+\.zip$/i.test(f))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(OUT_DIR, f)).mtimeMs }))
        .filter((f) => f.mtime >= sinceMs)
        .sort((a, b) => b.mtime - a.mtime)[0]?.name ?? null
    )
  } catch {
    return null
  }
}

/**
 * 跑一次压包：spawn PowerShell，stdio 全 ignore（沙箱里 pipe 会 EPERM），
 * 不抛异常，失败只回结果。
 */
export function runBackup({ script = backupScript(), log = () => {} } = {}) {
  return new Promise((resolve) => {
    if (!fs.existsSync(script)) {
      log('灵魂备份跳过：脚本找不到 ' + script)
      resolve({ ok: false, archive: null, code: null, error: 'script-missing' })
      return
    }
    const started = Date.now()
    let child
    try {
      child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } catch (e) {
      log('灵魂备份起不来：' + (e?.message ?? e))
      resolve({ ok: false, archive: null, code: null, error: e?.message ?? String(e) })
      return
    }

    let settled = false
    let guard = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (guard) clearTimeout(guard)
      resolve(result)
    }

    guard = setTimeout(() => {
      try {
        child.kill()
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/backup.mjs", e) }
      log(`灵魂备份超时（${Math.round(RUN_TIMEOUT / 60000)} 分钟），已掐掉`)
      finish({ ok: false, archive: null, code: null, error: 'timeout' })
    }, RUN_TIMEOUT)
    if (typeof guard.unref === 'function') guard.unref()

    child.on('error', (e) => {
      log('灵魂备份起不来：' + (e?.message ?? e))
      finish({ ok: false, archive: null, code: null, error: e?.message ?? String(e) })
    })
    child.on('exit', (code) => {
      const archive = code === 0 ? newestArchive(started - 5000) : null
      finish({ ok: code === 0, archive, code, error: code === 0 ? null : `exit=${code}` })
    })
  })
}

/**
 * 起每日备份计时器：到点跑一次，跑完排下一天；插件重启时最近那个点没成功过就补跑一次。
 * enabled=false 就什么都不挂。
 * @param {{home?:string, config?:{enabled:boolean,hour:number,minute:number}, log?:(s:string)=>void, onError?:(e:unknown)=>void}} opts
 */
export function startDailyBackup({ home = backupHome(), config, log = () => {}, onError = () => {} } = {}) {
  ensureBackupConfig(home)
  const cfg = config ?? readBackupConfig(home)
  let timer = null
  let stopped = false
  let running = false

  if (!cfg.enabled) {
    log('灵魂备份：开关关着（backup.json 里 enabled=false），不挂计时器')
    return { enabled: false, hour: cfg.hour, minute: cfg.minute, nextAt: 0, stop() {} }
  }

  const dueDay = () => new Date(latestBackupBoundary(cfg.hour, cfg.minute))

  const run = async (why) => {
    if (running || stopped) return
    const st = readBackupState(home)
    if (okOn(dueDay(), st)) {
      log(`灵魂备份这天的已经成功过（${st.lastRun}），跳过`)
      return
    }
    running = true
    log(`灵魂备份开始（${why}）`)
    try {
      const r = await runBackup({ log })
      const boundaryDay = stamp(dueDay()).slice(0, 10)
      writeBackupState(home, { lastRun: stamp(), lastDay: boundaryDay, ok: r.ok, archive: r.archive ?? null })
      log(r.ok ? `灵魂备份完成 ${r.archive ?? ''}`.trim() : `灵魂备份失败 ${r.error ?? ''}`.trim())
    } catch (e) {
      onError(e)
    } finally {
      running = false
    }
  }

  const arm = () => {
    if (stopped) return
    const ms = Math.max(60_000, nextBackupBoundary(cfg.hour, cfg.minute) - Date.now())
    timer = setTimeout(async () => {
      await run('到点')
      arm()
    }, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  // 开机补跑：最近那个时间点过了、那天又没成功过，说明那会儿 DSH 不在
  if (!okOn(dueDay(), readBackupState(home))) run(`补跑，错过 ${stamp(dueDay())}`)
  arm()

  return {
    enabled: true,
    hour: cfg.hour,
    minute: cfg.minute,
    nextAt: nextBackupBoundary(cfg.hour, cfg.minute),
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
