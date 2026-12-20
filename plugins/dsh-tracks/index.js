// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

// dsh-tracks — 把运维页「固定轨道」小节接成插件工具。
//
// 提供 track 工具：list / show / search / add / log。
// 主流程全包 try/catch，出错只记日志、返回 {ok:false}，不把宿主搞崩。
// 路径：优先 DSH_TRACK_FILE / DSH_TRACK_LOG_FILE，
//       其次工作区（DSH_WORKSPACE，缺省 ~/.dsh/im）下的 shared/资料/运维.md。
// 写文件一律「临时文件 + rename」原子写；追加日志失败只记一笔、不抛。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'

export const name = 'dsh-tracks'
export const inject = ['tools']

const HOME = os.homedir()

const DEFAULTS = {
  enabled: true,
  // 轨道文件，空 = <workspace>/shared/资料/运维.md
  trackFile: '',
  // 运行记录，空 = <workspace>/shared/轨道运行.md
  logFile: '',
  // add 时「来源」缺省值
  source: 'dsh-tracks',
  // summary 截断长度
  summaryLen: 80,
  // 每轮把「## 硬约束」小节注入提示
  injectHardRules: true,
  // 注入时加的标题（别注入空标题）
  hardRulesTitle: '## 硬约束（每轮必看）',
  // 注入文本总长上限（字符，含标题），超了截断并加 …
  maxChars: 900,
  // 跑前查轨道（2026-12-10 master 定）：命中轨道的命令第一次拦下来给全文
  guardBeforeRun: true
}

// ---------- 路径与配置（都按调用时解析，测试可临时改环境变量） ----------

function workspaceDir() {
  const env = String(process.env.DSH_WORKSPACE || '').trim()
  if (env) return path.resolve(env)
  return path.join(HOME, '.dsh', 'im')
}

function configPath() {
  return path.join(workspaceDir(), '.dsh-tracks-config.json')
}

function readConfig() {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8').replace(/^\uFEFF/, '')
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...DEFAULTS }
    return { ...DEFAULTS, ...obj }
  } catch {
    return { ...DEFAULTS }
  }
}

function resolvePath(value) {
  const v = String(value || '').trim()
  if (!v) return ''
  return path.isAbsolute(v) ? path.normalize(v) : path.resolve(workspaceDir(), v)
}

function trackFile() {
  const env = String(process.env.DSH_TRACK_FILE || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.trackFile) || path.join(workspaceDir(), 'shared', '资料', '运维.md')
}

function logFile() {
  const env = String(process.env.DSH_TRACK_LOG_FILE || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.logFile) || path.join(workspaceDir(), 'shared', '轨道运行.md')
}

function stateDir() {
  return path.join(workspaceDir(), 'state')
}

function pluginLogPath() {
  return path.join(stateDir(), 'dsh-tracks.log')
}

// 插件自己的日志：永远不抛。
export function pluginLog(message) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    fs.appendFileSync(pluginLogPath(), `${stamp()} ${message}\n`, 'utf8')
  } catch {
    /* 连日志都写不了就算了，不能因此崩 */
  }
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ---------- 原子写 ----------

function atomicWriteFile(file, content) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, content, 'utf8')
    try { fs.fsyncSync(fd) } catch { /* 有些文件系统不支持，忽略 */ }
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmp, file)
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw err
  }
}

// ---------- 读轨道文件 ----------

function loadLines(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return raw.split(/\r?\n/)
}

function findSection(lines) {
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s*固定轨道/.test(lines[i])) { start = i; break }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) { end = i; break }
  }
  return { start, end }
}

const TOP_ITEM = /^-\s+\S/

// ---------- 硬约束（每轮注入） ----------

// 注入状态：给 health() 看，也给自测断言。
const INJECT_STATE = { lastReadAt: null, lastLines: 0, lastChars: 0, lastOk: false, lastError: '' }

function findHardSection(lines) {
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s*硬约束/.test(lines[i])) { start = i; break }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) { end = i; break }
  }
  return { start, end }
}

// 只取「- 」开头的行，连标题拼成一段；整段超长截断补 …。
export function extractHardRules(lines, maxChars = DEFAULTS.maxChars, title = DEFAULTS.hardRulesTitle) {
  const sec = findHardSection(Array.isArray(lines) ? lines : [])
  if (!sec) return { ok: false, error: '没找到「## 硬约束」小节', lines: [], count: 0, text: '', chars: 0, truncated: false }
  const picked = []
  for (let i = sec.start + 1; i < sec.end; i++) {
    const line = lines[i]
    if (/^-\s+/.test(line)) picked.push(line.replace(/\s+$/, ''))
  }
  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.floor(Number(maxChars)) : DEFAULTS.maxChars
  const head = String(title == null ? DEFAULTS.hardRulesTitle : title).trim()
  let text = picked.join('\n')
  if (text && head) text = `${head}\n\n${text}`
  const truncated = text.length > limit
  if (truncated) text = text.slice(0, Math.max(1, limit - 1)) + '…'
  return { ok: true, section: sec, lines: picked, count: picked.length, text, chars: text.length, maxChars: limit, truncated }
}

function hardCfg(override) {
  const cfg = { ...readConfig(), ...(override && typeof override === 'object' ? override : {}) }
  const n = Number(cfg.maxChars)
  return {
    enabled: cfg.injectHardRules !== false,
    title: String(cfg.hardRulesTitle || DEFAULTS.hardRulesTitle).trim() || DEFAULTS.hardRulesTitle,
    maxChars: Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULTS.maxChars
  }
}

// 读一次轨道文件并抽出硬约束。读不出只记日志、返回 ok:false，绝不抛。
export function readHardRules(override) {
  const cfg = hardCfg(override)
  const file = trackFile()
  if (!cfg.enabled) {
    INJECT_STATE.lastError = ''
    INJECT_STATE.lastOk = false
    INJECT_STATE.lastLines = 0
    return { ok: false, enabled: false, file, title: cfg.title, lines: [], count: 0, text: '', chars: 0, maxChars: cfg.maxChars, truncated: false, readAt: INJECT_STATE.lastReadAt, error: '注入已关' }
  }
  try {
    const ex = extractHardRules(loadLines(file), cfg.maxChars, cfg.title)
    INJECT_STATE.lastReadAt = stamp()
    INJECT_STATE.lastLines = ex.ok ? ex.count : 0
    INJECT_STATE.lastChars = ex.ok ? ex.chars : 0
    INJECT_STATE.lastOk = !!ex.ok
    INJECT_STATE.lastError = ex.ok ? '' : ex.error
    if (!ex.ok) pluginLog(`硬约束没抽到（${file}）：${ex.error}`)
    return {
      ok: !!ex.ok,
      enabled: true,
      file,
      title: cfg.title,
      lines: ex.lines,
      count: ex.count,
      text: ex.text,
      chars: ex.chars,
      maxChars: cfg.maxChars,
      truncated: !!ex.truncated,
      readAt: INJECT_STATE.lastReadAt,
      error: ex.ok ? undefined : ex.error
    }
  } catch (err) {
    // 文件没了 / 读不出：静默跳过，只记日志
    const msg = String((err && err.message) || err)
    INJECT_STATE.lastReadAt = stamp()
    INJECT_STATE.lastLines = 0
    INJECT_STATE.lastChars = 0
    INJECT_STATE.lastOk = false
    INJECT_STATE.lastError = msg
    pluginLog(`硬约束读取失败（${file}）：${msg}`)
    return { ok: false, enabled: true, file, title: cfg.title, lines: [], count: 0, text: '', chars: 0, maxChars: cfg.maxChars, truncated: false, readAt: INJECT_STATE.lastReadAt, error: msg }
  }
}

// 要注入的那段文本：标题 + 正文；没内容就返回空串（不注入空标题）。
export function hardRulesPrompt(override) {
  try {
    const r = readHardRules(override)
    if (!r.ok || !r.text) return ''
    return r.text
  } catch (err) {
    pluginLog(`硬约束拼装失败：${(err && err.stack) || err}`)
    return ''
  }
}

// 2026-12-07 注入压缩开关：开着就不注硬约束全文，让位给 misa-soul 的 misa-compact 段
function compactInjectOn() {
  try {
    const dir = process.env.DSH_SOUL_DIR || path.join(os.homedir(), '.dsh', 'im')
    return JSON.parse(fs.readFileSync(path.join(dir, 'shared', '.inject-compact.json'), 'utf8')).enabled === true
  } catch {
    return false
  }
}

// 去掉括注（全角/半角，含嵌套一层）再取冒号前那截。
export function trackNameOf(head) {
  let s = String(head || '')
  for (let i = 0; i < 4; i++) {
    const next = s.replace(/（[^（）]*）/g, '').replace(/\([^()]*\)/g, '')
    if (next === s) break
    s = next
  }
  s = s.replace(/\s+/g, ' ').trim()
  return s
}

function splitHead(text) {
  const idx = text.search(/[：:]/)
  if (idx < 0) return { head: text, rest: '' }
  return { head: text.slice(0, idx), rest: text.slice(idx + 1) }
}

function bodyPart(text) {
  const idx = text.search(/[｜|]/)
  const body = idx < 0 ? text : text.slice(0, idx)
  return body.trim()
}

function makeSummary(text, maxLen) {
  let s = bodyPart(text).replace(/\s+/g, ' ')
  if (!s) s = text.replace(/\s+/g, ' ').trim()
  if (s.length > maxLen) s = s.slice(0, Math.max(1, maxLen - 1)) + '…'
  return s
}

function parseTracks(lines) {
  const sec = findSection(lines)
  if (!sec) return { ok: false, error: '没找到「## 固定轨道」小节' }
  const items = []
  let cur = null
  for (let i = sec.start + 1; i < sec.end; i++) {
    const line = lines[i]
    if (TOP_ITEM.test(line)) {
      const text = line.replace(/^-\s+/, '')
      const { head } = splitHead(text)
      cur = {
        name: trackNameOf(head),
        text,
        body: [text],
        line: i + 1
      }
      items.push(cur)
    } else if (cur && line.trim()) {
      // 子行（缩进说明）并入上一条正文
      cur.body.push(line.replace(/^\s+/, ''))
      cur.text += '\n' + line.replace(/^\s+/, '')
    }
  }
  const cfg = readConfig()
  for (const it of items) it.summary = makeSummary(it.text, cfg.summaryLen)
  return { ok: true, section: sec, items }
}

function normName(s) {
  return String(s || '')
    .replace(/（[^（）]*）/g, '')
    .replace(/\([^()]*\)/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

function findByName(items, name) {
  const target = String(name || '').trim()
  if (!target) return { ok: false, error: 'name 不能为空' }
  const exact = items.filter((it) => it.name === target || normName(it.name) === normName(target))
  if (exact.length === 1) return { ok: true, item: exact[0] }
  if (exact.length > 1) return { ok: false, error: `匹配到 ${exact.length} 条同名轨道`, matches: exact.map(brief) }
  const lower = target.toLowerCase()
  const partial = items.filter((it) => it.name.toLowerCase().includes(lower) || it.text.toLowerCase().includes(lower))
  if (partial.length === 1) return { ok: true, item: partial[0] }
  if (partial.length > 1) return { ok: false, error: `匹配到 ${partial.length} 条轨道，请给全名`, matches: partial.map(brief) }
  return { ok: false, error: `没有这条轨道：${target}` }
}

function brief(it) {
  return { name: it.name, line: it.line, summary: it.summary }
}

function shortText(r) {
  if (r.text) return r.text
  if (r.error) return r.ok ? r.error : `没办成：${r.error}`
  return r.ok ? '好了' : '没办成'
}

// ---------- 五个 action ----------

export function listTracks() {
  const file = trackFile()
  if (!fs.existsSync(file)) {
    return { ok: false, error: `轨道文件不存在：${file}`, file }
  }
  const parsed = parseTracks(loadLines(file))
  if (!parsed.ok) return { ok: false, error: parsed.error, file }
  const tracks = parsed.items.map(brief)
  const text = tracks.length
    ? tracks.map((t) => `${t.name}（第${t.line}行）— ${t.summary}`).join('\n')
    : '固定轨道小节里还没有轨道'
  return { ok: true, file, count: tracks.length, tracks, text }
}

export function showTrack(name) {
  const file = trackFile()
  if (!fs.existsSync(file)) {
    return { ok: false, error: `轨道文件不存在：${file}`, file }
  }
  const parsed = parseTracks(loadLines(file))
  if (!parsed.ok) return { ok: false, error: parsed.error, file }
  const hit = findByName(parsed.items, name)
  if (!hit.ok) return { ok: false, ...hit, file }
  const it = hit.item
  return {
    ok: true,
    file,
    name: it.name,
    line: it.line,
    content: it.body.join('\n'),
    text: `第${it.line}行｜${it.name}\n${it.body.join('\n')}`
  }
}

export function searchTracks(query) {
  const q = String(query || '').trim()
  if (!q) return { ok: false, error: 'query 不能为空' }
  const file = trackFile()
  if (!fs.existsSync(file)) {
    return { ok: false, error: `轨道文件不存在：${file}`, file }
  }
  const parsed = parseTracks(loadLines(file))
  if (!parsed.ok) return { ok: false, error: parsed.error, file }
  const lower = q.toLowerCase()
  const tokens = lower.split(/\s+/).filter(Boolean)
  const hits = parsed.items.filter((it) => {
    const hay = (it.name + '\n' + it.text).toLowerCase()
    if (hay.includes(lower)) return true
    // 空格分词：每个词都出现才算命中
    return tokens.length > 1 && tokens.every((t) => hay.includes(t))
  })
  const tracks = hits.map(brief)
  const text = tracks.length
    ? tracks.map((t) => `第${t.line}行｜${t.name} — ${t.summary}`).join('\n')
    : `没搜到：${q}`
  return { ok: true, file, query: q, count: tracks.length, tracks, text }
}

export function addTrack({ name: trackName, steps, fallback = '', source = '' } = {}) {
  const nm = String(trackName || '').trim()
  const st = String(steps || '').trim()
  const fb = String(fallback || '').trim()
  if (!nm) return { ok: false, error: 'name 不能为空' }
  if (!st) return { ok: false, error: 'steps 不能为空' }
  const file = trackFile()
  if (!fs.existsSync(file)) {
    return { ok: false, error: `轨道文件不存在：${file}`, file }
  }
  const lines = loadLines(file)
  const parsed = parseTracks(lines)
  if (!parsed.ok) return { ok: false, error: parsed.error, file }

  const dup = parsed.items.find((it) => normName(it.name) === normName(nm) || normName(it.text.split(/[：:]/)[0]) === normName(nm))
  if (dup) {
    return { ok: true, existed: true, file, name: dup.name, line: dup.line, text: `已存在：${dup.name}（第${dup.line}行）` }
  }

  const cfg = readConfig()
  const src = String(source || '').trim() || cfg.source || 'dsh-tracks'
  const today = new Date()
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const entry = `- ${nm}（${date} 补，${src}）：${st}${fb ? `｜退回：${fb}` : ''}`

  // 插到小节末尾：从下一个 `## ` 往回跳过空行
  let at = parsed.section.end
  while (at - 1 > parsed.section.start && lines[at - 1].trim() === '') at--
  const next = lines.slice()
  next.splice(at, 0, entry)

  atomicWriteFile(file, next.join('\n'))

  // 回读校验：确认真的多了一条
  const after = parseTracks(loadLines(file))
  const created = after.ok ? after.items.find((it) => normName(it.name) === normName(nm)) : null
  if (!created) {
    return { ok: false, error: '写入后回读没找到新轨道，可能被别的进程改了', file }
  }
  return {
    ok: true,
    added: true,
    file,
    name: created.name,
    line: created.line,
    entry,
    text: `加了：${created.name}（第${created.line}行）`
  }
}

const RESULTS = ['成功', '失败', '部分']

export function logRun({ name: trackName, result, note = '' } = {}) {
  const nm = String(trackName || '').trim()
  const rs = String(result || '').trim()
  if (!nm) return { ok: false, error: 'name 不能为空' }
  if (!RESULTS.includes(rs)) return { ok: false, error: `result 只能是：${RESULTS.join('/')}` }
  const file = logFile()
  const line = `- ${stamp()}｜${nm}｜${rs}｜${String(note || '').trim()}`

  let created = false
  try {
    let exists = fs.existsSync(file)
    if (!exists) {
      atomicWriteFile(file, '# 轨道运行（自动写，别手改）\n\n> 一行一次：- YYYY-MM-DD HH:mm｜轨道名｜结果｜备注\n\n')
      created = true
    }
    fs.appendFileSync(file, (line.endsWith('\n') ? line : line + '\n'), 'utf8')
  } catch (err) {
    // 追加失败只记日志，不抛
    pluginLog(`log 写入失败 ${file}: ${err && err.message}`)
    return { ok: false, error: `写运行记录失败：${err && err.message}`, file }
  }
  return { ok: true, file, created, result: rs, name: nm, line, text: `记了：${nm}｜${rs}` }
}

export function health() {
  const file = trackFile()
  const lf = logFile()
  let count = 0
  let exists = false
  let error = ''
  try {
    exists = fs.existsSync(file)
    if (exists) {
      const parsed = parseTracks(loadLines(file))
      if (parsed.ok) count = parsed.items.length
      else error = parsed.error
    } else {
      error = '轨道文件不存在'
    }
  } catch (err) {
    error = String((err && err.message) || err)
    pluginLog(`health 读轨道失败: ${error}`)
  }

  let lastLog = null
  try {
    if (fs.existsSync(lf)) {
      const lines = loadLines(lf).filter((l) => l.startsWith('- '))
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i].match(/^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)
        if (m) { lastLog = m[1]; break }
      }
    }
  } catch (err) {
    pluginLog(`health 读运行记录失败: ${String((err && err.message) || err)}`)
  }

  let inject = { enabled: false, lastLines: 0, lastReadAt: null, lastError: '' }
  try {
    const hc = hardCfg()
    inject = { enabled: hc.enabled, lastLines: INJECT_STATE.lastLines, lastReadAt: INJECT_STATE.lastReadAt, lastError: INJECT_STATE.lastError }
  } catch (err) {
    pluginLog(`health 读注入配置失败: ${String((err && err.message) || err)}`)
  }

  const injectText = inject.enabled
    ? `注入开：${inject.lastLines} 行，读于 ${inject.lastReadAt || '还没读'}${inject.lastError ? `（上次失败：${inject.lastError}）` : ''}`
    : '注入关'
  const text = `${exists ? '轨道文件在' : '轨道文件不在'}｜${count} 条｜最近运行：${lastLog || '没有记录'}｜${injectText}${error ? `｜${error}` : ''}`
  return {
    ok: !error,
    tracks: count,
    exists,
    trackFile: file,
    logFile: lf,
    lastLog,
    injectHardRules: inject.enabled,
    injectLines: inject.lastLines,
    injectReadAt: inject.lastReadAt,
    injectError: inject.lastError || undefined,
    error: error || undefined,
    text
  }
}

export const selfCheck = health

// ------------------------------------------------ 自动铺轨（2026-12-03 master 定）
// 监听工具执行，把一轮里成功的 shell 命令攒起来；空闲 45 秒后，
// 去掉只读命令（ls/read/grep 之类），剩 ≥2 条就写进运维页「自动轨道·待审」。
// 纯本地规则、不调模型；任何错误只记日志，不影响插件本身。
const AUTO_READONLY =
  /^(ls|dir|cat|type|head|tail|get-content|get-childitem|select-string|select-object|where|grep|rg|find|test-path|get-filehash|node --check|git status|git log|git diff|echo|write-host|pwd)\b/i
const AUTO_IDLE_MS = 45 * 1000
const AUTO_MIN = 2
const AUTO_MAX = 12
const autoBuf = new Map()

function isShellTool(name) {
  return /^(bash|shell|pwsh|powershell|exec|terminal_run)$/i.test(String(name || ''))
}

function cmdOf(args) {
  if (!args || typeof args !== 'object') return ''
  return String(args.command || args.cmd || args.script || '').trim()
}

function resultLooksOk(result) {
  try {
    if (result && typeof result === 'object') {
      if (result.ok === false) return false
      if (Number(result.exitCode) > 0) return false
      if (Number(result.exit_code) > 0) return false
    }
    const s = typeof result === 'string' ? result : JSON.stringify(result || '')
    if (/"exit_?code"\s*:\s*[1-9]/.test(s)) return false
    if (/exit code:\s*[1-9]/i.test(s)) return false
    if (/"ok"\s*:\s*false/.test(s)) return false
    return true
  } catch {
    return true
  }
}

const AUTO_KEEP = 12

function autoDraftArchiveFile() {
  let month = 'unknown'
  try {
    month = new Date().toISOString().slice(0, 7).replace('-', '')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
  return path.join(path.dirname(trackFile()), '归档', `运维-自动轨道草稿-${month}.md`)
}

/** 待审小节只留最近 AUTO_KEEP 条；更早的挪到归档页，运维.md 不再无限长 */
function archiveOldDrafts(blocks) {
  if (!blocks.length) return
  try {
    const file = autoDraftArchiveFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    const head = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').trimEnd()
      : `# 运维 · 自动轨道草稿归档\n\n> 从 运维.md 的「自动轨道·待审」轮出来，主页面只留最近几条，旧命令来这里搜。`
    atomicWriteFile(
      file,
      `${head}\n\n<!-- 归档于 ${stamp}，共 ${blocks.length} 条 -->\n\n${blocks.map((b) => b.trimEnd()).join('\n\n')}\n`,
    )
  } catch (err) {
    pluginLog(`自动铺轨：旧草稿归档失败（不影响本次写入）：${err.message}`)
  }
}

function rebuildAutoSection(raw, header, block) {
  const at = raw.indexOf(header)
  let end = raw.indexOf('\n## ', at + header.length)
  if (end === -1) end = raw.length
  const autoIdx = raw.indexOf('<!-- AUTO-TRACKS:', at + header.length)
  if (autoIdx !== -1 && autoIdx < end) end = autoIdx
  const lines = raw.slice(at, end).split('\n').slice(1)
  const drafts = []
  let cur = null
  for (const line of lines) {
    if (/^- 自动轨道·/.test(line)) {
      if (cur) drafts.push(cur.join('\n'))
      cur = [line]
    } else if (cur) {
      // 旧介绍行会粘在上一个草稿块的尾巴上（2026-12-06 检查时发现），剔除，避免越攒越多
      if (/^- （dsh-tracks 自动抽的命令序列/.test(line)) continue
      cur.push(line)
    }
  }
  if (cur) drafts.push(cur.join('\n'))
  drafts.unshift(block)
  archiveOldDrafts(drafts.splice(AUTO_KEEP))
  const intro = `- （dsh-tracks 自动抽的命令序列，审过再挪进上面的固定轨道；本段只留最近 ${AUTO_KEEP} 条，更早的已归档到 \`shared\\资料\\归档\\运维-自动轨道草稿-<月份>.md\`）`
  const before = raw.slice(0, at)
  let tail = raw.slice(end)
  if (tail && !tail.startsWith('\n')) tail = '\n' + tail
  const rebuilt = [header, '', intro, '', ...drafts.map((d) => d.trimEnd())].join('\n')
  return `${before}${rebuilt}\n${tail}`
}

function appendAutoDraft(cmds) {
  const file = trackFile()
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    raw = ''
  }
  const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const header = '## 自动轨道·待审'
  const block = [
    `- 自动轨道·${day} 草稿（${stamp} 抽的，审过挪进固定轨道）：`,
    ...cmds.map((c, i) => `  ${i + 1}. ${String(c).replace(/\s+/g, ' ').slice(0, 160)}`),
    '  ↳ 退回：没验证过的段落别当固定轨道用',
  ].join('\n')
  if (raw.includes(header)) {
    raw = rebuildAutoSection(raw, header, block)
  } else {
    raw =
      raw.replace(/\s*$/, '') +
      '\n\n' +
      header +
      `\n\n- （dsh-tracks 自动抽的命令序列，审过再挪进上面的固定轨道；本段只留最近 ${AUTO_KEEP} 条，更早的已归档到 \`shared\\资料\\归档\\运维-自动轨道草稿-<月份>.md\`）\n\n` +
      block +
      '\n'
  }
  atomicWriteFile(file, raw)
}

function flushAutoDraft(sessionId) {
  const buf = autoBuf.get(sessionId)
  if (!buf) return
  autoBuf.delete(sessionId)
  const cmds = buf.cmds.filter((c) => c && !AUTO_READONLY.test(c.trim())).slice(0, AUTO_MAX)
  if (cmds.length < AUTO_MIN) return
  try {
    appendAutoDraft(cmds)
    pluginLog(`自动铺轨：抽了 ${cmds.length} 条命令写进待审`)
  } catch (err) {
    pluginLog(`自动铺轨写草稿失败：${(err && err.stack) || err}`)
  }
}

// 给自测用的钩子（生产代码不依赖它）
export const autoDraft = {
  isShellTool,
  cmdOf,
  resultLooksOk,
  isReadonly: (cmd) => AUTO_READONLY.test(String(cmd || '').trim()),
  appendAutoDraft,
  flushAutoDraft,
  handlePostExecute,
}

export function run(args = {}) {
  const action = String(args.action || 'list').trim().toLowerCase()
  try {
    if (action === 'list') return listTracks()
    if (action === 'show') return showTrack(args.name)
    if (action === 'search') return searchTracks(args.query)
    if (action === 'add') return addTrack({ name: args.name, steps: args.steps, fallback: args.fallback, source: args.source })
    if (action === 'log') return logRun({ name: args.name, result: args.result, note: args.note })
    return { ok: false, error: `不认识的 action：${action}（可用 list/show/search/add/log）` }
  } catch (err) {
    pluginLog(`action=${action} 出错：${(err && err.stack) || err}`)
    return { ok: false, error: String((err && err.message) || err) }
  }
}

// ---------- 跑前查轨道（2026-12-10 master 定） ----------
// 轨道名和正文里的脚本/命令文件名当「指纹」，命令里出现就认为这事以前做过、有轨道。
// 命中后第一次 deny，把轨道全文交给模型；同一会话同一条轨道只拦一次。
const SCRIPT_RE = /[A-Za-z0-9_.\-\\/]+\.(?:ps1|cmd|bat|mjs|cjs|js|sh|py|exe)\b/gi
const guardSeen = new Map() // sid -> Set<轨道名>

/** 一条轨道的指纹：正文里的脚本/命令文件名（取 basename）+ 轨道名本身。 */
export function guardFingerprints(item) {
  const out = new Set()
  for (const m of String(item.text || '').match(SCRIPT_RE) || []) {
    const base = m.split(/[\\/]/).pop().toLowerCase()
    if (base && base.length >= 5) out.add(base)
  }
  const nm = String(item.name || '').trim().toLowerCase()
  if (nm.length >= 2) out.add(nm)
  return [...out]
}

/** 拿命令文本比对轨道，返回命中的那条（没有就 null）。
 *  2026-12-10 master 定「各功能用各自轨道、别每次搜全部」：
 *  ① 建倒排索引（脚本名 → 轨道），文件没变就复用，不重读不重解析；
 *  ② 命令里出现的文件名直接查表，不遍历轨道；
 *  ③ 同一个脚本名出现在多条轨道时，只归「正文里它出现位置最靠前」的那条，
 *     也就是这条轨道的主命令，跨功能不互相抢；
 *  ④ 通用运行时/检查工具（GENERIC_FP）不当判据。 */
const GENERIC_FP = new Set([
  'node.exe', 'python.exe', 'python', 'explorer.exe', 'wmic.exe', 'cmd.exe',
  'powershell.exe', 'pwsh.exe', 'pnpm.cjs', 'npm', 'main.py', 'index.js', 'xx.mjs', 'undefined',
  // 检查类通用工具：到处都在跑，拿来当轨道判据只会天天误拦
  'check-loaded.mjs', 'bom-check.mjs', 'path-check.mjs', 'scan-self.mjs'
])

const guardCache = { key: '', index: null }

function buildGuardIndex() {
  const file = trackFile()
  let st
  try {
    st = fs.statSync(file)
  } catch {
    return null
  }
  const key = `${file}|${st.mtimeMs}|${st.size}`
  if (guardCache.key === key && guardCache.index) return guardCache.index
  const parsed = parseTracks(loadLines(file))
  if (!parsed.ok) return null
  const byScript = new Map() // 脚本名 -> { track, pos }
  const names = []
  for (const it of parsed.items) {
    const nm = String(it.name || '').trim()
    if (nm && nm !== 'undefined') names.push({ lower: nm.toLowerCase(), track: it })
    let pos = 0
    for (const m of String(it.text || '').match(SCRIPT_RE) || []) {
      const base = m.split(/[\\/]/).pop().toLowerCase()
      if (base && base.length >= 5 && !GENERIC_FP.has(base)) {
        const cur = byScript.get(base)
        // 位置更靠前的赢：那个脚本才是这条轨道的主命令
        if (!cur || pos < cur.pos) byScript.set(base, { track: it, pos })
      }
      pos++
    }
  }
  const index = { byScript, names }
  guardCache.key = key
  guardCache.index = index
  return index
}

export function matchTrack(cmd) {
  const text = String(cmd || '').toLowerCase()
  if (!text) return null
  const index = buildGuardIndex()
  if (!index) return null
  // ① 命令里写了的文件名，直接查倒排（不遍历轨道）
  for (const m of String(cmd).match(SCRIPT_RE) || []) {
    const base = m.split(/[\\/]/).pop().toLowerCase()
    const hit = index.byScript.get(base)
    if (hit) return hit.track
  }
  // ② 命令里直接写了轨道名（中文名走这条）
  for (const n of index.names) {
    if (n.lower.length >= 2 && text.includes(n.lower)) return n.track
  }
  return null
}

/** tools/pre-execute 钩子：命中轨道且本会话没给过 → deny，reason 带轨道全文。 */
export function handlePreExecute(exec, next) {
  try {
    if (readConfig().guardBeforeRun === false) return next()
    const toolName = String(exec?.name || '')
    if (!isShellTool(toolName)) return next()
    const cmd = cmdOf(exec?.args)
    if (!cmd) return next()
    // 只读命令、以及本来就在查轨道的命令，不拦
    if (AUTO_READONLY.test(cmd.trim())) return next()
    if (/运维\.md|dsh-tracks|track\.mjs|\btrack\s+(list|show|search)\b/i.test(cmd)) return next()
    const hit = matchTrack(cmd)
    if (!hit) return next()
    const sid = String(exec?.agent?.session?.id || exec?.session?.id || exec?.sessionId || 'unknown')
    let seen = guardSeen.get(sid)
    if (!seen) {
      seen = new Set()
      guardSeen.set(sid, seen)
    }
    if (seen.has(hit.name)) return next()
    seen.add(hit.name)
    if (seen.size > 200) seen.clear()
    pluginLog(`跑前查轨道：拦下 ${toolName}（命中「${hit.name}」）`)
    return Promise.resolve({
      kind: 'deny',
      reason: [
        `这条命令撞上固定轨道「${hit.name}」，先照轨道走：`,
        '',
        hit.body.join('\n'),
        '',
        '看完按轨道重发命令。同一条轨道本会话只拦这一次，再发就放行。'
      ].join('\n')
    })
  } catch (e) {
    silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e)
    return next()
  }
}

// 工具执行后钩子的处理逻辑（抽出来是为了能单测「一定调 next」——2026-12-03 踩过不调 next 整条工具链挂掉）
function handlePostExecute(exec, result, next) {
  try {
    const toolName = exec?.name || exec?.tool?.name || ''
    if (isShellTool(toolName)) {
      const sid = String(exec?.session?.id || exec?.agent?.session?.id || exec?.sessionId || 'unknown')
      const cmd = cmdOf(exec?.args || exec?.arguments || exec?.input)
      if (cmd && resultLooksOk(result)) {
        let buf = autoBuf.get(sid)
        if (!buf) {
          buf = { cmds: [], timer: null }
          autoBuf.set(sid, buf)
        }
        buf.cmds.push(cmd)
        if (buf.cmds.length > 40) buf.cmds.shift()
        if (buf.timer) clearTimeout(buf.timer)
        buf.timer = setTimeout(() => flushAutoDraft(sid), AUTO_IDLE_MS)
        if (buf.timer.unref) buf.timer.unref()
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
  // 关键：必须把控制权交回下一环，否则整个工具链拿到 undefined
  if (typeof next === 'function') return next()
}

export function apply(ctx) {
  // ------------------------------------------------ 跑前查轨道（2026-12-10 master 定）
  // 「做以前做过的事，先看轨道」：命中轨道指纹的 shell 命令，第一次拦下来、
  // 把那条轨道全文当 reason 交回模型，同一会话同一条轨道看过就放行。
  // 以前这里写着「DSH 没有执行前拦截」，那是 2026-12-02 的判断，现在有 tools/pre-execute。
  try {
    if (readConfig().guardBeforeRun === false) pluginLog('跑前查轨道：配置 guardBeforeRun=false，不挂钩子')
    else ctx.on('tools/pre-execute', handlePreExecute)
  } catch (err) {
    pluginLog(`跑前查轨道没挂上：${(err && err.stack) || err}`)
  }

  // ------------------------------------------------ 自动铺轨（2026-12-03 master 定）
  // 监听工具执行：成功且非只读的 shell 命令攒进会话缓冲，空闲 45 秒后抽成待审草稿。
  try {
    if (readConfig().autoDraft === false) pluginLog('自动铺轨：配置 autoDraft=false，不挂钩子')
    else ctx.on('tools/post-execute', handlePostExecute)
  } catch (err) {
    pluginLog(`自动铺轨监听没挂上：${(err && err.stack) || err}`)
  }

  // ------------------------------------------------ 防重做钩子（2026-12-02 master 定）
  // 改插件源码后自动跑一遍 check-done（这功能以前做过没），结果塞回会话，不等谁提醒。
  // 注意：DSH 只有 tool/call 事件（事后），没有执行前拦截，所以是「改完立刻提示」，
  // 不假装能在写之前拦住。
  // 2026-12-18 master 定：不是「只查一次」，是「一次查完」——
  // 同一会话里连续改的多个插件文件先攒着，停手 2 秒后一起查（每个文件各查一遍、全部词命中），
  // 结果并成一条注入；同一个文件隔多久再改都照查，只是同批里的重复 path 合并。
  const _doneBatches = new Map()
  const _injectDone = (session, text) => {
    const msg = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'tracks-check-done', form: 'notice', summary: text.slice(0, 120) },
    }
    try {
      // 2026-12-12：新版 Session 上没有 inject/followup/status，这些在 Agent 上
      // （agent.followup = 下一轮，agent.inject = 下一步，不唤醒）。先找 Agent，再留旧 API 兜底。
      let agent = null
      try {
        if (session && session.agent && typeof session.agent === 'object') agent = session.agent
        if (!agent && typeof ctx.get === 'function') {
          const agents = ctx.get('agents')
          if (agents && typeof agents.get === 'function') agent = agents.get(String(session?.id || ''))
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
      if (agent && agent.status === 'idle' && typeof agent.followup === 'function') agent.followup(msg)
      else if (agent && typeof agent.inject === 'function') agent.inject(msg)
      else if (typeof session?.inject === 'function') session.inject(msg)
      else if (typeof session?.followup === 'function') session.followup(msg)
      else throw new Error('找不到可投递的 agent（agent.inject 与 session.inject 都不可用）')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
  }
  try {
    ctx.on('session/event', (session, event) => {
      try {
        if (!event || event.type !== 'tool/call') return
        const toolName = String(event.data?.name || '')
        if (toolName !== 'write' && toolName !== 'edit') return
        let args = {}
        try { args = JSON.parse(String(event.data?.arguments || '{}')) } catch { return }
        const filePath = String(args.file_path || args.path || '')
        if (!/[\\/]plugins[\\/]/.test(filePath)) return
        const parts = filePath.split(/[\\/]/)
        const at = parts.map((p) => p.toLowerCase()).lastIndexOf('plugins')
        const pluginName = String(parts[at + 1] || '')
        if (!pluginName) return
        const script = path.join(workspaceDir(), 'check-done.mjs')
        if (!fs.existsSync(script)) return
        const sid = String(session?.id || 'x')
        let b = _doneBatches.get(sid)
        if (!b) { b = { timer: null, files: new Map() }; _doneBatches.set(sid, b) }
        b.files.set(`${pluginName}/${path.basename(filePath)}`, { pluginName, filePath })
        if (b.timer) clearTimeout(b.timer)
        b.timer = setTimeout(() => {
          _doneBatches.delete(sid)
          const list = [...b.files.values()]
          const blocks = new Array(list.length).fill('')
          let pending = list.length
          list.forEach((f, i) => {
            const query = [f.pluginName.replace(/^dsh-/, ''), path.basename(f.filePath).replace(/\.[^.]+$/, '')]
              .filter(Boolean).join(' ')
            execFile(
              process.execPath,
              [script, query, `--exclude=${f.filePath}`],
              { cwd: workspaceDir(), timeout: 20000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
              (err, stdout) => {
                try {
                  const out = String(stdout || '').trim()
                  if (out && !/没查到/.test(out)) blocks[i] = `—— ${f.pluginName}/${path.basename(f.filePath)} ——\n${out.slice(0, 1400)}`
                } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
                pending -= 1
                if (pending > 0) return
                const body = blocks.filter(Boolean).join('\n\n')
                if (!body) return
                const names = list.map((f) => `${f.pluginName}/${path.basename(f.filePath)}`).join('、')
                const text = `[轨道·先查做过没] 刚改了 ${names}，自动一次查完「以前做过没」：\n\n${body}\n\n命中的话：该补的补、该改的改，别重做。\n\n[轨道·扫同类] 刚改的是插件代码：把这次的假设写成 A（如「停在家楼下但没看是不是在充电」）/B（如「在充电」），跑 node "${path.join(workspaceDir(), 'scan-assume.mjs')}" "<A>" "<B>"（默认扫 ~/.dsh/plugins 全部插件）——输出里 [缺闸] 的地方就是同一个假设还在别处的；一条条过完再报完成，别只修眼前那一处。\n\n[轨道·改完四样] 报完成前过一遍：①改的代码/插件位置 ②规则里对应那条要不要同步 ③selftest 加不加用例 ④causes.mjs 补一条因果边——缺哪样补哪样，别只改代码就报好了。`
                _injectDone(session, text)
              },
            )
          })
        }, 2000)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }
    })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tracks/index.js", e) }

  ctx.inject(['tools'], (toolCtx) => {
    try {
      toolCtx.tools.register({
        name: 'track',
        description:
          '【tracks·轨道】 固定轨道（运维页「固定轨道」小节）读写：action=list 列全部（名+一句话+行号）；show 看一条全文；' +
          'search 按关键词搜；add 补一条（name、steps 必填，fallback 选填，重名不重复加）；' +
          'log 记一次运行（name、result=成功/失败/部分，note 选填）。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'show', 'search', 'add', 'log'],
              description: '要做什么'
            },
            name: { type: 'string', description: '轨道名（show/add/log 用）' },
            query: { type: 'string', description: '搜索词（search 用）' },
            steps: { type: 'string', description: '做法，「起 → 站 → 终」那种（add 必填）' },
            fallback: { type: 'string', description: '走不通怎么退（add 选填）' },
            source: { type: 'string', description: '来源括注（add 选填，缺省 dsh-tracks）' },
            result: { type: 'string', enum: RESULTS, description: '这次结果（log 用）' },
            note: { type: 'string', description: '备注，一句话（log 选填）' }
          },
          required: ['action']
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_a, value) => [{ type: 'text', text: shortText(value) }]
        },
        async execute(args) {
          return run(args || {})
        }
      })
    } catch (err) {
      pluginLog(`注册 track 工具失败：${(err && err.stack) || err}`)
    }
  })

  // 每轮把轨道文件里的「## 硬约束」塞进系统提示：照 dsh-speak 的 systemPrompt.section。
  try {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      try {
        const prompt = promptCtx.get('systemPrompt')
        if (!prompt || typeof prompt.section !== 'function') return
        // 5 秒缓存，同一轮里拼多次提示只读一次文件。
        let cache = null
        const text = () => {
          recordHeartbeat('tracks')
          try {
            if (cache && Date.now() - cache.at < 5000) return cache.text
            cache = { text: hardRulesPrompt(), at: Date.now() }
            return cache.text
          } catch (err) {
            pluginLog(`硬约束注入失败：${(err && err.stack) || err}`)
            return ''
          }
        }
        promptCtx.effect(
          () => prompt.section({
            name: 'dsh-tracks-hard-rules',
            order: 166,
            // 2026-12-06 master 定：游玩/接管鱼世界的会话不注硬约束——那几条是插件运维、推仓库、子代理收尾，
            // 玩鱼世界用不上；红线由「鱼世界玩家版」人设自带。
            text: (context) => (isYuyuWakeSession(context?.agent?.session) || compactInjectOn() ? '' : text()),
          }),
          'dsh-tracks: 硬约束每轮注入'
        )
      } catch (err) {
        pluginLog(`接 systemPrompt 失败：${(err && err.stack) || err}`)
      }
    })
  } catch (err) {
    pluginLog(`挂 systemPrompt 注入没成：${(err && err.stack) || err}`)
  }
}
