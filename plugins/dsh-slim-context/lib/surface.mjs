/**
 * dsh-slim-context · surface —— 把会话 surface 摊成「消息 + seq」（trim / idle 共用一套）
 *
 * 原来这两个函数长在 trim.mjs 里面；闲置归档也要用同一份读法，所以挪到这。
 * 这里只读会话、不改任何东西。
 */
import { createHash } from 'node:crypto'
import { PLUGIN_SOURCE_KIND, isPlaceholder, classify } from './plan.mjs'

/**
 * 占位消息：不走 dsh-llm 的 create*，只造一个合法 JSON 形状（少一个包依赖，profile 里更好装）。
 * id 由文案 hash 出来（2026-11-28 21:13 master 定）：同一段内容压两次，占位连 id 都一致，
 * 前缀缓存不会被随机 id 打断。
 */
export function makePlaceholderMessage(text) {
  const body = text || ''
  return {
    id: `slim-${createHash('sha256').update(body).digest('hex').slice(0, 16)}`,
    role: 'developer',
    source: { kind: PLUGIN_SOURCE_KIND },
    content: body ? [{ type: 'text', text: body }] : [],
  }
}

/**
 * 当前 surface 摊成「消息 + seq」，跟模型这次要看到的一致。
 * 插件自己插的占位（developer/message + source.kind=slim-context）也认出来。
 */
export function readSurface(session) {
  const nodes = [...session.surface.nodes]
  const entries = []
  for (const seq of nodes) {
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type === 'developer/message' && event.data && event.data.message
      && isPlaceholder(event.data.message)) {
      entries.push({ seq, event, message: event.data.message })
      continue
    }
    let message
    try {
      message = session.deriveEventMessage(event)
    } catch {
      continue
    }
    if (message === undefined || message === null) continue
    entries.push({ seq, event, message })
  }
  return entries
}

/** 取一条消息的第一段文本（摘「最近干到哪」用） */
export function firstText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  for (const block of content) {
    if (block && typeof block.text === 'string' && block.text.trim() !== '') {
      return block.text.replace(/\s+/g, ' ').trim()
    }
  }
  return ''
}

/** 当前 surface 里最近几条真·用户话（注入块不算） */
export function collectRecentUserTexts(entries, limit = 5) {
  const out = []
  for (const entry of entries) {
    if (classify(entry.message) !== 'user') continue
    const text = firstText(entry.message)
    if (text) out.push(text)
  }
  return out.slice(-Math.max(1, Number(limit) || 5))
}

/** 若某段被裁区间的最后一个节点是带工具调用的 assistant，就把后面的工具结果一起带上，别拆对 */export function expandRun(entries, run) {
  let end = run.end
  while (end + 1 < entries.length) {
    const next = entries[end + 1]
    const last = entries[end]
    if (!last.message || !Array.isArray(last.message.content)) break
    const endsWithToolCall = last.message.content.some(
      block => block && (block.type === 'tool-call' || block.type === 'tool_call'),
    )
    if (!endsWithToolCall) break
    if (!next.message || next.message.role !== 'tool') break
    end += 1
  }
  return { ...run, end, count: end - run.start + 1 }
}

/**
 * 算这次 append 该带的 turn / step。
 * 为什么非要有（2026-11-28 事故）：DSH 校验 developer/message 的 data.turn 必须是非负安全整数，
 * 插件自己 append 时不带 turn，整条会话之后每次发言都被打回
 * 「developer/message turn must be a non-negative safe integer」，一个字都说不出来。
 * 取法：从 surface 最后一条事件往前找最近一个合法的 turn / step，都没有就退回 1。
 */
export function currentTurnStep(entries, step) {
  let turn = null
  let lastStep = null
  const list = Array.isArray(entries) ? entries : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const data = list[i] && list[i].event && list[i].event.data
    if (turn === null && Number.isSafeInteger(data?.turn) && data.turn >= 0) turn = data.turn
    if (lastStep === null && Number.isSafeInteger(data?.step) && data.step >= 0) lastStep = data.step
    if (turn !== null && lastStep !== null) break
  }
  const given = Number(step)
  const safeStep = Number.isSafeInteger(given) && given >= 0 ? given : (lastStep ?? 1)
  return { turn: turn ?? 1, step: safeStep }
}
