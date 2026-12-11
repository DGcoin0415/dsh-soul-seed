// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * lib/memguard.mjs —— 记忆页守卫生（2026-11-30 master 定）
 *
 * 职责三件，都只在本地做、不动内容语义：
 *   1) 体积体检：shared/*.md 逐页量大小，超过 warnBytes 就在日志里点名
 *   2) 大日志按月切档：LOGS 里的文件超过 rotateBytes，就把它整份并进
 *      <archiveDir>/<名字>-YYYYMM.md，原文件只保留最后 keepLines 行 + 一行指向归档
 *   3) 出口 health()，给插件自检用
 *
 * 为什么不做「自动合并页」：这些页是代码在写（现在/任务/交接/实时…），
 * 换写入目标要先改代码，等文件不占用时再做；这一步只保证体积不会再涨爆。
 */
import fs from 'node:fs'
import path from 'node:path'

export const MEMGUARD_DEFAULTS = {
  enabled: true,
  /** 多久查一次（毫秒）；2026-12-05 master 定：体检不急，放半夜——默认一天一次 */
  intervalMs: 24 * 60 * 60 * 1000,
  /** 单个页超过多少字节要喊一声 */
  warnBytes: 120 * 1024,
  /** 日志文件超过多少字节就切档 */
  rotateBytes: 200 * 1024,
  /** 切档后原文件保留最后多少行 */
  keepLines: 400,
  /** 当成「日志」的文件名（只切档，不当页读） */
  logs: ['折叠.md', '工具变更.md', '出图记录.md', '翻叶.md', '跨会话.md'],
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}`
}

function tailLines(text, keep) {
  const lines = String(text).split(/\r?\n/)
  if (lines.length <= keep) return text
  return lines.slice(-keep).join('\n')
}

function bytes(p) {
  try { return fs.statSync(p).size } catch { return 0 }
}

/**
 * 跑一遍体检 + 切档。
 * @returns {{scanned:number, big:Array<{name:string,bytes:number}>, rotated:Array<{name:string,to:string,bytes:number}>, errors:string[]}}
 */
export function runOnce(sharedDir, cfg = {}) {
  const c = { ...MEMGUARD_DEFAULTS, ...cfg }
  const archiveDir = c.archiveDir || path.join(sharedDir, '归档')
  const out = { scanned: 0, big: [], rotated: [], errors: [] }
  let entries = []
  try {
    entries = fs.readdirSync(sharedDir, { withFileTypes: true })
  } catch (error) {
    out.errors.push(`read shared fail: ${error?.message || error}`)
    return out
  }
  for (const e of entries) {
    try {
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue
      out.scanned += 1
      const full = path.join(sharedDir, e.name)
      const size = bytes(full)
      const isLog = c.logs.includes(e.name)
      if (size > c.warnBytes && !isLog) out.big.push({ name: e.name, bytes: size })
      if (!isLog || size <= c.rotateBytes) continue

      // 切档：整份并进归档，原文件留尾巴和指针
      fs.mkdirSync(archiveDir, { recursive: true })
      const to = path.join(archiveDir, `${path.basename(e.name, '.md')}-${stamp()}.md`)
      const text = fs.readFileSync(full, 'utf8')
      const header = `\n\n<!-- 切档自 shared/${e.name} @ ${new Date().toISOString()}，原 ${size} 字节 -->\n`
      fs.appendFileSync(to, header + text, 'utf8')
      const keep = tailLines(text, c.keepLines)
      const head = `# ${path.basename(e.name, '.md')}（日志，自动切档）\n\n> 旧内容已并进 \`${path.relative(sharedDir, to)}\`（${stamp()} 这档）。这里只留最近 ${c.keepLines} 行。\n\n`
      const tmp = `${full}.tmp`
      fs.writeFileSync(tmp, head + keep, 'utf8')
      fs.renameSync(tmp, full)
      out.rotated.push({ name: e.name, to, bytes: size })
    } catch (error) {
      out.errors.push(`${e.name}: ${error?.message || error}`)
    }
  }
  return out
}

export function formatReport(r) {
  const parts = [`扫了 ${r.scanned} 页`]
  if (r.big.length) parts.push('偏大：' + r.big.map((b) => `${b.name} ${Math.round(b.bytes / 1024)}KB`).join('、'))
  if (r.rotated.length) parts.push('切档：' + r.rotated.map((x) => `${x.name}→${path.basename(x.to)}`).join('、'))
  if (r.errors.length) parts.push('出错：' + r.errors.slice(0, 3).join('；'))
  if (parts.length === 1) parts.push('没有异常')
  return parts.join(' · ')
}

/**
 * 挂到插件里：定时跑 runOnce，日志写 state/memguard.log。
 * 全程 try/catch，出错只记日志，绝不把插件带崩。
 */
export function installMemGuard(ctx, cfg = {}) {
  const sharedDir = cfg.sharedDir || cfg.workspace || ''
  const state = { lastRunAt: 0, lastReport: '', errors: 0 }
  const logFile = cfg.logFile || (cfg.archiveDir ? path.join(cfg.archiveDir, 'memguard.log') : '')

  const log = (line) => {
    if (!logFile) return
    try { fs.appendFileSync(logFile, `${new Date().toISOString()} [memguard] ${line}\n`, 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/memguard.mjs", e) }
  }

  const tick = () => {
    try {
      if (!sharedDir || !fs.existsSync(sharedDir)) return
      const r = runOnce(sharedDir, cfg)
      state.lastRunAt = Date.now()
      state.lastReport = formatReport(r)
      if (r.rotated.length || r.big.length || r.errors.length) log(state.lastReport)
    } catch (error) {
      state.errors += 1
      log(`跑挂了：${error?.message || error}`)
    }
  }

  let timer = null
  // 2026-12-05 master 定：体检不自己挂定时器——统一由夜间管道（memory-index 的 night-job 第 6 步）
  // 在 03:00 排队调 runOnce；只有显式 cfg.selfSchedule === true 才自己按 03:00 挂一份备用。
  if (cfg.selfSchedule === true) {
    try {
      const atHour = Math.min(23, Math.max(0, Number(cfg.nightHour) || 3))
      const atMin = Math.min(59, Math.max(0, Number(cfg.nightMinute) || 0))
      const check = () => {
        try {
          const d = new Date(Date.now() + 8 * 3600_000)
          if (d.getUTCHours() !== atHour || d.getUTCMinutes() !== atMin) return
          const day = d.toISOString().slice(0, 10)
          if (state.nightDay === day) return
          state.nightDay = day
          tick()
        } catch { /* 到点判断出错不影响 */ }
      }
      timer = setInterval(check, 60_000)
      if (timer && typeof timer.unref === 'function') timer.unref()
    } catch (error) {
      log(`定时器没挂上：${error?.message || error}`)
    }
  }

  return {
    tick,
    stop: () => { try { if (timer) clearInterval(timer) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/memguard.mjs", e) } },
    health: () => ({ ok: state.errors === 0, lastRunAt: state.lastRunAt, lastReport: state.lastReport, errors: state.errors }),
  }
}
