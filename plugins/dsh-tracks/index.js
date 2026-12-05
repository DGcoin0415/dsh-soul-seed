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
  maxChars: 900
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

function appendAutoDraft(cmds) {
  const file = trackFile()
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    raw = ''
  }
  const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  const day = stamp.slice(0, 10)
  const header = '## 自动轨道·待审'
  const block = [
    `- 自动轨道·${day} 草稿（${stamp} 抽的，审过挪进固定轨道）：`,
    ...cmds.map((c, i) => `  ${i + 1}. ${String(c).replace(/\s+/g, ' ').slice(0, 160)}`),
    '  ↳ 退回：没验证过的段落别当固定轨道用',
  ].join('\n')
  const idx = raw.indexOf(header)
  if (idx >= 0) {
    const end = raw.indexOf('\n', idx)
    raw = end === -1 ? raw + '\n' + block : raw.slice(0, end + 1) + '\n' + block + raw.slice(end + 1)
  } else {
    raw =
      raw.replace(/\s*$/, '') +
      '\n\n' +
      header +
      '\n\n- （dsh-tracks 自动抽的命令序列，审过再挪进上面的固定轨道）\n\n' +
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
  } catch {}
  // 关键：必须把控制权交回下一环，否则整个工具链拿到 undefined
  if (typeof next === 'function') return next()
}

export function apply(ctx) {
  // ------------------------------------------------ 自动铺轨（2026-12-03 master 定）
  // 监听工具执行：成功且非只读的 shell 命令攒进会话缓冲，空闲 45 秒后抽成待审草稿。
  try {
    ctx.on('tools/post-execute', handlePostExecute)
  } catch (err) {
    pluginLog(`自动铺轨监听没挂上：${(err && err.stack) || err}`)
  }

  // ------------------------------------------------ 防重做钩子（2026-12-02 master 定）
  // 改插件源码后自动跑一遍 check-done（这功能以前做过没），结果塞回会话，不等谁提醒。
  // 注意：DSH 只有 tool/call 事件（事后），没有执行前拦截，所以是「改完立刻提示」，
  // 不假装能在写之前拦住。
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
        const query = [pluginName.replace(/^dsh-/, ''), path.basename(filePath).replace(/\.[^.]+$/, '')]
          .filter(Boolean).join(' ')
        execFile(
          process.execPath,
          [script, query],
          { cwd: workspaceDir(), timeout: 20000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
          (err, stdout) => {
            try {
              const out = String(stdout || '').trim()
              if (!out || /没查到/.test(out)) return
              const text = `[轨道·先查做过没] 刚改了 ${pluginName}/${path.basename(filePath)}，自动查了一遍「以前做过没」：\n\n${out.slice(0, 1400)}\n\n命中的话：该补的补、该改的改，别重做。`
              const msg = {
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text }],
                source: { kind: 'tracks-check-done', form: 'notice', summary: text.slice(0, 120) },
              }
              try {
                if (session?.status === 'idle') session.followup(msg)
                else session.inject(msg)
              } catch {}
            } catch {}
          },
        )
      } catch {}
    })
  } catch {}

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
          () => prompt.section({ name: 'dsh-tracks-hard-rules', order: 166, text }),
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
