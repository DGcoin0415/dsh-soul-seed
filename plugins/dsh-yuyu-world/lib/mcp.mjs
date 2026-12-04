/**
 * 鱼世界 · MCP 网络层模块（2026-12-03 master 定：插件按模块拆）
 *
 * 当前先拆「解析层」：响应体解析、内容提取、HTTP 错误。
 * 状态管理（session/就绪）、postRpc、callMcpTool 仍留在 index.js，后续再搬。
 */

export class McpHttpError extends Error {
  constructor(status, body, truncate) {
    super(`鱼的世界 HTTP ${status}：${truncate(body, 300) || '（空响应）'}`)
    this.status = status
  }
}

/** 解析响应体：可能是纯 JSON，也可能是 SSE（data: 行）。 */
export function parseMcpBody(text, truncate = (s, n) => String(s).slice(0, n)) {
  const body = String(text == null ? '' : text).trim()
  if (!body) return null
  const tryJson = (s) => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  }
  const direct = tryJson(body)
  if (direct !== undefined) return direct

  // 按 SSE 事件块切：连续 data: 行属于同一个事件
  const events = []
  let cur = []
  const flush = () => {
    if (cur.length) {
      events.push(cur.join('\n'))
      cur = []
    }
  }
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('data:')) cur.push(line.slice(5).trimStart())
    else if (line.trim() === '') flush()
    else if (line.startsWith('event:') || line.startsWith('id:') || line.startsWith('retry:')) continue
    else if (cur.length) cur.push(line)
  }
  flush()

  for (const ev of events) {
    const parsed = tryJson(ev)
    if (parsed !== undefined) return parsed
  }
  // 兜底：逐条 data: 行单独试
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const parsed = tryJson(line.slice(5).trim())
    if (parsed !== undefined) return parsed
  }
  throw new Error(`鱼的世界返回的不是合法 JSON：${truncate(body, 300)}`)
}

/** 从 tools/call 结果里抽文本；isError 时抛。 */
export function extractContent(result, truncate = (s, n) => String(s).slice(0, n)) {
  const res = result && typeof result === 'object' ? result : {}
  const parts = Array.isArray(res.content) ? res.content : []
  const texts = parts
    .filter((p) => p && p.type === 'text')
    .map((p) => String(p.text == null ? '' : p.text))
  let out = texts.join('\n').trim()
  if (!out) {
    try {
      out = JSON.stringify(res)
    } catch {
      out = String(res)
    }
  }
  if (res.isError) {
    throw new Error(`鱼的世界工具执行失败：${truncate(out, 800) || '（无说明）'}`)
  }
  return out
}
