/**
 * dsh-guest-gate —— 客人号闸门（DSH host 插件）
 *
 * 干什么：客人号（微信/QQ 上不是 master 本人的账号）只能用查询类工具，
 * 碰不到写文件 / 跑命令 / 开子代理 / 装插件 / 反问主人这一堆。
 * 提醒、闹钟（schedule_create / schedule_edit）故意放行 —— 客人号要能自己设提醒。
 *
 * 挂两个官方钩子：
 *   ① im/message（waterfall）：next() 拿到投递结果后，若发送者是客人，
 *      把这次投递的 sessionId 记成「客人会话」（内存 Map + 落盘，24 小时过期）。
 *      next() 必须调用、结果必须原样返回，不许改 IM 的投递行为。
 *   ② tools/pre-execute（waterfall）：会话是客人会话 + 工具名命中禁用清单 → deny；
 *      其余一律 next()。
 *
 * 容错：任何异常都 fail-open —— 记日志然后放行，绝不因为本插件把工具链搞崩。
 *
 * 名单：C:\Users\Administrator\.dsh\im\state\guest-accounts.json
 *       {"guests":["<账号id>", ...]}
 *       文件不存在 / 解析失败 / 数组为空 → 一律放行（宁可漏拦，不可误拦主人）。
 */
import { join } from 'node:path'
import { createStore, DEFAULT_TTL_MS } from './lib/store.mjs'
import { decide, askDecision, DENIED_TOOLS } from './lib/gate.mjs'

export const name = 'dsh-guest-gate'

const DEFAULT_STATE_DIR = 'C:/Users/Administrator/.dsh/im/state'

export function defaultPaths() {
  const dir = String(process.env.GUEST_GATE_STATE_DIR || DEFAULT_STATE_DIR).replace(/\\/g, '/')
  return {
    guestsFile: join(dir, 'guest-accounts.json').replace(/\\/g, '/'),
    sessionsFile: join(dir, 'guest-sessions.json').replace(/\\/g, '/'),
    logFile: join(dir, 'guest-gate.log').replace(/\\/g, '/'),
  }
}

/** 造一个 store（测试可传自己的路径） */
export function createGateStore(opts = {}) {
  const p = defaultPaths()
  return createStore({
    guestsFile: opts.guestsFile || p.guestsFile,
    sessionsFile: opts.sessionsFile || p.sessionsFile,
    logFile: opts.logFile || p.logFile,
    ttlMs: Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_TTL_MS,
    now: opts.now,
  })
}

/**
 * 把两个钩子的处理函数造出来（抽出来是为了能不挂 ctx 直接单测）。
 * @param {ReturnType<typeof createStore>} store
 */
export function createHandlers(store) {
  const log = (msg) => {
    try {
      store.log(msg)
    } catch {
      /* 日志也失败就算了，绝不影响主流程 */
    }
  }

  /**
   * im/message：客人发消息 → 把投递出来的会话记成客人会话。
   * next() 一定调、结果一定原样返回。
   */
  async function onImMessage(event, next) {
    const out = await next()
    try {
      if (!out || out.kind !== 'handled') return out
      const ids = Array.isArray(out.sessions) ? out.sessions : []
      if (!ids.length) return out
      const accountId = event && event.message && event.message.sender ? event.message.sender.id : ''
      if (!accountId) return out
      if (!store.isGuest(accountId)) return out
      const marked = store.markSessions(ids, accountId)
      if (marked.length) log(`客人 ${accountId} 的会话已登记：${marked.join(', ')}`)
    } catch (err) {
      log(`登记客人会话失败（放行）：${(err && err.stack) || err}`)
    }
    return out
  }

  /** tools/pre-execute：客人会话 + 命中清单 → 申请审批（ask），其余放行 */
  function onPreExecute(exec, next) {
    try {
      const d = decide(exec, store)
      if (!d.deny) return next()
      store.stats.denied += 1
      log(`申请审批：工具 ${d.toolName}（会话 ${d.sessionId}）—— ${d.reason}`)
      return Promise.resolve(askDecision(d.toolName))
    } catch (err) {
      log(`判工具调用出错（放行）：${(err && err.stack) || err}`)
      try {
        return next()
      } catch {
        return Promise.resolve({ kind: 'allow' })
      }
    }
  }

  return { onImMessage, onPreExecute }
}

export function apply(ctx) {
  const store = createGateStore()
  const handlers = createHandlers(store)
  const info = store.guestsInfo()
  store.log(
    `dsh-guest-gate 启动：名单 ${store.guestsFile} → ${info.reason}；禁用工具 ${DENIED_TOOLS.length} 个`,
  )
  try {
    ctx.on('im/message', handlers.onImMessage)
  } catch (err) {
    store.log(`im/message 钩子没挂上：${(err && err.stack) || err}`)
  }
  try {
    ctx.on('tools/pre-execute', handlers.onPreExecute)
  } catch (err) {
    store.log(`tools/pre-execute 钩子没挂上：${(err && err.stack) || err}`)
  }
  return { store, handlers }
}

export { DENIED_TOOLS }
