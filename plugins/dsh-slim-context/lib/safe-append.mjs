// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * safe-append — 只在「有打开的 step」时才往会话日志里写 message 记录。
 *
 * 为什么要有（2026-11-28 第一次事故）：
 *   DSH 回放会话日志时，要求 `developer/message` 的 turn/step 必须等于当时**正开着的那一步**；
 *   而 `agent/pre-step` 触发时，上一步已经 step/end、下一步还没 step/start——那会儿直接 append，
 *   记录就落在两步之间的缝里，回放直接报
 *   `developer/message does not match an open turn and step`，整条会话被判 corrupt，历史打不开。
 *
 * 为什么补写要绕一道（2026-11-28 第二次事故，别改回去）：
 *   DSH 的 `session.append` 是**同步**的：压进 log 后同步调 `session/event` 监听器，发布期间
 *   `entry.appending = true`，监听器里再 append 会被重入守卫拒绝
 *   （`session append cannot reenter while another append is being published`）。
 *   而 `agent/pre-step` 又发生在 `step/start` 之前，所以「在 step/start 的监听器里同步补写」这条路
 *   在真实 DSH 里是死的：补写必失败、队列被清空、记录静默丢掉。
 *   现在改成：监听器里只记下开着的步，补写用 `queueMicrotask` 推到**发布边界之外**再写；
 *   step/start 的发布返回后才轮到补写，并且它排在本次 step 正文（system/user/assistant）之前。
 *
 * 失败怎么办（不许再丢）：
 *   - 补写失败 → 这条记录放回**队首**，下次 step/start 再试；
 *   - `append()` 只有真的写进日志才返回 true；只排了队返回 false（调用方不得算成已落盘）。
 *
 * 排队期间进程要是没了，这批裁剪只是没落盘（下次占用还会再裁），不会再写坏日志。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 同一段内容的占位是确定性的（id 由文案 hash 出来），用它去重，免得补写失败后每轮重排一遍。 */
function queueKey(type, data, writeOpts) {
  const op = writeOpts && writeOpts.surfaceOp
  const range = op && typeof op === 'object' && op.op === 'replace'
    ? `${op.startSeq}-${op.endSeq}`
    : ''
  const msg = data && data.message
  // 正常占位是确定性 id；没有 id 时退回整条内容，免得两条不同内容被误判成同一条
  const id = msg && typeof msg === 'object' && typeof msg.id === 'string'
    ? msg.id
    : JSON.stringify(msg ?? null)
  return `${type}|${id}|${range}`
}

export function installSafeAppend(ctx = {}, opts = {}) {
  const tag = opts.tag || 'slim-context'
  const logFile = opts.logFile || ''
  const open = new Map()        // sessionId -> {turn, step}：当前打开的步
  const queues = new Map()      // sessionId -> [{type, data, opts}]
  const flushing = new Set()    // 已经排了 microtask、还没跑的 sessionId
  // 会话对象登记表：session/event 回调里可能只给字符串 id，补写时需要真正的 session 对象
  const sessions = new Map()    // sessionId -> session
  const stats = { queued: 0, flushed: 0, inline: 0, failed: 0, requeued: 0, deduped: 0, deferred: 0, dropped: 0 }

  /** 2026-11-30：失败必须留下证据。以前只打 ctx.logger（不落插件日志），队列一直涨却查不到原因。 */
  function log(text) {
    try { ctx.logger?.warn?.(`[${tag}] ${text}`) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/safe-append.mjs", e) }
    try {
      if (!logFile) return
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      fs.appendFileSync(logFile, `${new Date().toISOString()} [${tag}] ${text}\n`, 'utf8')
    } catch { /* 日志写不了不影响主流程 */ }
  }

  // 2026-11-29 修复：DSH 的 session/event 回调里第一个参数是 **session 对象**（dsh-session/src/index.ts
  // commit(): callbackArgs = [this, event]），不是字符串；对象上的 id 是 getter（session.id）。
  // 2026-11-30 补：再兜一层 session.header.id（dsh-acp 就是读 session.header.id），
  // 免得哪天 getter 改名，open/queues 全挂到空串上 → 队列永远不清。
  const sidOf = (session) => {
    if (typeof session === 'string') return session
    if (session && typeof session.id === 'string' && session.id) return session.id
    if (session && session.header && typeof session.header.id === 'string' && session.header.id) {
      return session.header.id
    }
    return ''
  }

  function pending(session) {
    return (queues.get(sidOf(session)) || []).length
  }

  /**
   * 真的把队里的记录写进日志（只在「发布边界之外」调用）。
   * @returns {number} 这次补写成功了几条
   */
  function flush(session) {
    const id = sidOf(session)
    // session/event 有时只给字符串 id，得换成登记过的真会话对象才 append 得动
    const target = typeof session === 'string' ? sessions.get(id) : session
    const at = open.get(id)
    const q = queues.get(id)
    if (!at || !q || q.length === 0) return 0
    if (typeof target?.append !== 'function') return 0
    let done = 0
    while (q.length > 0) {
      const item = q[0]
      try {
        target.append(item.type, { ...item.data, turn: at.turn, step: at.step }, item.opts)
        q.shift()
        done += 1
      } catch (error) {
        // 连续失败到上限就丢弃，别让一条坏记录堵住整条队列（2026-12-02 修：
        // seq 找不到的占位记录曾把裁剪彻底卡死，上下文一路涨到爆）
        stats.failed += 1
        item.__tries = (item.__tries || 0) + 1
        // 按错误类型定上限（2026-12-04 改）：序号找不到、system 节点不许改这类永久错误当场丢，
        // 接着写后面的；只有文件锁、磁盘忙这类临时错误才留在队首重试。
        const permanent = /not found|not in surface|sourceEventSeqs|shadowed surface|must include|system prompt|node 0|ENOENT|找不到|不存在/.test(String(error?.message ?? error))
        if (permanent) {
          q.shift()
          stats.dropped = (stats.dropped || 0) + 1
          log(`补写占位丢弃（永久错误，不再重试）：${error?.message ?? error}`)
          continue
        }
        if (item.__tries >= 30) {
          q.shift()
          stats.dropped = (stats.dropped || 0) + 1
          log(`补写占位连续失败 ${item.__tries} 次（临时错误），丢弃这条以免堵住队列：${error?.message ?? error}`)
          continue
        }
        // 还没到上限：留在队首，下一次 step/start 再试
        stats.requeued += 1
        log(`补写占位失败，记录留在队首等下一步重试（第 ${item.__tries} 次）：${error?.message ?? error}`)
        break
      }
    }
    stats.flushed += done
    if (done > 0) log(`step/start 补写成功 ${done} 条（累计 ${stats.flushed} 条）`) // 2026-11-30：成功也留证
    if (q.length === 0) queues.delete(id)
    return done
  }

  /**
   * 把补写推到 session.append 的发布边界之外。
   * 不能在 `session/event` 监听器里同步 append——那时 entry.appending 还是 true。
   */
  function scheduleFlush(session) {
    const id = sidOf(session)
    if (!id || flushing.has(id)) return
    flushing.add(id)
    stats.deferred += 1
    const run = () => {
      flushing.delete(id)
      try {
        flush(session)
      } catch (error) {
        // flush 自己已经吞掉逐条错误；这里只兜底，别让异常冒进 microtask
        stats.failed += 1
        log(`补写任务失败：${error?.message ?? error}`)
      }
    }
    if (typeof queueMicrotask === 'function') queueMicrotask(run)
    else setImmediate(run)
  }

  /**
   * 写一条记录：有打开的步且没有待补写的队 → 当场写；否则排队等 step/start 补写。
   * @returns {boolean} true = 已经写进日志；false = 只排了队（没写成）
   */
  function append(session, type, data = {}, writeOpts = {}) {
    if (!session || typeof session.append !== 'function') return false
    const id = sidOf(session)
    if (id) sessions.set(id, session)
    const at = open.get(id)
    const q = queues.get(id)
    const hasStep = at && Number.isSafeInteger(at.turn) && Number.isSafeInteger(at.step)
    // 队里还有没补写的、或刚 step/start 还没轮到补写 → 继续排队，
    // 保证「先补写、后本次 step 的正文」，顺序不被打乱。
    if (hasStep && (!q || q.length === 0) && !flushing.has(id)) {
      try {
        session.append(type, { ...data, turn: at.turn, step: at.step }, writeOpts)
        stats.inline += 1
        return true
      } catch (error) {
        // 当场写失败（比如又碰在别的发布里）：照样回队首，别丢
        stats.failed += 1
        stats.requeued += 1
        const queue = q || []
        queue.unshift({ type, data, opts: writeOpts })
        queues.set(id, queue)
        log(`步内写入失败，记录放进队首等补写：${error?.message ?? error}`)
        return false
      }
    }
    const queue = q || []
    const key = queueKey(type, data, writeOpts)
    if (queue.some((item) => queueKey(item.type, item.data, item.opts) === key)) {
      stats.deduped += 1
      return false
    }
    queue.push({ type, data, opts: writeOpts })
    queues.set(id, queue)
    stats.queued += 1
    return false
  }

  try {
    ctx.on('session/event', (session, event) => {
      const type = event && event.type
      if (!type) return
      if (type === 'step/start') {
        const data = event.data || {}
        if (Number.isSafeInteger(data.turn) && Number.isSafeInteger(data.step)) {
          open.set(sidOf(session), { turn: data.turn, step: data.step })
          // 关键：这里只排队，补写等 step/start 发布结束（microtask）再写
          scheduleFlush(session)
        }
        return
      }
      if (type === 'step/end' || type === 'turn/end') {
        open.delete(sidOf(session))
        return
      }
      // 2026-11-30：有的回合先发 turn/start 再发 step/start；turn/start 也排一次补写，
      // 免得只在 step/start 时补（漏了就整轮都卡在队里）。
      if (type === 'turn/start') {
        scheduleFlush(session)
      }
    })
  } catch (error) {
    ctx.logger?.warn?.(`[${tag}] 挂不上 session/event，裁剪占位改成只在步内写：${error?.message ?? error}`)
  }

  return { append, flush, pending, stats, open, queues, flushing }
}

export default installSafeAppend
