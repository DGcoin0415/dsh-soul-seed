/**
 * dsh-content-guard · normalize —— 纯函数，不碰会话、不写盘，能单独测。
 *
 * 要解决的事（2026-12-13）：
 *   新版 DSH 的 `dsh-llm-deepseek` 在把消息送模型前会调
 *   `message.content.some(...)`（找 tool-addition / tool-removal 块）。
 *   只要有一条消息的 content 是**字符串**，这句就抛
 *   `content.some is not a function`，整个 compact（压缩）那一步就废了，
 *   而且会反复重试、每次白烧 token。
 *
 * 历史里扫不出这种消息（32 个会话全干净），所以它是**运行时临时构造**的。
 * 与其去追是谁塞的，不如在送模型前统一兜住：
 *   content 不是数组 → 包成 [{ type:'text', text }]
 *
 * 原则：只把「非数组」修成数组，已经是数组的一个字节都不动（保住前缀缓存）。
 */

/**
 * 把一条内容的 content 规整成数组。
 * @param {unknown} content
 * @returns {{ content: Array<object>, changed: boolean }}
 */
export function normalizeContent(content) {
  if (Array.isArray(content)) return { content, changed: false }
  if (typeof content === 'string') {
    return { content: content ? [{ type: 'text', text: content }] : [], changed: true }
  }
  if (content === undefined || content === null) {
    return { content: [], changed: true }
  }
  let text = ''
  try {
    text = typeof content === 'object' ? JSON.stringify(content) : String(content)
  } catch {
    text = ''
  }
  return { content: text ? [{ type: 'text', text }] : [], changed: true }
}

/**
 * 规整一组消息。
 * @param {unknown} messages
 * @returns {{ messages: Array<object>, fixed: number }}
 */
export function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return { messages, fixed: 0 }
  let fixed = 0
  const out = []
  for (const m of messages) {
    if (!m || typeof m !== 'object') { out.push(m); continue }
    const r = normalizeContent(m.content)
    if (!r.changed) { out.push(m); continue }
    fixed += 1
    out.push({ ...m, content: r.content })
  }
  return fixed ? { messages: out, fixed } : { messages, fixed: 0 }
}
