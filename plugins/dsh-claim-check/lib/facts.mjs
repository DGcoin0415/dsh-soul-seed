/**
 * 事实表：把最常被说错的几样现算好，供每轮注入。
 *
 * 只做廉价、确定的计算（目录 stat + 进程 uptime），不跑外部命令、不调模型。
 * 30 秒缓存：一轮里装配可能被调多次，别重复扫盘。
 *
 * 口径（2026-12-14 定）：
 *   「比进程新的插件」= 插件目录里最新 mtime > DSH 进程启动时间。
 *   这一条正是「要重载才生效」的真假判据——不看它就只能凭嘴说。
 */
import { readdirSync, statSync, readFileSync, existsSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export const DEFAULT_STATE_DIR = 'C:/Users/Administrator/.dsh/im/state'
export const DEFAULT_PLUGINS_DIR = 'C:/Users/Administrator/.dsh/plugins'
export const DEFAULT_IM_DIR = 'C:/Users/Administrator/.dsh/im'
export const SCAN_CACHE_TTL_MS = 10 * 60_000
export const SCAN_TIMEOUT_MS = 2500
// scan-assume 默认扫的一对假设（2026-12-17）：谁用了 validUntil 却没在同一个函数里过 isValidAt
export const DEFAULT_ASSUME = ['validUntil', 'isValidAt']

function pad2(n) {
  return String(n).padStart(2, '0')
}

function shortClock(ms) {
  const d = new Date(ms)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 跑一个扫描脚本（带超时），把最后一行/关键行压成一句摘要。失败就是「没跑完」，不编。 */
export function runScanScript(script, args = [], opts = {}) {
  const imDir = opts.imDir || DEFAULT_IM_DIR
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : SCAN_TIMEOUT_MS
  const file = join(imDir, script)
  if (!existsSync(file)) return { ok: false, summary: '没跑完（脚本不在）' }
  let r
  try {
    r = spawnSync(process.execPath, [file, ...args], {
      cwd: imDir,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    })
  } catch (e) {
    return { ok: false, summary: `没跑完（${(e && e.message) || e}）` }
  }
  if (r.error && r.error.code === 'ETIMEDOUT') return { ok: false, summary: `没跑完（超时 ${timeoutMs}ms）` }
  if (r.error) return { ok: false, summary: `没跑完（${r.error.code || r.error.message || r.error}）` }
  if (r.status !== 0) return { ok: false, summary: `没跑完（退出码 ${r.status}）` }
  const lines = String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const tail = lines[lines.length - 1] || ''
  return { ok: true, summary: tail.slice(0, 160) || '（无输出）' }
}

/**
 * 自动跑 scan-gates / scan-assume（默认 10 分钟缓存 + 每个 2.5 秒超时，超时写明「没跑完」）。
 * 缓存落 state/facts-scan-cache.json，进程重启后也能直接用近期的结果，别每轮都起子进程。
 */
export function runQuickScans(opts = {}) {
  const now = opts.now || Date.now()
  const stateDir = opts.stateDir || DEFAULT_STATE_DIR
  const cacheFile = join(stateDir, 'facts-scan-cache.json')
  if (!opts.force) {
    try {
      if (existsSync(cacheFile)) {
        const c = JSON.parse(readFileSync(cacheFile, 'utf8'))
        if (c && c.result && Number(c.at) > 0 && now - Number(c.at) < SCAN_CACHE_TTL_MS && now - Number(c.at) >= 0) return c.result
      }
    } catch {
      /* 缓存坏了就重跑 */
    }
  }
  const gates = runScanScript('scan-gates.mjs', [], opts)
  const assume = runScanScript('scan-assume.mjs', opts.assumeArgs || DEFAULT_ASSUME, opts)
  const result = { at: now, gates, assume, assumeArgs: opts.assumeArgs || DEFAULT_ASSUME }
  try {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(cacheFile, JSON.stringify({ at: now, result }, null, 2), 'utf8')
  } catch {
    /* 缓存写不进去不影响事实表 */
  }
  return result
}

export function renderScanLines(scans) {
  if (!scans) return []
  const g = scans.gates || {}
  const a = scans.assume || {}
  const when = scans.at ? `（${shortClock(scans.at)}）` : ''
  const one = (label, r) => `${label}：${r && r.ok ? r.summary : (r && r.summary) || '没跑完'}`
  const argsTxt = Array.isArray(scans.assumeArgs) && scans.assumeArgs.length ? `（${scans.assumeArgs.join(' / ')}）` : ''
  return [`自动扫${when}${one('scan-gates', g)}｜${one('scan-assume' + argsTxt, a)}`]
}

/** 记一条自测结果到 state/selftest-results.jsonl（事实表自动列最近一次）。 */
export function recordSelftestResult({ name, passed, total, at = Date.now(), stateDir = DEFAULT_STATE_DIR, note = '' } = {}) {
  try {
    mkdirSync(stateDir, { recursive: true })
    appendFileSync(
      join(stateDir, 'selftest-results.jsonl'),
      JSON.stringify({ at, name: String(name || 'selftest'), passed: Number(passed) || 0, total: Number(total) || 0, note: String(note || '') }) + '\n',
      'utf8',
    )
    return true
  } catch {
    return false
  }
}

/** 读最近一次自测结果（同名只留最新），拼成一行。 */
export function renderSelftestLines(stateDir = DEFAULT_STATE_DIR, now = Date.now()) {
  const f = join(stateDir, 'selftest-results.jsonl')
  if (!existsSync(f)) return []
  try {
    const rows = readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    if (!rows.length) return []
    const latest = new Map()
    for (const r of rows) {
      const k = String(r.name || 'selftest')
      if (!latest.has(k) || Number(r.at) >= Number(latest.get(k).at || 0)) latest.set(k, r)
    }
    const parts = [...latest.values()]
      .sort((a, b) => Number(b.at) - Number(a.at))
      .slice(0, 4)
      .map((r) => `${r.name} ${Number(r.passed) || 0}/${Number(r.total) || 0}${Number(r.total) > 0 && Number(r.passed) >= Number(r.total) ? ' 通过' : ' 有红'}（${shortClock(Number(r.at) || now)}）`)
    return parts.length ? [`最近自测：${parts.join('；')}`] : []
  } catch {
    return []
  }
}

/** DSH 进程启动时间（毫秒）。用 uptime 反推，不依赖外部命令。 */
export function processStartedAt(now = Date.now(), uptime = process.uptime()) {
  return now - Math.round(uptime * 1000)
}

/** 递归取目录下最新 mtime；读不动就返回 0。 */
export function newestMtime(dir) {
  let newest = 0
  const walk = (d) => {
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      const p = join(d, e.name)
      if (e.isDirectory()) {
        walk(p)
        continue
      }
      try {
        const m = statSync(p).mtimeMs
        if (m > newest) newest = m
      } catch {
        /* 单个文件读不到就算了 */
      }
    }
  }
  walk(dir)
  return newest
}

/**
 * 扫插件目录，找出「文件比进程新」的那些（= 改了没重载）。
 * @returns {{ total: number, stale: string[] }}
 */
export function scanPlugins(pluginsDir, startedAt) {
  let names = []
  try {
    names = readdirSync(pluginsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('dsh-'))
      .map((e) => e.name)
  } catch {
    return { total: 0, stale: [] }
  }
  const stale = []
  for (const n of names) {
    const newest = newestMtime(join(pluginsDir, n))
    if (newest > startedAt) stale.push(n)
  }
  return { total: names.length, stale }
}

/** 读上轮反查结果（claim-check.log 里最后一段 JSON 行）。 */
export function readLastVerdict(stateDir, logName = 'claim-mismatch.jsonl') {
  const f = join(stateDir, logName)
  if (!existsSync(f)) return []
  try {
    const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean)
    const last = lines[lines.length - 1]
    if (!last) return []
    const o = JSON.parse(last)
    return Array.isArray(o && o.items) ? o.items : []
  } catch {
    return []
  }
}

function fmtTime(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 已确认见过的 content 块类型（其余算「新块类型」；口径同 dsh-content-guard/lib/block-types.mjs）。 */
const KNOWN_BLOCK_TYPES = ['text', 'tool-call', 'tool-result', 'tool-call-result', 'tool-addition', 'tool-removal', 'image', 'reasoning']

/** 读 content-guard 记的块类型账本，拼成事实表行（新类型要留标记，变多了要报；master 2026-12-14 定）。 */
export function renderBlockTypeLines(stateDir = DEFAULT_STATE_DIR) {
  const f = join(stateDir, 'block-types.json')
  if (!existsSync(f)) return []
  const lines = []
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    for (const [t, v] of Object.entries(j && j.types ? j.types : {})) {
      if (KNOWN_BLOCK_TYPES.includes(t)) continue
      const n = Number(v && v.maxPerScan) || 0
      const first = Number(v && v.firstSeen) || 0
      const since = first ? fmtTime(first) : '?'
      if (n >= 20) lines.push(`新块类型「${t}」已 ${n} 次（首次 ${since}）—— 该看要不要给它写压缩规则`)
      else lines.push(`新块类型「${t}」${n} 次（首次 ${since}）`)
    }
  } catch {
    /* 账本读不出来就当没有 */
  }
  return lines
}

/**
 * 拼事实表文本。maxItems 控制上轮不法条目的展示条数（master 2026-12-14 定：按条列，最多 5 条）。
 */
export function renderFactSheet(opts = {}) {
  const now = opts.now || Date.now()
  const startedAt = opts.startedAt || processStartedAt(now)
  const plugins = opts.plugins || scanPlugins(opts.pluginsDir || DEFAULT_PLUGINS_DIR, startedAt)
  const items = opts.items || readLastVerdict(opts.stateDir || DEFAULT_STATE_DIR)
  const maxItems = Number(opts.maxItems) > 0 ? Number(opts.maxItems) : 5

  const lines = []
  lines.push(`【事实表 ${fmtTime(now)}】进程起于 ${fmtTime(startedAt)}`)
  lines.push(
    plugins.stale.length
      ? `插件 ${plugins.total} 个 · 比进程新（要重载）：${plugins.stale.join('、')}`
      : `插件 ${plugins.total} 个 · 全已加载，没有需要重载的（别说「要重载才生效」）`,
  )
  if (items.length) {
    lines.push(`上轮反查：${items.length} 条不符`)
    for (const it of items.slice(0, maxItems)) {
      lines.push(`  · 「${it.claim}」→ ${it.fact}`)
    }
    if (items.length > maxItems) lines.push(`  · 还有 ${items.length - maxItems} 条未列`)
  } else {
    lines.push('上轮反查：无不符')
  }
  for (const l of renderBlockTypeLines(opts.stateDir || DEFAULT_STATE_DIR)) lines.push(l)
  // 2026-12-17 第 7 条：自动扫同类闸/同类假设的结果摘要 + 最近一次自测结果
  try {
    const scans = opts.scans || (opts.skipScans ? null : runQuickScans({ now, stateDir: opts.stateDir || DEFAULT_STATE_DIR, imDir: opts.imDir, timeoutMs: opts.scanTimeoutMs }))
    for (const l of renderScanLines(scans)) lines.push(l)
  } catch {
    lines.push('自动扫：没跑完（异常）')
  }
  for (const l of renderSelftestLines(opts.stateDir || DEFAULT_STATE_DIR, now)) lines.push(l)
  // 记忆卫生（2026-12-18 master 抓）：回填库太久没写 / 今天 0 因果边却改了插件——两条状态提醒，写补了就消失
  for (const l of renderMemoryHygieneLines(now, { imDir: opts.imDir, pluginsDir: opts.pluginsDir })) lines.push(l)
  // 回填自动同步（2026-12-18 master 定）：现在.md 有新条目就规则化摘进回填库，不靠自觉；摘了就在事实表说一句
  try {
    const rs = syncRefill({ max: 6 })
    if (rs && Array.isArray(rs.added) && rs.added.length) {
      lines.push(`回填库：自动摘了 ${rs.added.length} 条（来自「现在.md」，已写进 shared/资料/回填库.md，可核对/改写）`)
    }
  } catch {
    /* 摘不动就当没这回事，别挡事实表 */
  }
  // 因果自动回填（2026-12-18 master 定）：每 55 分钟最多起一次后台 causal-backfill.mjs（detached，不阻塞本轮）
  try {
    const cs = syncCausal({ imDir: opts.imDir || DEFAULT_IM_DIR, stateDir: opts.stateDir || DEFAULT_STATE_DIR, now })
    if (cs && cs.ran) lines.push('因果：后台回填已开跑（causal-backfill.mjs，每小时最多一次，不占本轮）')
  } catch {
    /* 起不来不挡事实表 */
  }
  // 到点该做的承诺（2026-12-16 master 定）：说完了要有到点提醒
  try {
    for (const l of renderDueLines(now, opts.followupsFile ? { file: opts.followupsFile } : {})) lines.push(l)
  } catch {
    /* 后续账本读不出来就当没有 */
  }
  // 框架闸（2026-12-15）：事实表带一行，提醒模型「这些是机器在查的」
  lines.push('框架闸：F1 问方案列≥3候选 · F4 说完成要真调工具 · F5 同一动作失败两次别再原样试 · F6 到点该干的承诺只回「收到」不算，得真调工具（违规记入上轮反查）')
  // 看面+因果提醒（2026-12-17 master 定）：不每轮都带、也不写闸，有需要才带——
  // 新进程第一轮给一次，或距上次超过 60 分钟再给一次；中间靠模型自觉在判断/方案/根因/动手/派活前按五面过。
  if (shouldShowBreadthReminder()) {
    lines.push('出发带上（通用，不限鱼世界；每轮都带，兜底另有拦）：看面五面——①相关面：对象、时间窗、资源（电/钱/装备）、地点/门禁、后果、下一步、替代方案；②因果面：因→果→旧例，拿不准查 memory_chain / causes.mjs / 记忆；③同类面：别处有没有同一个毛病；④反面：什么情况不成立、最坏怎样；⑤怎么验。连续性四查——ⓐ说话前后别自相矛盾；ⓑ时空：说的时间和现在、地点和现场对得上；ⓒ因果：别拿同一个原因推相反结论；ⓓ事件：说“到家/做完”跟现场做过的事对得上；派子代理就写进目标带着出发。兜底：回话前 continuity-gate（所有会话的回话闸）会拦；动作前 evaluateAction→face-gate 会拦（没事实的工具只提醒不误拦）')
    // 2026-12-20 master 定：因果不能只写一句「带上」，要真把近 24h 的因果边摆到眼前。
    const cl = renderRecentCausal(now)
    if (cl) lines.push(cl)
  }
  const icLine = rulesSummary()
  if (icLine) lines.push(icLine)
  return lines.join('\n')
}
import { rulesSummary } from './intercepts.mjs'
import { renderDueLines } from './followups.mjs'
import { syncRefill } from './refill-sync.mjs'
import { syncCausal } from './causal-sync.mjs'

// 看面+因果提醒「有需要才带」：新进程第一轮给一次，之后每 60 分钟最多再给一次（别每轮都念）
let _breadthShownAt = 0
let _causalCache = { at: 0, line: '' }
// 近期因果（2026-12-20 master 定）：从 memory-index/causal.jsonl 挑近 24h 的手写/回填边（滤掉框架/auto-link 噪声），
// 每轮把最近 2 条摆进事实表，别只留一句「拿不准查因果」。
export function renderRecentCausal(now = Date.now()) {
  if (now - _causalCache.at < 5 * 60_000) return _causalCache.line
  let out = ''
  try {
    const fp = join('C:/Users/Administrator/.dsh/memory-index', 'causal.jsonl')
    if (existsSync(fp)) {
      const rows = []
      const raw = readFileSync(fp, 'utf8').trim().split('\n').slice(-400)
      for (const l of raw) {
        let j; try { j = JSON.parse(l) } catch { continue }
        const t = Date.parse(j.ts || j.time || '')
        if (!t || now - t > 86400000) continue
        if (j.retired || j.invalidAt) continue
        const c = String(j.cause || '').replace(/\s+/g, ' ').trim()
        const e = String(j.effect || '').replace(/\s+/g, ' ').trim()
        if (!c || !e) continue
        if (/^框架|^平台/.test(c) || /框架闸/.test(e)) continue
        rows.push({ c, e, src: String(j.source || '') })
      }
      const pick = rows.filter((r) => r.src.startsWith('回填') || /^plugins\//.test(r.src) || /\.(mjs|js|json|md)\b/.test(r.src)).slice(-2)
      if (pick.length) out = '近期因果（近 24h 手写/回填，出发带上）：' + pick.map((r) => `「${r.c.slice(0, 46)}」→「${r.e.slice(0, 56)}」`).join('；')
    }
  } catch { /* 没边就不带 */ }
  _causalCache = { at: now, line: out }
  return out
}
export function shouldShowBreadthReminder(now = Date.now()) {
  // 2026-12-19 master 定：出发就带上（每轮事实表都带「看面五面+连续性四查」），不靠拦
  _breadthShownAt = now; return true
}

// 记忆卫生（2026-12-18 master 抓「回填没干活/因果没接回填」）：两条状态行，把「没写」变成看得见的红灯。
//  ①回填库：`shared/资料/回填库.md` 超过 12 小时没写 → 念一行（改完东西就该补一条）。
//  ②因果：今天 0 条边、但今天改过插件代码 → 念一行（改完插件/修完 bug 落一条 memory_edge）。
// 10 分钟缓存，别每轮扫盘；补上后这两行自动消失。
let _hygiene = { at: 0, lines: [] }
export function renderMemoryHygieneLines(now = Date.now(), opts = {}) {
  if (_hygiene.at && now - _hygiene.at < 10 * 60_000) return _hygiene.lines
  const imDir = opts.imDir || DEFAULT_IM_DIR
  const pluginsDir = opts.pluginsDir || DEFAULT_PLUGINS_DIR
  const out = []
  // 2026-12-18 修：别只看 mtime——文件被碰过（改格式/换行）也算「新鲜」，但一条新事没记。
  // 改成看内容：今天有没有一条 `- MM-DD` 开头的行；没有就算没干活。
  try {
    const f = join(imDir, 'shared', '资料', '回填库.md')
    const txt = readFileSync(f, 'utf8')
    const d = new Date(now)
    const today = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const hasToday = new RegExp(`^\\s*-\\s*${today}\\s`, 'm').test(txt)
    let hours = 0
    try { hours = (now - statSync(f).mtimeMs) / 3_600_000 } catch {}
    if (!hasToday) {
      const age = hours >= 12 ? `${Math.floor(hours)} 小时没写` : '今天还没记'
      out.push(`记忆·回填库：${age}（改完东西往 shared/资料/回填库.md 补一条「- ${today} **事**：变了什么+在哪用」）`)
    }
  } catch {}
  try {
    const pluginsChangedToday = changedToday(pluginsDir, now)
    if (pluginsChangedToday) {
      const n = causalEdgesToday(now)
      // 2026-12-18 修：自动关联边（auto-link/derived）不算「接上了因果」，只数人工写的边。
      // 光看总数会被 a-mem 自动链接灌满，红灯永远不亮。
      if (n === 0) out.push('记忆·因果：今天改过插件代码，但没落一条人工因果边——改完/修完调 memory_edge 记「因→果」（causes.mjs 也能写）')
    }
  } catch {}
  _hygiene = { at: now, lines: out }
  return out
}

function dayStart(now) {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// 插件目录今天有没有文件被改过（只看两层，别整棵扫）
function changedToday(dir, now) {
  const since = dayStart(now)
  const stack = [[dir, 0]]
  let budget = 4000
  while (stack.length && budget-- > 0) {
    const [d, depth] = stack.pop()
    let entries
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) { if (depth < 3) stack.push([p, depth + 1]); continue }
      try { if (statSync(p).mtimeMs >= since) return true } catch {}
    }
  }
  return false
}

// 今天写进 causal.jsonl 的边数（直接数 ts 前缀，别解析整行）
function causalEdgesToday(now) {
  try {
    const f = join('C:/Users/Administrator/.dsh', 'memory-index', 'causal.jsonl')
    const txt = readFileSync(f, 'utf8')
    const d = new Date(now)
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0')
    const pat = `"ts":"${y}-${m}-${dd}`
    let n = 0, from = 0
    for (;;) {
      const i = txt.indexOf(pat, from)
      if (i === -1) break
      // 取这一行的起止，跳过自动链接的边（derived/auto）
      const lineStart = txt.lastIndexOf('\n', i) + 1
      const lineEnd = txt.indexOf('\n', i)
      const line = txt.slice(lineStart, lineEnd === -1 ? txt.length : lineEnd)
      if (!/"derived":true/.test(line) && !/"auto":true/.test(line)) n++
      from = i + pat.length
    }
    return n
  } catch { return -1 }
}
