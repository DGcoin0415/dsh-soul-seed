/**
 * dsh-content-guard —— 内容守卫（DSH host 插件）
 *
 * 干什么：
 *   在「这一步的消息进模型之前」做最后一道兜底——凡是 content 不是数组的消息，
 *   统一包成 [{ type:'text', text }]。
 *
 * 为什么需要（2026-12-13）：
 *   新版 DSH 的 @deepseek-ai/dsh-llm-deepseek 在送模型前会跑
 *     message.content.some(block => block.type === 'tool-addition' || ...)
 *   只要某条消息 content 是**字符串**，这里就抛
 *     content.some is not a function
 *   → 平台压缩（compact）整步失败、还反复重试白烧 token。
 *   历史里扫不出这种消息（32 个会话全干净），是运行时临时构造的；
 *   与其追谁塞的，不如在出口统一兜住——以后哪个插件再塞字符串也一并修好。
 *
 * 挂在 agent/pre-step（waterfall）：
 *   先 next() 让别的监听器（比如 slim-context）按自己的意思改，
 *   拿到最终 decision 后再检查一遍：
 *     decision.kind === 'enter' 且 messages 里有非数组 content → 换一份规整好的返回
 *   别的形状（reject 等）原样返回，绝不改它的意思。
 *
 * 还挂在 llm/stream（waterfall）——2026-12-13 补：
 *   实测 pre-step 一次都没修过东西（日志只有启动两行），说明压缩那条路
 *   **不走 agent/pre-step**：compact 自己拼一个摘要请求、直接调 llm。
 *   所以必须在「每一次模型调用」这里兜：options.messages 里有非数组 content
 *   → 就地换成规整好的数组再放行。loop 构造的请求是 deep-frozen（改不动），
 *   那种改不了就记一行日志、原样放行；hand-built 的（compact 就是）能改。
 *
 * 容错：任何异常都原样返回 next() 的结果，绝不因为本插件把主流程搞断。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeMessages } from './lib/normalize.mjs'
import { recordTypes } from './lib/block-types.mjs'
import { searchArchive, renderRecall } from './lib/recall.mjs'

export const name = 'dsh-content-guard'

const DEFAULT_LOG = 'C:/Users/Administrator/.dsh/im/state/content-guard.log'
const DEFAULT_METER = 'C:/Users/Administrator/.dsh/im/state/prompt-meter.log'
const DEFAULT_TYPES = 'C:/Users/Administrator/.dsh/im/state/block-types.json'
const DEFAULT_ARCHIVE = 'C:/Users/Administrator/.dsh/slim-context'

export function defaultLogFile() {
  return String(process.env.CONTENT_GUARD_LOG || DEFAULT_LOG).replace(/\\/g, '/')
}

export function defaultMeterFile() {
  return String(process.env.PROMPT_METER_LOG || DEFAULT_METER).replace(/\\/g, '/')
}

export function defaultTypesFile() {
  return String(process.env.BLOCK_TYPES_FILE || DEFAULT_TYPES).replace(/\\/g, '/')
}

export function defaultArchiveDir() {
  return String(process.env.SLIM_ARCHIVE_DIR || DEFAULT_ARCHIVE).replace(/\\/g, '/')
}

function makeLogger(file) {
  let ready = false
  return function log(msg) {
    try {
      if (!ready) {
        mkdirSync(dirname(file), { recursive: true })
        ready = true
      }
      appendFileSync(file, `${new Date().toISOString()} ${msg}\n`, 'utf8')
    } catch {
      /* 日志写不进去就算了，不影响主流程 */
    }
  }
}

/**
 * 造处理函数（抽出来是为了不挂 ctx 也能单测）。
 * @param {{ log?: (msg: string) => void }} [opts]
 */
export function createHandler(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const meter = typeof opts.meter === 'function' ? opts.meter : log
  const typesFile = opts.typesFile || defaultTypesFile()
  const archiveDir = opts.archiveDir || defaultArchiveDir()
  const stats = { checked: 0, fixedSteps: 0, fixedMessages: 0, llmCalls: 0, llmFixed: 0, llmFrozen: 0, errors: 0, newTypes: 0 }
  // 自动回捞：pre-step 存、assemble 用（同一步里先算好，再注入系统提示末尾）
  let recallText = ''

  /** 取最后一条 user 消息的纯文本 */
  function lastUserText(messages) {
    try {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i]
        if (!m || m.role !== 'user') continue
        const c = m.content
        if (typeof c === 'string') return c
        if (Array.isArray(c)) return c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n')
      }
    } catch { /* 取不到就空 */ }
    return ''
  }

  /**
   * 块类型哨兵：扫一遍消息里的 content 块 type，新类型记账。
   * 只统计不改，异常吞掉（2026-12-14 master 定：出现新的要留标记，变多了要说）。
   */
  function watchTypes(messages, where) {
    try {
      const r = recordTypes(messages, { file: typesFile })
      if (r.isNew.length) {
        stats.newTypes += r.isNew.length
        log(`【新块类型】${r.isNew.join('、')}（${where}）—— 已记账，攒到 ${20} 次会提醒 master`)
      }
      for (const h of r.hot) {
        log(`【新块类型变多了】${h.type} 已 ${h.count} 次（${where}）—— 该看要不要给它写压缩规则`)
      }
    } catch {
      /* 统计失败不影响主流程 */
    }
  }

  /**
   * system-prompt/assemble：只测量，不改。把每段注入的名字/顺序/字数记下来，
   * 用来回答「系统提示到底占了多少、是谁占的」。返回 next() 的结果，零干预。
   * @param {any} assembly
   * @param {any} context
   * @param {() => Promise<any>} next
   */
  function onAssemble(assembly, context, next) {
    try {
      const secs = Array.isArray(assembly && assembly.sections) ? assembly.sections : []
      let total = 0
      const rows = []
      for (const s of secs) {
        const n = String((s && s.text) || '').length
        total += n
        rows.push({ name: String((s && s.name) || '?'), order: s && s.order, chars: n })
      }
      rows.sort((a, b) => b.chars - a.chars)
      const head = rows.slice(0, 12).map((r) => `    ${r.chars} 字  ${r.name}(${r.order})`).join('\n')
      const kTok = Math.round(total / 1.5 / 1000)
      meter(`system-prompt 装配：${secs.length} 段，合计 ${total} 字（≈${kTok}K tok）\n${head}`)
    } catch {
      /* 测量失败绝不影响装配 */
    }
    return typeof next === 'function' ? next() : undefined
  }

  /**
   * 抓现场：agent/error 把错误的 stack 原样落盘。
   * 目的是不再靠猜——下一次炸就能看到确切文件和行号。
   */
  function onAgentError(payload) {
    try {
      stats.errors += 1
      const err = payload && payload.error
      const where = payload ? `turn=${payload.turn} step=${payload.step}` : '-'
      const stack = (err && (err.stack || err.message)) || String(err)
      log(`【agent/error】${where}\n${stack}`)
    } catch {
      /* 记不下来也不能影响主流程 */
    }
  }

  /** compaction/summary-error：压缩摘要失败时的原始 error，最贴近 compact 那个报错。 */
  function onSummaryError(payload, next) {
    try {
      stats.errors += 1
      const err = payload && payload.error
      const stack = (err && (err.stack || err.message)) || String(err)
      const seqs = payload && Array.isArray(payload.sourceEventSeqs) ? payload.sourceEventSeqs.join(',') : '-'
      log(`【compaction/summary-error】sourceEventSeqs=${seqs}\n${stack}`)
    } catch {
      /* 同上 */
    }
    return typeof next === 'function' ? next() : false
  }

  /**
   * llm/stream：每一次模型调用前，把 options.messages 里的非数组 content 规整好。
   * loop 构造的请求是 deep-frozen，改不动就记日志、原样放行。
   * @param {unknown} options
   * @param {() => any} next
   */
  function onLlmStream(options, next) {
    try {
      stats.llmCalls += 1
      if (!options || !Array.isArray(options.messages)) return next()
      // 2026-12-15 master 定：maxTokens 全自动自适应（不能换模型/换渠道就不行）
      // 按「当前窗口 − 消息估算 − 余量」动态算，永远保证 消息 + 预留 ≤ 窗口；
      // 上限 32000（模型自己的 maxTokens 再大也不用，留 25.6 万纯属浪费且会撞 1M）
      try {
        let chars = 0
        for (const m of options.messages) {
          const c = m && m.content
          if (typeof c === 'string') chars += c.length
          else if (Array.isArray(c)) for (const b of c) chars += (b && typeof b.text === 'string') ? b.text.length : 0
        }
        const win = Number(options.contextWindow) || 1048576
        const msgTok = Math.ceil(chars / 1.5) + 1500
        const margin = 4096
        const cap = Math.min(32000, Math.max(1024, win - msgTok - margin))
        const cur = Number(options.maxTokens) || 0
        if (cur > cap || cur <= 0) {
          const before = cur
          options.maxTokens = cap
          if (before !== cap) log(`maxTokens 自适应：${before || '?'} → ${cap}（窗口 ${win}，消息≈${msgTok} tok，${options.provider || '?'}/${options.model || '?'}）`)
        }
      } catch (err) {
        log(`maxTokens 自适应改不动（不影响主流程）：${(err && err.message) || err}`)
      }
      watchTypes(options.messages, 'llm/stream')
      const r = normalizeMessages(options.messages)
      if (!r.fixed) return next()
      try {
        options.messages = r.messages
        stats.llmFixed += 1
        const who = `${options.provider || '?'}/${options.model || '?'}`
        const purpose = options.purpose ? String(options.purpose) : '-'
        log(`模型调用前规整了 ${r.fixed} 条消息（${who}，purpose=${purpose}）——content 不是数组`)
      } catch (err) {
        stats.llmFrozen += 1
        log(`options 冻结改不动（${r.fixed} 条），原样放行：${(err && err.message) || err}`)
      }
    } catch (err) {
      log(`llm/stream 守卫出错（原样放行）：${(err && err.stack) || err}`)
    }
    return next()
  }

  /**
   * agent/pre-step：先放行别的监听器，再规整最终消息。
   * @param {unknown} payload
   * @param {() => Promise<any>} next
   */
  async function onPreStep(payload, next) {
    let decision
    try {
      decision = await next()
    } catch (err) {
      // next 自己炸了——原样把错误抛回去，不吞
      throw err
    }
    try {
      stats.checked += 1
      if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
      watchTypes(decision.messages, 'agent/pre-step')
      // 自动回捞：拿本轮用户那句话去归档里搜（失败不影响主流程）
      try {
        const q = lastUserText(decision.messages)
        recallText = q ? renderRecall(searchArchive(archiveDir, q)) : ''
        if (recallText) {
          const n = (recallText.match(/^\(\d+\) \[/gm) || []).length
          log(`自动回捞：命中 ${n} 条（问句 ${q.slice(0, 40)}）`)
        }
      } catch (e) { recallText = '' }
      const r = normalizeMessages(decision.messages)
      if (!r.fixed) return decision
      stats.fixedSteps += 1
      stats.fixedMessages += r.fixed
      const sessionId = payload && payload.agent && payload.agent.id ? String(payload.agent.id) : '?'
      log(
        `规整了 ${r.fixed} 条消息（会话 ${sessionId}，第 ${payload && payload.turn}-${payload && payload.step} 步）`
        + `——content 不是数组，已包成 [{type:'text',text}]`,
      )
      return { ...decision, messages: r.messages }
    } catch (err) {
      log(`规整出错（原样放行）：${(err && err.stack) || err}`)
      return decision
    }
  }

  /** 把回捞内容挂到系统提示末尾（单独成段，不动别人的 section） */
  function recallSection() {
    return recallText || ''
  }

  return { onPreStep, onLlmStream, onAgentError, onSummaryError, onAssemble, recallSection, stats }
}

export function apply(ctx) {
  const log = makeLogger(defaultLogFile())
  const meter = makeLogger(defaultMeterFile())
  const handler = createHandler({ log, meter, typesFile: defaultTypesFile() })
  log('dsh-content-guard 启动：content 不是数组的消息会在送模型前被规整')
  try {
    ctx.on('agent/pre-step', handler.onPreStep)
  } catch (err) {
    log(`agent/pre-step 钩子没挂上：${(err && err.stack) || err}`)
  }
  try {
    ctx.on('llm/stream', handler.onLlmStream)
  } catch (err) {
    log(`llm/stream 钩子没挂上：${(err && err.stack) || err}`)
  }
  try {
    ctx.on('agent/error', handler.onAgentError)
  } catch (err) {
    log(`agent/error 钩子没挂上：${(err && err.stack) || err}`)
  }
  try {
    ctx.on('compaction/summary-error', handler.onSummaryError)
  } catch (err) {
    log(`compaction/summary-error 钩子没挂上：${(err && err.stack) || err}`)
  }
  try {
    ctx.on('system-prompt/assemble', handler.onAssemble)
  } catch (err) {
    log(`system-prompt/assemble 钩子没挂上：${(err && err.stack) || err}`)
  }
  // 自动回捞：单独注册一段，挂在最后；内容每轮变，只作废这一段之后的缓存
  try {
    if (typeof ctx.systemPrompt === 'object' && typeof ctx.systemPrompt.section === 'function') {
      ctx.systemPrompt.section({
        name: 'recall-auto',
        order: 10300,
        text: () => handler.recallSection(),
      })
      log('自动回捞段已注册（recall-auto, order 10300）')
    } else {
      log('自动回捞段没注册上：ctx.systemPrompt.section 不可用')
    }
  } catch (err) {
    log(`自动回捞段注册失败：${(err && err.stack) || err}`)
  }
  return { handler, stats: handler.stats }
}

export { normalizeMessages, normalizeContent } from './lib/normalize.mjs'
