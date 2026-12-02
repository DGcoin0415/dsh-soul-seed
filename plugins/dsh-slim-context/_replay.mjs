/**
 * 离线回放：把真实会话 JSONL 还原成「插件裁剪那一刻模型看到的派生消息」，再跑 planTrim。
 * 用法:
 *   node _replay.mjs <sessionDirName> [<sessionDirName> ...]
 *   node _replay.mjs --root <会话根目录> <sessionDirName> ...
 *   node _replay.mjs            # 不给名字 = 扫 ~/.dsh/sessions 下所有工作区的全部会话
 *
 * 2026-11-28 改：会话目录名不再写死 im 的 slug。默认根目录是 ~/.dsh/sessions，
 * 名字会在所有工作区目录下找（`<root>/<工作区>/<会话目录>/session.v4.jsonl.zstd`），
 * 所以别的工作区 / 子代理会话也能直接回放。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const ASAR = 'F:\\dafeiyu\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\'
const { deriveEventMessage } = await import('file:///' + ASAR.replace(/\\/g, '/') + 'dsh-session/lib/index.js')
const { planTrim, classify, messageChars, DEFAULTS } = await import('./lib/plan.mjs')

const DEFAULT_ROOT = process.env.DSH_SESSIONS_ROOT || path.join(os.homedir(), '.dsh', 'sessions')
const SESSION_FILE = 'session.v4.jsonl.zstd'
const WORK = path.join(import.meta.dirname, '.replay')
fs.mkdirSync(WORK, { recursive: true })

const SURFACE = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])

function decode(file) {
  const buf = fs.readFileSync(file)
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i)
  }
  const chunks = []
  for (let f = 0; f < starts.length; f++) {
    const slice = buf.subarray(starts[f], f + 1 < starts.length ? starts[f + 1] : buf.length)
    try { chunks.push(zlib.zstdDecompressSync(slice)) } catch {
      for (let cut = 1; cut <= 8; cut++) {
        try { chunks.push(zlib.zstdDecompressSync(slice.subarray(0, slice.length - cut))); break } catch { /* next */ }
      }
    }
  }
  return Buffer.concat(chunks).toString('utf8').split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

/** 还原裁剪前的 surface：去掉插件自己插的替换节点，剩下的按日志顺序排 */
function preTrimMessages(events) {
  const out = []
  for (const ev of events) {
    if (!SURFACE.has(ev.type)) continue
    if (ev.type === 'developer/message' && ev.data?.message?.source?.kind === 'slim-context') continue
    if (ev.surfaceOp && ev.surfaceOp.op === 'replace') continue
    let msg
    try { msg = deriveEventMessage(ev) } catch { continue }
    if (!msg) continue
    out.push({ seq: ev.seq, msg })
  }
  return out
}

function turnsOf(messages) {
  return messages.map(classify).filter(k => k === 'user').length
}

function analyze(sessionDir, cfg, label) {
  const file = path.join(sessionDir, SESSION_FILE)
  const events = decode(file)
  const rows = preTrimMessages(events)
  const messages = rows.map(r => r.msg)
  const plan = planTrim(messages, cfg)
  // 保留了几轮真人对话
  let keptTurns = 0, keptTurnChars = 0, totalTurnChars = 0, droppedTurns = 0
  const kinds = plan.kinds
  let curTurnKept = null
  for (let i = 0; i < messages.length; i++) {
    if (kinds[i] === 'user') {
      if (curTurnKept === true) keptTurns++
      curTurnKept = !!plan.keep[i]
    }
  }
  if (curTurnKept === true) keptTurns++
  for (let i = 0; i < messages.length; i++) {
    if (kinds[i] === 'user' && !plan.keep[i]) droppedTurns++
  }
  // 保留的「非 always」正文字数 = plan.keptChars
  const keptMsgs = messages.filter((_, i) => plan.keep[i])
  const keptToolChars = keptMsgs.filter(m => classify(m) === 'tool').reduce((a, m) => a + messageChars(m), 0)
  const totalChars = messages.filter((m) => !['system', 'injected', 'placeholder'].includes(classify(m)))
    .reduce((a, m) => a + messageChars(m), 0)
  return {
    dir: path.basename(sessionDir),
    workspace: path.basename(path.dirname(sessionDir)),
    label,
    surfaceMessages: messages.length,
    realTurns: turnsOf(messages),
    totalChars,
    plan: {
      kept: plan.keptCount,
      dropped: plan.droppedCount,
      runs: plan.runs.length,
      after: plan.keptCount + plan.runs.length,
    },
    keptTurns,
    droppedTurns,
    keptChars: plan.keptChars,
    keptToolChars,
  }
}

const argv = process.argv.slice(2)
let SESS_ROOT = DEFAULT_ROOT
const targets = []
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--root' && i + 1 < argv.length) { SESS_ROOT = path.resolve(argv[++i]); continue }
  if (argv[i].startsWith('--root=')) { SESS_ROOT = path.resolve(argv[i].slice('--root='.length)); continue }
  targets.push(argv[i])
}

/** 在所有工作区目录下找这个会话目录（也可以直接给绝对路径）。 */
function findSessionDir(name) {
  if (path.isAbsolute(name) && fs.existsSync(path.join(name, SESSION_FILE))) return name
  const direct = path.join(SESS_ROOT, name)
  if (fs.existsSync(path.join(direct, SESSION_FILE))) return direct
  let entries = []
  try { entries = fs.readdirSync(SESS_ROOT, { withFileTypes: true }) } catch { return direct }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(SESS_ROOT, entry.name, name)
    if (fs.existsSync(path.join(candidate, SESSION_FILE))) return candidate
  }
  return direct
}

/** 不给会话名 = 扫会话根目录下所有工作区的全部会话。 */
function discoverAll() {
  const found = []
  let entries = []
  try { entries = fs.readdirSync(SESS_ROOT, { withFileTypes: true }) } catch { return found }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const wsDir = path.join(SESS_ROOT, entry.name)
    let sessions = []
    try { sessions = fs.readdirSync(wsDir, { withFileTypes: true }) } catch { continue }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const dir = path.join(wsDir, session.name)
      if (fs.existsSync(path.join(dir, SESSION_FILE))) found.push(dir)
    }
  }
  return found
}

const OLD = { ...DEFAULTS, recentTurns: 8, maxChars: 20000, keepLastTool: true, placeholder: true, maxMessages: 0 }
const sessionDirs = targets.length ? targets.map(findSessionDir) : discoverAll()
if (sessionDirs.length === 0) {
  console.error(`没找到会话：${SESS_ROOT}`)
  process.exit(1)
}
for (const dir of sessionDirs) {
  try {
    const r = analyze(dir, OLD, 'old(maxChars=20000)')
    console.log(JSON.stringify(r, null, 2))
  } catch (error) {
    console.error(`跳过 ${dir}：${error?.message ?? error}`)
  }
}
