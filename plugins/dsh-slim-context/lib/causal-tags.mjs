/**
 * 归档时打因果标签：从被剔除的消息里抽「因 → 果」。
 *
 * 纯本地规则，不调模型（省钱，2026-11-30 master 定）。
 * 抽不到就返回空数组，绝不编——宁可少一条边，也不写一条假的。
 *
 * 用法：
 *   import { extractCausalPairs } from './causal-tags.mjs'
 *   const pairs = extractCausalPairs(messages)   // [{cause, effect, tags, seq}]
 */

const MAX_LEN = 80

function clean(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
}

function clip(s) {
  const t = clean(s)
  return t.length <= MAX_LEN ? t : `${t.slice(0, MAX_LEN - 1)}…`
}

/** 规则表：每条给一个「因为…所以…」式的抽取器。顺序即优先级。 */
const RULES = [
  // 因为 A，所以 B ／ 由于 A，因此 B
  { re: /(?:因为|由于)([^，,。；;\n]{2,80})[，,]\s*(?:所以|因此|结果|害得)([^。；;\n]{2,80})/, tags: ['because', 'explicit'] },
  // A 导致 B ／ A 引起 B ／ A 害得 B
  { re: /([^，,。；;\n]{2,60}?)(?:导致|引起|害得|造成)([^。；;\n]{2,60})/, tags: ['cause-effect'] },
  // A，所以才 B ／ A，于是 B ／ A，因此 B
  { re: /([^，,。；;\n]{2,60})[，,]\s*(?:所以才|于是|因此)([^。；;\n]{2,60})/, tags: ['cause-effect'] },
  // 定了 A，然后 B（决定类）
  { re: /(?:定了|决定|定了要)([^，,。；;\n]{2,60})[，,]\s*(?:然后|之后|接着|就)([^。；;\n]{2,60})/, tags: ['decision'] },
  // 先 A，再 B（顺序因果）
  { re: /先([^，,。；;\n]{2,60})[，,]\s*(?:再|然后)([^。；;\n]{2,60})/, tags: ['sequence'] },
]

/** 从任意消息对象里抠出纯文本。 */
export function messageText(msg) {
  if (msg == null) return ''
  if (typeof msg === 'string') return msg
  // 兼容包装对象 { seq, message }：trim 和交接联想传的都是这种，以前没拆，
  // 结果裁完抽因果边一直是 0 条（2026-12-04 修）。
  if (msg.message && typeof msg.message === 'object') return messageText(msg.message)
  const out = []
  const push = (v) => {
    if (typeof v === 'string') out.push(v)
  }
  if (typeof msg.text === 'string') push(msg.text)
  if (typeof msg.content === 'string') push(msg.content)
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (typeof part === 'string') push(part)
      else if (part && typeof part === 'object') push(part.text)
    }
  }
  return clean(out.join(' '))
}

/**
 * 抽因果对。
 * @param {Array|string} input 消息数组（或一段文本）
 * @param {{maxPairs?: number}} [opts]
 * @returns {Array<{cause: string, effect: string, tags: string[], seq: number|null}>}
 */
export function extractCausalPairs(input, opts = {}) {
  const maxPairs = Number.isFinite(opts.maxPairs) ? opts.maxPairs : 12
  const items = Array.isArray(input)
    ? input
    : [{ text: typeof input === 'string' ? input : '', seq: null }]
  const pairs = []
  const seen = new Set()
  for (const item of items) {
    const text = messageText(item)
    if (!text) continue
    const seq = item && typeof item === 'object' && Number.isFinite(Number(item.seq)) ? Number(item.seq) : null
    for (const rule of RULES) {
      const m = rule.re.exec(text)
      if (!m) continue
      const cause = clip(m[1])
      const effect = clip(m[2])
      if (!cause || !effect) continue
      const key = `${cause}=>${effect}`
      if (seen.has(key)) continue
      seen.add(key)
      pairs.push({ cause, effect, tags: [...rule.tags], seq })
      if (pairs.length >= maxPairs) return pairs
      break // 一句话只按第一条命中的规则算，别重复抽
    }
  }
  return pairs
}

export const CAUSAL_RULE_COUNT = RULES.length
