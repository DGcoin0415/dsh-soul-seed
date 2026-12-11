// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 启动（翻身）自检：DSH 起来后过一会儿跑一次，把翻身相关的关键项验一遍，
// 写 boot-report.md，再推一条短结论。任何出错只写日志，绝不往上抛。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { appendLine, writeAtomic } from './atomic.mjs'
import { readConfig } from './config.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
export const SELFCHECK_VERSION = '1.0.0'

/** 启动自检要验的自家插件（profile node_modules 下的目录名） */
export const OWN_PLUGINS = [
  'dsh-misa-soul',
  'dsh-speak',
  'dsh-slim-context',
  'dsh-tool-gate',
  'dsh-yuyu-world',
  'dsh-agent-watch',
  'dsh-selfcheck',
  'dsh-ctx-alert',
  'dsh-notify',
]

const FANSEN_LOG = path.join(os.homedir(), '.dsh', 'im', 'fanshen-boot.log')
const SLIM_LOG = path.join(os.homedir(), '.dsh', 'slim-context', 'slim-context.log')
const TOOL_STATS = path.join(os.homedir(), '.dsh', 'im', 'tool-gate-stats.json')
const HANDOFF = path.join(os.homedir(), '.dsh', 'im', 'shared', '交接.md')
const BOM_CHECK = path.join(os.homedir(), '.dsh', 'im', 'bom-check.mjs')
const BOM_RUN_LOG = path.join(os.homedir(), '.dsh', 'selfcheck', 'run-bom.log')
const PROFILE_NM = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules')
const PROFILE_DIR = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')

/** 从 profile 的 bundles 自动读出该查的自研插件；读不到退回固定名单（2026-12-01 报告 M4） */
export function readBundlePlugins() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROFILE_DIR, 'package.json'), 'utf8'))
    const list = pkg?.dsh?.profile?.bundles
    if (!Array.isArray(list)) return OWN_PLUGINS
    const names = list.filter((n) => typeof n === 'string' && /^dsh-/.test(n) && !n.startsWith('@'))
    return names.length ? names : OWN_PLUGINS
  } catch {
    return OWN_PLUGINS
  }
}

function clamp(n, lo, hi, dft) {
  const x = Number(n)
  if (!Number.isFinite(x)) return dft
  return Math.min(hi, Math.max(lo, Math.round(x)))
}

function fmt(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 取文件尾部若干行；读不到返回 [] */
function tail(file, n = 3) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim())
    return lines.slice(-n)
  } catch {
    return []
  }
}

// ── 各项检查：都返回 { ok, text }；单条出错也只算失败项，不炸整轮 ──────────

function checkFanshen() {
  let lines
  try {
    lines = fs.readFileSync(FANSEN_LOG, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  } catch {
    return { ok: false, text: '读不到 fanshen-boot.log' }
  }
  const last = (lines[lines.length - 1] || '').trim()
  if (!last) return { ok: false, text: 'fanshen-boot.log 是空的' }

  const m = last.match(/(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)/)
  const when = m ? new Date(m[1].replace(' ', 'T')) : null
  if (!when || Number.isNaN(when.getTime())) {
    return { ok: false, text: '最后一条没有可识别的时间：' + last.slice(0, 120) }
  }
  const ageMin = (Date.now() - when.getTime()) / 60000
  const name = m ? fmt(when.getTime()) : fmt(Date.now())
  // 未来时间（时钟偏差）按刚翻过算
  if (ageMin < -5) return { ok: true, text: `上次翻身 ${name}（时钟偏差，按刚翻身算）` }
  if (ageMin <= 10) return { ok: true, text: `上次翻身 ${name}（${Math.max(0, Math.round(ageMin))} 分钟前）` }
  return { ok: false, text: `上次翻身 ${name}（${Math.round(ageMin / 60)} 小时前，不像刚翻过；可能 master 手动重启了，没走 fanshen.ps1）` }
}

function checkPermission(dir) {
  let resultOk = false
  let resultText = ''
  try {
    const mode = String(process.env.DSH_PERMISSION_MODE || '').trim()
    const modeOk = mode === 'danger-full-access'
    if (!mode) resultText = '环境变量 DSH_PERMISSION_MODE 没设'
    else if (modeOk) resultText = 'danger-full-access'
    else resultText = '模式是 ' + mode + '（应为 danger-full-access）'

    const probe = path.join(dir, '.write-probe-' + process.pid + '-' + Date.now() + '.tmp')
    let wrote = false
    try {
      fs.writeFileSync(probe, 'probe ' + new Date().toISOString(), 'utf8')
      wrote = fs.readFileSync(probe, 'utf8').includes('probe')
    } finally {
      try { fs.unlinkSync(probe) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
    }
    const writeOk = wrote
    if (!writeOk) resultText += '；写文件实测失败'
    else if (modeOk) resultText += '；写文件实测通过'
    else resultText += '；写文件实测通过'
    resultOk = modeOk && writeOk
  } catch (err) {
    resultOk = false
    resultText = '权限检查出错：' + (err && err.message ? err.message : err)
  }
  return { ok: resultOk, text: resultText }
}

export function checkPluginsForTest(plugins) { return checkPlugins(plugins) }

function checkPlugins(plugins) {
  const missing = []
  const loaded = []
  for (const name of plugins) {
    // 一律 statSync（跟穿 junction / symlink）；lstat 看到的是链接本身，会被误判成「不是目录」。
    let st = null
    try { st = fs.statSync(path.join(PROFILE_NM, name)) } catch { st = null }
    if (!st || !st.isDirectory()) {
      missing.push(name)
      continue
    }
    try {
      const pkg = path.join(PROFILE_NM, name, 'package.json')
      JSON.parse(fs.readFileSync(pkg, 'utf8'))
      loaded.push(name)
    } catch {
      missing.push(name)
    }
  }
  if (missing.length === 0) return { ok: true, text: `${loaded.length}/${plugins.length} 个都在` }
  return { ok: false, text: `缺 ${missing.length} 个：${missing.join('、')}` }
}

function checkSlimArchive() {
  // 2026-12-01 master 定：别只看日志里那条「工具批次 → 归档 0 条」（那条常没活干，会一直报 0），
  // 改成看实际产出——今天的 dropped-*.jsonl 有没有内容、folds/ 里有没有新折叠。
  const ARCH = path.join(os.homedir(), '.dsh', 'slim-context')
  const dayKey = (() => {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
  })()
  const out = []
  let todayKB = 0
  try {
    const f = path.join(ARCH, `dropped-${dayKey}.jsonl`)
    if (fs.existsSync(f)) todayKB = Math.round(fs.statSync(f).size / 1024)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
  if (todayKB > 0) out.push(`今天归档 ${todayKB} KB`)

  let foldCount = 0
  let lastFoldAt = 0
  try {
    // folds/<日期>/fold-*.raw.md 是按天分目录的，得递归找
    const walk = (dir) => {
      for (const n of fs.readdirSync(dir)) {
        const full = path.join(dir, n)
        const st = fs.statSync(full)
        if (st.isDirectory()) walk(full)
        else if (/\.raw\.md$/i.test(n)) {
          foldCount += 1
          if (st.mtimeMs > lastFoldAt) lastFoldAt = st.mtimeMs
        }
      }
    }
    walk(path.join(ARCH, 'folds'))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
  if (foldCount > 0) {
    const hours = Math.round((Date.now() - lastFoldAt) / 3_600_000)
    out.push(`折叠 ${foldCount} 组（最近 ${hours} 小时前）`)
  }

  if (out.length) return { ok: true, text: out.join('；') }

  // 今天还没产出，退回看日志：只要有任一条「腾出 N 字」且 N>0 也算在干活
  const lines = tail(SLIM_LOG, 8)
  if (lines.length === 0) return { ok: false, text: '读不到 slim-context.log，也没有归档产出' }
  let best = 0
  for (const s of lines) {
    const m = s.match(/腾出\s*(?:约)?\s*(\d+)\s*字/)
    if (m) best = Math.max(best, Number(m[1]))
  }
  if (best > 0) return { ok: true, text: `日志最近腾出 ${best} 字（今天还没有新归档文件）` }
  return { ok: false, text: '今天既没有 dropped 文件也没有折叠，日志里腾出也是 0 字' }
}

function checkToolStats() {
  try {
    const st = fs.statSync(TOOL_STATS)
    if (!st.isFile()) return { ok: false, text: 'tool-gate-stats.json 不是文件' }
  } catch {
    return { ok: false, text: 'tool-gate-stats.json 不存在' }
  }
  try {
    const raw = JSON.parse(fs.readFileSync(TOOL_STATS, 'utf8'))
    let groups = 0
    let total = null
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const v of Object.values(raw)) {
        const n = Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0)
        if (n > 0) groups++
      }
    }
    if (!groups) return { ok: false, text: '文件在，但没有任何组有数据' }
    if (Array.isArray(raw)) total = raw.length
    return { ok: true, text: `${groups} 组有数据` + (total !== null ? `（数组 ${total} 条）` : '') }
  } catch {
    return { ok: false, text: 'tool-gate-stats.json 解析失败' }
  }
}

function checkBasics() {
  const parts = []
  let ok = true
  try {
    // Electron 当 Node 用必须显式带上这个环境变量，否则 spawn 出来的行为不是标准 node
    const res = spawnSync(process.execPath, [BOM_CHECK], {
      cwd: path.dirname(BOM_CHECK),
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    const out = ((res.stdout || '') + (res.stderr || '')).trim()
    // 完整输出落盘：报红时要能回溯到底是哪个文件（2026-12-01 报告 M5）
    try {
      const logLine = `[${new Date().toISOString()}] exit=${res.status}\n${out}\n`
      fs.appendFileSync(BOM_RUN_LOG, logLine, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
    const tailOut = out.split(/\r?\n/).filter((l) => l.trim()).slice(-1)[0] || ''
    if (res.status === 0 && !/BOM|问题|异常/.test(out)) {
      parts.push('bom 体检过')
    } else if (res.status === 0) {
      parts.push('bom 有提示：' + (tailOut || '见 bom-check 输出'))
    } else {
      ok = false
      parts.push('bom-check 退出 ' + res.status + (tailOut ? '：' + tailOut : '') + `（全文在 ${path.basename(BOM_RUN_LOG)}）`)
    }
  } catch (err) {
    ok = false
    parts.push('bom-check 跑不起来：' + (err && err.message ? err.message : err))
  }
  try {
    if (fs.existsSync(HANDOFF)) {
      const txt = fs.readFileSync(HANDOFF, 'utf8')
      if (txt.trim()) parts.push('交接.md 可读')
      else { ok = false; parts.push('交接.md 是空的') }
    } else {
      ok = false
      parts.push('交接.md 不在')
    }
  } catch {
    ok = false
    parts.push('交接.md 读不了')
  }
  return { ok, text: parts.join('；') }
}

/** 优先用 notify 插件推一条；不在就返回 false，不抛 */
async function pushViaNotify(text, log) {
  try {
    const base = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-notify')
    let dir = base
    try {
      if (!fs.existsSync(path.join(dir, 'lib', 'core.mjs'))) {
        const st = fs.lstatSync(base)
        if (st.isSymbolicLink()) dir = fs.realpathSync(base)
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
    const corePath = path.join(dir, 'lib', 'core.mjs')
    if (!fs.existsSync(corePath)) {
      log('notify 不在（' + corePath + '），只写文件')
      return false
    }
    const core = await import(pathToFileURL(corePath).href)
    // core.mjs 导出的是 createNotify()/writeInbox()，没有顶层 push；有 createNotify 就建实例再推
    let push = core.push || (core.default && core.default.push)
    if (typeof push !== 'function' && typeof core.createNotify === 'function') {
      const inst = core.createNotify({ workspace: '' })
      push = inst && typeof inst.push === 'function' ? inst.push.bind(inst) : null
    }
    if (typeof push !== 'function') {
      log('notify core.mjs 没导出 push（也没有 createNotify），只写文件')
      return false
    }
    const dry = String(process.env.DSH_SELFCHECK_BOOT_DRY || '') === '1'
    const res = await push({ source: 'selfcheck', text, dry })
    log('notify push 返回：' + JSON.stringify(res))
    return true
  } catch (err) {
    log('notify 推送失败（不影响报告）：' + (err && err.stack ? err.stack : err))
    return false
  }
}

/**
 * 跑一次启动自检。
 * @param {object} o
 * @param {string} [o.dir]   数据目录（默认 ~/.dsh/selfcheck，由调用方传入）
 * @param {{bootCheck?:object, [k:string]:any}} [o.cfg] 配置（缺省现读）
 * @param {(m:string)=>void} [o.log]
 * @param {any} [o.agents]    agents 服务（多会话下用来把结论投回最近一个会话）
 * @param {{pushFn?:Function}} [o.notify] 调试用：直接给 push 函数
 * @param {boolean} [o.force] 调试用：忽略去重标记
 */
export async function runBootCheck({ dir, cfg, log = () => {}, agents = null, notify = null, force = false } = {}) {
  const dataDir = dir || path.join(os.homedir(), '.dsh', 'selfcheck')
  try { fs.mkdirSync(dataDir, { recursive: true }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
  const config = cfg || readConfig(dataDir)
  const boot = (config && config.bootCheck) || {}
  const reportFile = path.join(dataDir, 'boot-report.md')
  const stateFile = path.join(dataDir, 'boot-state.json')
  const startedAt = Date.now()

  const checks = []
  const add = (name, fn) => {
    let r
    try { r = fn() } catch (err) {
      r = { ok: false, text: '检查抛错：' + (err && err.message ? err.message : err) }
    }
    checks.push({ name, ok: !!(r && r.ok), text: String((r && r.text) || '') })
  }

  add('翻身痕迹', checkFanshen)
  add('权限', () => checkPermission(dataDir))
  add('插件加载', () => checkPlugins(readBundlePlugins()))
  add('剔除归档', checkSlimArchive)
  add('工具组统计', checkToolStats)
  add('三项常规', checkBasics)

  const pass = checks.filter((c) => c.ok).length
  const fail = checks.length - pass
  const badNews = checks.filter((c) => !c.ok).map((c) => c.text)

  const title = fail === 0 ? '✅ 翻身自检通过' : `⚠️ 翻身自检：${pass} 项过、${fail} 项要修`
  const pushText = fail === 0
    ? `翻身自检：${pass} 项全过，这次翻身没问题。`
    : `${title}（${badNews.join('；').slice(0, 180)})`

  // 报告
  const lines = []
  lines.push(`# 启动（翻身）自检报告`)
  lines.push('')
  lines.push(`- 生成时间：${fmt(startedAt)}`)
  lines.push(`- 结论：${title}`)
  lines.push(`- 结果：${pass} 项过 / ${fail} 项要修（共 ${checks.length} 项）`)
  lines.push('')
  for (const c of checks) {
    lines.push(`${c.ok ? '✅' : '❌'} **${c.name}**：${c.text || '（无说明）'}`)
  }
  lines.push('')
  lines.push('> 由 dsh-selfcheck 启动自检生成，配置在 config.json 的 `bootCheck`。')
  const report = lines.join('\n') + '\n'

  let notifyUsed = ''
  let notifyOk = false
  try {
    if (notify && typeof notify.pushFn === 'function') {
      const dry = String(process.env.DSH_SELFCHECK_BOOT_DRY || '') === '1'
      const res = await notify.pushFn({ source: 'selfcheck', text: pushText, dry })
      notifyOk = true
      notifyUsed = '注入的 push'
      log('notify（注入）返回：' + JSON.stringify(res))
    } else {
      notifyOk = await pushViaNotify(pushText, log)
      notifyUsed = notifyOk ? 'dsh-notify lib/core.mjs' : ''
    }
  } catch (err) {
    log('推送出错：' + (err && err.stack ? err.stack : err))
  }
  // 多会话下 notify 会用自己的 push 路径；这里不发第二次，避免重复。

  try {
    writeAtomic(reportFile, report)
  } catch (err) {
    log('写 boot-report.md 失败：' + (err && err.stack ? err.stack : err))
  }
  try {
    writeAtomic(stateFile, JSON.stringify({ lastRun: startedAt, pass, fail, ok: fail === 0 }) + '\n')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
  try {
    appendLine(dataDir, 'history.jsonl', JSON.stringify({
      kind: 'boot', ts: startedAt, pass, fail,
      checks: checks.map((c) => ({ name: c.name, ok: c.ok, text: c.text })),
    }))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }

  log(`启动自检 ${pass}/${checks.length}，${title}${notifyUsed ? '（已推 ' + notifyUsed + '）' : '（没推，只写了文件）'}`)

  return { ok: fail === 0, title, pass, fail, checks, report, reportFile, pushText, notifyOk }
}

/**
 * 在 apply 时排一次。进程起来超过 10 分钟 = 插件热重载，不是翻身，跳过。
 * 返回 stop 函数。
 */
export function scheduleBootCheck({ dir, cfg, log = () => {}, getAgents = () => null } = {}) {
  let stopped = false
  let timer = null
  const dataDir = dir || path.join(os.homedir(), '.dsh', 'selfcheck')
  const config = cfg || readConfig(dataDir)
  const boot = (config && config.bootCheck) || {}

  if (boot.enabled === false) {
    log('启动自检已在配置里关掉')
    return () => {}
  }
  if (Number(process.uptime()) > 600) {
    log('进程已运行 ' + Math.round(Number(process.uptime())) + ' 秒，像是热重载不是翻身，本次跳过启动自检')
    return () => {}
  }

  const delay = clamp(boot.delaySeconds, 0, 300, 25) * 1000
  log('启动自检已排上，' + Math.round(delay / 1000) + ' 秒后跑')

  timer = setTimeout(() => {
    timer = null
    if (stopped) return
    let agents = null
    try { agents = getAgents() } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
    runBootCheck({ dir: dataDir, cfg: config, log, agents }).catch((err) => {
      try { log('启动自检失败：' + (err && err.stack ? err.stack : err)) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
    })
  }, delay)
  if (timer && typeof timer.unref === 'function') timer.unref()

  return () => {
    stopped = true
    if (timer) {
      try { clearTimeout(timer) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/boot.mjs", e) }
      timer = null
    }
  }
}
