/**
 * dsh-speak · 问点清单 + 说之前自检（原 dsh-ask-warden，2026-12-03 并入）
 * 每轮把 master 这一句里的问点/待办拆成清单塞进系统提示，外加上一轮截断、改口检测。
 */
// dsh-ask-warden：看护 master 消息里的问点，每轮注入清单，防止漏答。
// 只做一件事：读会话事件里最后一条「还没被回复的」用户消息，拆出问点，
// 挂一个 systemPrompt section 把清单给模型。拿不到会话就安静返回空串。
import { extractAsks, renderAsks, renderManner, pickMemories, findTruncated, renderIntegrity, detectReversal, extractTodos, renderTodos } from './ask.mjs'
import { recordHeartbeat } from '../../_shared/inject-heartbeat.mjs'
import { isYuyuWakeSession } from '../../_shared/yuyu-session.mjs'


const ENABLED = String(process.env.DSH_ASK_WARDEN || '').toLowerCase() !== 'off'

// 联动记忆插件：动态载入它的检索函数（失败就降级成纯提示，不影响加载）
let memorySearchFn = null
import('dsh-memory-index')
  .then((m) => {
    if (typeof m?.memorySearch === 'function') memorySearchFn = m.memorySearch
  })
  .catch(() => {})

// 同一轮的预取结果缓存，避免每个 step 都重扫记忆目录
const memoryCache = new Map()

function textOf(message) {
  if (!message) return ''
  const content = message.content ?? message
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : p?.text || ''))
      .filter(Boolean)
      .join('\n')
  }
  return typeof content?.text === 'string' ? content.text : ''
}

/** 找最后一条 assistant 消息文本（用于改口检测） */
export function previousAssistantText(session) {
  const events = Array.isArray(session?.events) ? session.events : []
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (String(ev?.type || '') === 'assistant/message') return textOf(ev.message)
  }
  return ''
}

/** 找会话里最后一条「还没被回复」的 user 消息；没有返回空串 */
export function latestUnansweredUserText(session) {
  const events = Array.isArray(session?.events) ? session.events : []
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    const type = String(ev?.type || '')
    if (type === 'assistant/message') return '' // 最新的已经是咱的回复，没有新问题
    if (type !== 'user/message') continue
    const text = textOf(ev.message)
    if (!text) continue
    // 定时提醒/系统注入不算 master 亲自问的
    if (/This is a scheduled message from the user|reminders_json|schedule_id/i.test(text)) return ''
    return text
  }
  return ''
}

/** 找最后一条 user 消息的 seq（用于去重，同一轮只注入一次） */
export function latestUserSeq(session) {
  const events = Array.isArray(session?.events) ? session.events : []
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (String(ev?.type || '') === 'user/message') return ev.seq ?? null
  }
  return null
}

// 注意：systemPrompt 每个 step 都会重建，所以每一步都注入一次清单——
// 去重反而会让工具调用后的步骤看不到清单，宁可多几十字也别漏。
/** 带引用的消息：抽引用正文 + 判相关性 + 决定要不要拉原文。
 *  2026-12-04 master 定：不能只抽问句。引用里有问句、或用户那句在指代引用、或那句很短，
 *  就把引用原文贴出来；引用太长再走联想（memorySearchFn）捞相关旧记录。 */
const QUOTE_REF_WORDS = /(这|那|它|上面|刚才|引用|原文|这句话|那段|你说的|你说过)/
const QUOTE_MAX_FULL = 900

function splitQuote(text) {
  const src = String(text || '')
  let quoted = ''
  let outside = src
  const m = src.match(/<dsh_im_reply_to>([\s\S]*?)<\/dsh_im_reply_to>/)
  if (m) {
    outside = src.replace(m[0], ' ')
    try {
      quoted = String(JSON.parse(m[1])?.content || '')
    } catch {
      quoted = m[1]
    }
  }
  if (!quoted) {
    const lines = src.split(/\r?\n/)
    const q = lines.filter((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, ''))
    quoted = q.join('\n')
    if (quoted) outside = lines.filter((l) => !/^\s*>/.test(l)).join('\n')
  }
  return { quoted: quoted.replace(/\s+/g, ' ').trim(), outside: outside.replace(/\s+/g, ' ').trim() }
}

/** 返回 { cue, original, memories, related }；没有引用返回 null。 */
export function quotePlan(text, { memorySearchFn = null } = {}) {
  const { quoted, outside } = splitQuote(text)
  if (!quoted) return null
  const short = quoted.length > 40
  const head = quoted.slice(0, 40)
  const tail = quoted.slice(-40)
  // 相关性三判据：引用里带问句 / 外面那句在指代引用 / 外面那句很短
  const quoteAsks = /[？?]/.test(quoted) || /[吗呢吧嘛]/.test(quoted.slice(-12))
  const refs = QUOTE_REF_WORDS.test(outside)
  const shortAsk = outside.length <= 12
  const related = quoteAsks || refs || shortAsk
  const cue = [
    `【引用 · 当轮点名】这条消息带引用，引用正文 ${quoted.length} 字。`,
    '- 先从引用的最后一个字读起，再答；引用里的问句算主要问题，别只看引用外面那句。',
    `- 引用开头：「${head}${short ? '…' : ''}」；引用结尾：「${short ? '…' : ''}${tail}」。`,
    related
      ? '- 相关：问的事和引用有关，下面贴引用原文，先读完再答。'
      : '- 相关：引用大概率只是背景，可只按外面那句答；拿不准先问一句「你是问引用里那句吗」。',
  ].join('\n')
  let original = ''
  if (related) {
    original =
      quoted.length <= QUOTE_MAX_FULL
        ? quoted
        : `${quoted.slice(0, QUOTE_MAX_FULL)}…（共 ${quoted.length} 字，已截）`
  }
  let memories = ''
  if (related && memorySearchFn) {
    try {
      const res = memorySearchFn({ query: quoted.slice(0, 120), limit: 2 })
      const lines = (res?.results || [])
        .map((r) => String(r?.text || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 2)
        .map((t) => `- ${t.length > 160 ? t.slice(0, 159) + '…' : t}`)
      if (lines.length) memories = `相关旧记录（联想）：\n${lines.join('\n')}`
    } catch {
      // 联想失败不影响主流程
    }
  }
  return { cue, original, memories, related }
}

export function installAskWarden(ctx, cfg = {}) {
  if (!ENABLED) return
  try {
    ctx.inject(['systemPrompt'], (guardCtx) => {
      const prompt = guardCtx.get('systemPrompt')
      if (!prompt || typeof prompt.section !== 'function') return
      guardCtx.effect(
        () =>
          prompt.section({
            name: 'ask-warden',
            order: 167,
            text: (context) => {
              try {
                recordHeartbeat('ask-warden', context?.agent?.session?.id)
                const session = context?.agent?.session
                // 2026-12-07 master 定：鱼世界会话不注问点清单
                if (isYuyuWakeSession(session)) return ''
                const text = latestUnansweredUserText(session)
                const asks = text ? extractAsks(text) : []
                const todos = text ? extractTodos(text) : []
                // 联动记忆：每个问点预取两条相关旧事（同轮缓存，失败为空）
                let memories = []
                if (asks.length && memorySearchFn) {
                  const seq = latestUserSeq(session)
                  const cacheKey = `${session?.id || ''}:${seq ?? ''}`
                  if (memoryCache.has(cacheKey)) {
                    memories = memoryCache.get(cacheKey)
                  } else {
                    memories = pickMemories(memorySearchFn, asks)
                    if (memoryCache.size > 200) {
                      const first = memoryCache.keys().next().value
                      memoryCache.delete(first)
                    }
                    memoryCache.set(cacheKey, memories)
                  }
                }
                // 自检卡常驻（管说），问点清单只在有问点时加（管看 + 带联想），要办的点也加上
                const parts = [renderManner()]
                const truncated = findTruncated(session?.events)
                if (truncated.length) parts.push(renderIntegrity(truncated))
                // 改口检测：上一轮自己说「打住」、这一轮让「继续」，先确认再改口
                const reversal = text ? detectReversal(previousAssistantText(session), text) : ''
                if (reversal) parts.push(reversal)
                // 带引用就点名：先判相关性，要原文就贴原文，长篇再走联想（2026-12-04）
                const quote = text ? quotePlan(text, { memorySearchFn }) : null
                if (quote) {
                  parts.push(quote.cue)
                  if (quote.original) parts.push(`【引用原文 · 先读完再答】\n${quote.original}`)
                  if (quote.memories) parts.push(quote.memories)
                }
                if (asks.length) parts.push(renderAsks(asks, { memories }))
                if (todos.length) parts.push(renderTodos(todos))
                return parts.join('\n\n')
              } catch {
                return ''
              }
            },
          }),
        'dsh-speak: question checklist (ask-warden)',
      )
    })
  } catch (error) {
    ctx.logger?.warn?.(`[ask-warden] 没挂上：${error?.message ?? error}`)
  }
}
