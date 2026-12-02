/**
 * dsh-slim-context · prefix —— 稳定前缀模板 / 分段 hash
 *
 * 2026-11-28 21:13 master 定：
 *   把「永远不变的前缀」抽成模板：system prompt + 每轮注入块（根页/说话规矩/人设卡/记忆）
 *   + 工具定义，顺序固定。压缩时只动模板之后的对话区，占位也只进对话区；
 *   占位文案确定性（不带时间戳、不带随机 id、不带「第几次压缩」），同一段内容压两次字节一致。
 *
 * 这里是纯函数：切模板段 / 占位段 / 对话段，算每段的 hash 和字数。
 * 工具定义（tools schema）不在 messages 里，靠「模板永远在最前、压缩不插队」保证顺序。
 */
import { createHash } from 'node:crypto'
import { classify, messageChars } from './plan.mjs'

export const PREFIX_DEFAULTS = {
  stablePrefixTemplate: true,
  prefixTemplateMaxChars: 12000,
}

export function normalizePrefix(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const cfg = { ...PREFIX_DEFAULTS }
  for (const key of Object.keys(PREFIX_DEFAULTS)) {
    if (src[key] !== undefined) cfg[key] = src[key]
  }
  cfg.stablePrefixTemplate = cfg.stablePrefixTemplate !== false
  cfg.prefixTemplateMaxChars = Math.max(1000, Number(cfg.prefixTemplateMaxChars) || 12000)
  return cfg
}

/** 发出去的「字节」只跟角色/内容有关：id 不进 hash（随机 id 不该影响前缀缓存） */
export function canonicalMessage(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return {
    role: message?.role || '',
    source: message?.source?.kind || '',
    toolCallId: message?.toolCallId || '',
    content,
  }
}

export function hashSegment(messages) {
  const list = Array.isArray(messages) ? messages : []
  return createHash('sha256').update(JSON.stringify(list.map(canonicalMessage))).digest('hex')
}

/**
 * 切出开头的稳定模板：连续 system / 注入块（真 user 之前的那些）。
 * 超过 prefixTemplateMaxChars 时只取前段（整条切，不切半条消息）。
 * @returns {{template:Array, templateChars:number, templateEnd:number, truncated:boolean,
 *            rest:Array, restChars:number}}
 */
export function splitStablePrefix(messages, options = {}) {
  const cfg = { ...PREFIX_DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const maxChars = Math.max(0, Number(cfg.prefixTemplateMaxChars) || 0)
  const template = []
  let chars = 0
  let truncated = false
  for (let i = 0; i < list.length; i++) {
    const kind = classify(list[i])
    if (kind !== 'system' && kind !== 'injected') break
    const size = messageChars(list[i])
    if (maxChars > 0 && chars + size > maxChars && template.length > 0) { truncated = true; break }
    template.push(list[i])
    chars += size
    if (maxChars > 0 && chars >= maxChars) {
      truncated = i + 1 < list.length && (classify(list[i + 1]) === 'system' || classify(list[i + 1]) === 'injected')
      break
    }
  }
  const rest = list.slice(template.length)
  return {
    template,
    templateChars: chars,
    templateEnd: template.length,
    truncated,
    rest,
    restChars: rest.reduce((sum, msg) => sum + messageChars(msg), 0),
  }
}

/**
 * 把一份消息切成三段：模板段 / 占位段 / 对话段（占位 = 插件插的 developer 占位）。
 * 占位可能散在对话区中间，这里只做归类，不改顺序。
 */
export function segmentMessages(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : []
  const prefix = splitStablePrefix(list, options)
  const placeholders = []
  const dialogue = []
  for (const message of prefix.rest) {
    if (classify(message) === 'placeholder') placeholders.push(message)
    else dialogue.push(message)
  }
  const chars = (arr) => arr.reduce((sum, msg) => sum + messageChars(msg), 0)
  return {
    template: prefix.template,
    templateChars: prefix.templateChars,
    templateEnd: prefix.templateEnd,
    templateTruncated: prefix.truncated,
    placeholders,
    placeholderChars: chars(placeholders),
    dialogue,
    dialogueChars: chars(dialogue),
    totalChars: chars(list),
  }
}

/**
 * 一次压缩的「缓存代价」估算：
 * 模板段没变 → 模板以内的缓存还能用；模板之后第一个变化点起到末尾，都要重算。
 * @param {Array} before 压缩前消息
 * @param {Array} after  压缩后消息
 * @param {object} [options]
 * @returns {{templateChars:number, templateHashBefore:string, templateHashAfter:string,
 *            templateStable:boolean, firstChangedIndex:number, recalcChars:number,
 *            recalcTokens:number, totalCharsBefore:number, templateShare:number}}
 */
export function compressionCost(before, after, options = {}) {
  const b = Array.isArray(before) ? before : []
  const a = Array.isArray(after) ? after : []
  const segB = segmentMessages(b, options)
  const segA = segmentMessages(a, options)
  const templateStable = hashSegment(segB.template) === hashSegment(segA.template)

  // 找模板之后第一个不一致的位置（按 canonical 字节比）
  const tailB = b.slice(segB.templateEnd)
  const tailA = a.slice(segA.templateEnd)
  let firstChanged = 0
  while (firstChanged < tailB.length && firstChanged < tailA.length
    && JSON.stringify(canonicalMessage(tailB[firstChanged])) === JSON.stringify(canonicalMessage(tailA[firstChanged]))) {
    firstChanged++
  }
  const recalcChars = tailA.slice(firstChanged).reduce((sum, msg) => sum + messageChars(msg), 0)
  const totalBefore = b.reduce((sum, msg) => sum + messageChars(msg), 0)
  return {
    templateChars: segB.templateChars,
    templateHashBefore: hashSegment(segB.template),
    templateHashAfter: hashSegment(segA.template),
    templateStable,
    firstChangedIndex: firstChanged,
    recalcChars,
    // 中文约 1.5 字/token、代码/英文约 3.5 字/token；这里按 2 字/token 粗估
    recalcTokens: Math.ceil(recalcChars / 2),
    totalCharsBefore: totalBefore,
    templateShare: totalBefore > 0 ? Math.round((segB.templateChars / totalBefore) * 1000) / 10 : 0,
  }
}

/** 模板索引集合（给归档落盘做「别碰模板」的硬闸门） */
export function templateIndexSet(messages, options = {}) {
  const prefix = splitStablePrefix(messages, options)
  return { end: prefix.templateEnd, truncated: prefix.truncated }
}
