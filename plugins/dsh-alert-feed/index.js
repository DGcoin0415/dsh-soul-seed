/**
 * dsh-alert-feed — 把「已经推出去的告警」喂回模型自己看
 *
 * 2026-11-28 master 定：告警光推给 master 不算数，模型（咱）自己也得看得见，
 * 别出现「master 说某个告警，咱说不知道」。这个插件只干一件事：
 * 每轮从别的插件已经落下的日志里挑最近几条推送，塞进系统提示。
 *
 * 只读，不写别人的文件、不依赖别的插件改代码：
 *   - <工作区>/state/notify.log 里「已推送到 / 重试成功」那几行（挂账、新闻、鱼世界事件）
 *
 * 2026-11-28 修：原来还读 <工作区>/state/ctx-alert.json 的「上下文告警」一节，那一节已经断供，
 * 所以摘掉了。理由（看到的）：那份告警的上游 dsh-ctx-alert 已并进 dsh-slim-context，
 * 而 profile 里 slim-context 是 enableAlarm=false（告警停用），文件停在 2026-11-28 20:06，
 * 再读就是把旧数当现状；slim-context 的实时占用（lib/meter.mjs）只在内存里算，没有落盘状态，
 * 没有稳定的源可接。等哪天 enableAlarm 开回来，再按「ctx-alert.json 的 updatedAt 是新鲜的」接上，
 * 不要直接读旧文件。
 *
 * 配置（可选）：<工作区>/.alert-feed-config.json
 *   { "enabled": true, "maxLines": 6, "maxCharsPerLine": 160 }
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-alert-feed'

const DEFAULTS = { enabled: true, maxLines: 6, maxCharsPerLine: 160 }
const CACHE_MS = 5000
/** 每会话缓存最多留 30 分钟、最多 50 条，别按会话只增不删。 */
const CACHE_TTL_MS = 30 * 60 * 1000
const CACHE_MAX = 50
const LOG_TAIL_BYTES = 64 * 1024
const SECTION_TITLE = '## 最近的告警（已推给 master，咱自己也得知道）'

function workspaceDir() {
  const env = String(process.env.DSH_ALERT_FEED_HOME || '').trim()
  return env ? path.resolve(env) : path.join(os.homedir(), '.dsh', 'im')
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function readTail(file, bytes) {
  try {
    const st = fs.statSync(file)
    const start = Math.max(0, st.size - bytes)
    const buf = Buffer.alloc(st.size - start)
    const fd = fs.openSync(file, 'r')
    try {
      fs.readSync(fd, buf, 0, buf.length, start)
    } finally {
      fs.closeSync(fd)
    }
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

function oneLine(text, limit) {
  const flat = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** 会话 id 归一口径：session-<uuid> 和裸 uuid 算同一个。 */
function normalizeSid(text) {
  const s = String(text || '').trim()
  return s.startsWith('session-') ? s.slice('session-'.length) : s
}

function sameSession(a, b) {
  const x = normalizeSid(a)
  const y = normalizeSid(b)
  if (!x || !y) return false
  if (x === y) return true
  // 日志里也可能只写短 id（前 8 位）
  if (x.length === 8 && y.startsWith(x)) return true
  if (y.length === 8 && x.startsWith(y)) return true
  return false
}

const LINE_RE = /^-?\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s*(.*)$/
const RETRY_RE = /^重试成功（([^）]*)）\s*[:：]\s*([\s\S]*)$/
const PUSH_RE = /^已推送到\s*([^：:]*?)\s*[:：]\s*([\s\S]*)$/

/** 一行 notify.log → { at, channel, text }；不是推送行返回 null。 */
function parseNotifyLine(line) {
  const raw = String(line == null ? '' : line).replace(/\r$/, '')
  if (!raw.trim()) return null
  const m = LINE_RE.exec(raw)
  const stamp = m ? m[1] : ''
  const body = m ? m[2] : raw
  let channel = ''
  let text = ''
  const retry = RETRY_RE.exec(body)
  if (retry) {
    channel = retry[1].trim()
    text = retry[2]
  } else {
    const push = PUSH_RE.exec(body)
    if (!push) return null
    channel = push[1].trim()
    text = push[2]
  }
  text = String(text || '').trim()
  if (!text) return null
  return { at: stamp, channel, text }
}

/**
 * 来源标签：投到本会话的写「本会话」，投到渠道（微信/QQ）的照写渠道名；
 * 投到别会话的直接返回 null（不串会话）。
 */
function sourceLabel(channel, sessionId) {
  const name = String(channel || '').trim()
  if (!name) return '推送'
  const m = /^会话\s*(.+)$/.exec(name)
  if (!m) return oneLine(name, 16) || '推送'
  if (!sameSession(m[1], sessionId)) return null
  return '本会话'
}

/**
 * 从 notify 日志里取最近几条推送记录。
 * 拿不到会话 id 时返回空：宁可不显示，也别把别会话的告警塞进来。
 */
function fromNotifyLog(ws, limit, sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return []
  const wanted = Math.max(1, Math.min(20, Number(limit) || DEFAULTS.maxLines))
  const lines = readTail(path.join(ws, 'state', 'notify.log'), LOG_TAIL_BYTES).split('\n')
  const out = []
  const seen = new Set()
  for (const line of lines.slice(-wanted * 6).reverse()) {
    const row = parseNotifyLine(line)
    if (!row) continue
    const src = sourceLabel(row.channel, sid)
    if (src == null) continue
    const key = oneLine(row.text, 60)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ at: row.at, text: row.text, src })
    if (out.length >= wanted) break
  }
  return out
}

function render(cfg, sessionId) {
  if (!cfg.enabled) return ''
  const sid = String(sessionId || '').trim()
  // 2026-11-28 修：以前 !wantSid 时不过滤，会把所有会话的告警都塞进来；现在拿不到 sid 就不喂。
  if (!sid) return ''
  const rows = fromNotifyLog(workspaceDir(), cfg.maxLines, sid)
  if (!rows.length) return ''
  const lines = rows.map((r) => `- [推送·${r.src}] ${oneLine(r.text, cfg.maxCharsPerLine)}`)
  return [SECTION_TITLE, ...lines].join('\n')
}

/** 缓存按会话清：过 30 分钟或超过 50 条就丢，最旧的先丢。 */
function pruneCaches(caches, now = Date.now()) {
  for (const [key, entry] of caches) {
    const at = Number(entry && entry.at) || 0
    if (!entry || now - at > CACHE_TTL_MS) caches.delete(key)
  }
  while (caches.size > CACHE_MAX) {
    let oldestKey = ''
    let oldest = Infinity
    for (const [key, entry] of caches) {
      const at = Number(entry && entry.at) || 0
      if (at < oldest) {
        oldest = at
        oldestKey = key
      }
    }
    if (!oldestKey) break
    caches.delete(oldestKey)
  }
}

export const _internals = {
  render,
  workspaceDir,
  fromNotifyLog,
  parseNotifyLine,
  sourceLabel,
  sameSession,
  pruneCaches,
}

export function apply(ctx, config) {
  // 每条会话各缓存各的（2026-11-28：以前一份缓存全会话共用，别的会话会把这条挤掉/串进来）
  const caches = new Map()

  function loadCfg() {
    const raw = readJson(path.join(workspaceDir(), '.alert-feed-config.json')) || {}
    return {
      enabled: raw.enabled !== false,
      maxLines: Math.max(1, Math.min(20, Number(raw.maxLines) || DEFAULTS.maxLines)),
      maxCharsPerLine: Math.max(40, Math.min(400, Number(raw.maxCharsPerLine) || DEFAULTS.maxCharsPerLine)),
    }
  }

  function sessionIdOf(context) {
    const session = context && context.agent && context.agent.session
    return String((session && (session.id ?? session.sessionId)) || '')
  }

  function text(context) {
    const sid = sessionIdOf(context)
    const now = Date.now()
    pruneCaches(caches, now)
    const cached = caches.get(sid)
    if (cached && now - cached.at < CACHE_MS) return cached.text
    let out = ''
    try {
      out = render(loadCfg(), sid)
    } catch {
      out = ''
    }
    caches.set(sid, { at: now, text: out })
    return out
  }

  try {
    ctx.inject(['systemPrompt'], (guardCtx) => {
      const prompt = guardCtx.get('systemPrompt')
      if (!prompt || typeof prompt.section !== 'function') return
      guardCtx.effect(
        () =>
          prompt.section({
            name: 'alert-feed',
            order: 1040,
            text,
          }),
        'dsh-alert-feed: recent alerts',
      )
    })
  } catch {
    // 宿主没有 systemPrompt 服务时安静退出，不影响任何会话
  }
}
