/**
 * dsh-slim-context · 归档：被裁掉的原消息按天追加进 jsonl，一条不丢。
 * 文件：<archiveDir>/dropped-YYYYMMDD.jsonl
 * 每行：{ ts, sessionId, seq, reason, message }
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export function dropFileName(dir, date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return path.join(dir, `dropped-${y}${m}${d}.jsonl`)
}

function nowIso() {
  return new Date().toISOString()
}

/**
 * 追加归档。写失败重试一次，再失败抛错（调用方只记日志，不阻断请求）。
 * @param {{dir:string, sessionId:string, entries:Array<{seq:number, reason?:string, message:object}>}} input
 * @returns {{file:string, count:number}}
 */
/** 只留聊天：工具回传丢掉，只保留对话文本 + 工具名和一小段参数（2026-12-01 master 定） */
/**
 * 一周后压成 zst（2026-12-01 master 定）：老于 N 天的 dropped-*.jsonl 压成 .zst 再删原文件。
 * 只动纯数据文件，失败就跳过、不阻断启动。
 */
export function compressOldDropped(dir, { days = 7, minBytes = 1024, now = Date.now() } = {}) {
  const out = { compressed: [], skipped: [], errors: [] }
  try {
    if (!dir || !fs.existsSync(dir)) return out
    const cutoff = now - Number(days) * 24 * 3600 * 1000
    for (const name of fs.readdirSync(dir)) {
      if (!/^dropped-.*\.jsonl$/i.test(name)) continue
      const src = path.join(dir, name)
      try {
        const st = fs.statSync(src)
        if (st.size < Number(minBytes)) { out.skipped.push(name); continue }
        if (st.mtimeMs > cutoff) { out.skipped.push(name); continue }
        const dst = `${src}.zst`
        if (fs.existsSync(dst)) { fs.rmSync(src, { force: true }); out.compressed.push({ name, existed: true }); continue }
        const buf = fs.readFileSync(src)
        const z = zlib.zstdCompressSync ? zlib.zstdCompressSync(buf) : zlib.deflateSync(buf)
        fs.writeFileSync(dst, z)
        if (fs.statSync(dst).size > 0) fs.rmSync(src, { force: true })
        out.compressed.push({ name, before: st.size, after: fs.statSync(dst).size })
      } catch (e) {
        out.errors.push(`${name}: ${e?.message || e}`)
      }
    }
  } catch (e) {
    out.errors.push(String(e?.message || e))
  }
  return out
}

/** 归档前脱敏（2026-12-05 master 定）：密钥、令牌、口令不进归档文件。 */
const SECRET_RULES = [
  [/sk-[A-Za-z0-9]{16,}/g, 'sk-[已脱敏]'],
  [/Bearer\s+[A-Za-z0-9._\-]{16,}/g, 'Bearer [已脱敏]'],
  [/((?:密码|口令|api[_-]?key|token|secret|password|passwd)\s*[:=：]\s*)[^\s,，;；"']{6,}/gi, '$1[已脱敏]'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[已脱敏]'],
]
export function redactSecrets(text) {
  let s = String(text ?? '')
  for (const [re, to] of SECRET_RULES) s = s.replace(re, to)
  return s
}

/** 递归脱敏（对象/数组/字符串都覆盖），给非 slim 归档路径用。 */
export function redactDeep(value) {
  if (typeof value === 'string') return redactSecrets(value)
  if (Array.isArray(value)) return value.map(redactDeep)
  if (value && typeof value === 'object') {
    const out = {}
    for (const k of Object.keys(value)) out[k] = redactDeep(value[k])
    return out
  }
  return value
}

export function slimMessage(message, cfg = {}) {
  const argLimit = Number(cfg.argLimit) || 200
  const resultLimit = Number(cfg.resultLimit) || 200
  const cut = (s, n) => {
    const t = String(s ?? '')
    return t.length > n ? `${t.slice(0, n)}…[截断 ${t.length - n} 字]` : t
  }
  try {
    if (!message || typeof message !== 'object') return message
    const role = message.role || message.type || 'unknown'
    const parts = Array.isArray(message.content) ? message.content : []
    const texts = []
    const tools = []
    if (typeof message.content === 'string') texts.push(message.content)
    for (const p of parts) {
      if (!p || typeof p !== 'object') continue
      if (p.type === 'text' && p.text) texts.push(p.text)
      else if (p.type === 'tool_call' || p.type === 'tool-call') {
        tools.push({ name: p.name || p.toolName || '?', args: cut(JSON.stringify(p.arguments || p.input || {}), argLimit) })
      } else if (p.type === 'tool_result' || p.type === 'tool-result') {
        const raw = typeof p.content === 'string' ? p.content : JSON.stringify(p.content ?? '')
        tools.push({ name: p.toolName || p.name || '结果', result: cut(raw, resultLimit) })
      }
    }
    if (Array.isArray(message.tool_calls)) {
      for (const c of message.tool_calls) {
        tools.push({ name: c?.function?.name || '?', args: cut(c?.function?.arguments, argLimit) })
      }
    }
    if (typeof message.content === 'string' && message.tool_calls) {
      // OpenAI 风格：正文在 content，调用在 tool_calls
    }
    return { role, content: [{ type: 'text', text: redactSecrets(texts.join('\n')).slice(0, 4000) }], tools: tools.map((t) => ({ ...t, args: redactSecrets(t.args), result: redactSecrets(t.result) })) }
  } catch {
    return { role: 'unknown', text: '[无法解析]', tools: [] }
  }
}

export function appendDropped({ dir, sessionId, entries, slim = true }) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) return { file: '', count: 0 }
  const file = dropFileName(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const ts = nowIso()
  const payload = list.map(entry => JSON.stringify({
    ts,
    sessionId: String(sessionId ?? 'unknown'),
    seq: entry.seq,
    reason: entry.reason || '',
    message: slim ? slimMessage(entry.message) : redactDeep(entry.message),
  }) + '\n').join('')
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.appendFileSync(file, payload, 'utf8')
      return { file, count: list.length }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}
