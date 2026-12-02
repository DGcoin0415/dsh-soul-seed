/**
 * dsh-slim-context · trim —— 发请求前裁剪会话历史
 *
 * 机制（查到的）：DSH 的 `agent/request` / `llm/stream` 都改不了发出去的 messages；
 * 能改的是会话的 **surface**：像 `dsh-compaction-basic` 那样，
 * `session.append('developer/message', msg, { surfaceOp: { op:'replace', startSeq, endSeq } })`
 * 把一段旧消息从「模型可见历史」里遮掉（原事件仍留在日志里）。
 * 这里在 `agent/pre-step`（waterfall，请求组装之前）算规则、写归档、落 surface 替换。
 *
 * 2026-11-28 21:11 master 定的压缩规则：
 *   真实占用 70% 才动手 → 一次压到 45% 左右 → 低于 45% 后彻底不动 →
 *   等占用再涨回 70% 才压下一次（迟滞，避免每轮都压）。
 *   每次真的压完，交给 handoff 写一次交接。
 *
 * 被压掉的原工具输出：<archiveDir>/dropped-YYYYMMDD.jsonl，一条不丢。
 */
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { charsPerTokenFor, charsPerTokenForTool } from './tokenEstimate.mjs'
import { countTokens } from './tokenizer.mjs'
import { audit } from './audit.mjs'
import {
  DEFAULTS as PLAN_DEFAULTS,
  planTrim,
  planToolPrune,
  pruneToolMessage,
  buildPlaceholder,
  buildToolDigest,
  dropFileName,
  classify,
  messageChars,
} from './plan.mjs'
import { appendDropped } from './archive.mjs'
import { sessionCwd } from './workspace.mjs'
import {
  makePlaceholderMessage,
  readSurface,
  collectRecentUserTexts,
  expandRun,
  currentTurnStep,
} from './surface.mjs'

export { makePlaceholderMessage }

export const TRIM_DEFAULTS = { ...PLAN_DEFAULTS }

/** 裁剪配置归一化（只认自己那几个键，别的键原样保留给主装配用）。 */
export function normalizeTrim(config = {}) {
  const cfg = { ...TRIM_DEFAULTS }
  for (const key of Object.keys(TRIM_DEFAULTS)) {
    if (config[key] !== undefined) cfg[key] = config[key]
  }
  if (!cfg.archiveDir) cfg.archiveDir = path.join(os.homedir(), '.dsh', 'slim-context')
  const mode = String(cfg.mode || 'emergency').toLowerCase()
  cfg.mode = ['off', 'emergency', 'turns'].includes(mode) ? mode : 'emergency'
  cfg.recentTurns = Math.max(1, Number(cfg.recentTurns) || 6)
  cfg.maxMessages = Math.max(0, Number(cfg.maxMessages) || 0)
  cfg.maxChars = Math.max(0, Number(cfg.maxChars) || 0)
  cfg.pressureStartPct = Math.min(100, Math.max(1, Number(cfg.pressureStartPct) || 70))
  // 目标默认 45：一次从 70% 压到 45% 左右；压到 45 以下就停，等涨回 70 再压
  cfg.pressureTargetPct = Math.min(cfg.pressureStartPct, Math.max(1, Number(cfg.pressureTargetPct) || 45))
  cfg.digestChars = Math.max(0, Number(cfg.digestChars) || 200)
  return cfg
}

/**
 * 挂上裁剪：注册 `agent/pre-step`。
 * @param {object} ctx DSH 插件上下文（selftest 可传假的）
 * @param {object} config 已解析的整份配置
 * @returns {{stats:object, trim:Function, cfg:object}}
 */
export function installTrim(ctx = {}, config = {}, deps = {}) {
  const cfg = normalizeTrim(config)
  const meter = deps.meter || null
  const handoff = deps.handoff || null
  // 闲置/事件归档：跟 trim 共用这一个 agent/pre-step，不重复注册
  const idle = deps.idle || null
  // 安全追加：预步骤时把占位条排队，等 step/start 再写（否则日志回放不过，2026-11-28 事故）
  const appender = deps.appender || null
  const stats = {
    trims: 0, dropped: 0, queued: 0, archived: 0, errors: 0, prunes: 0, pruned: 0, skipped: 0,
    handoffs: 0, skippedHysteresis: 0, lastPct: null, lastAfterPct: null,
  }
  // 迟滞状态（按会话，只在本进程内存里）：压过一次后先「卸下扳机」，
  // 等到真实占用落回起裁线以下（也就是看到压缩生效了）再重新武装；
  // 这样压完 19% 不会每轮都压，涨回 70% 才会再压一次。
  const trimStates = new Map()
  function stateFor(sid) {
    const key = String(sid || '')
    let s = trimStates.get(key)
    if (!s) {
      s = { armed: true, trims: 0, lastTrimAt: 0, lastPct: null, lastAfterPct: null }
      trimStates.set(key, s)
    }
    return s
  }

  /** 把当前 surface 摊成「消息 + seq」的读法在 lib/surface.mjs（闲置归档共用同一份） */

  function logLine(text) {
    try {
      fs.mkdirSync(cfg.archiveDir, { recursive: true })
      fs.appendFileSync(path.join(cfg.archiveDir, 'slim-context.log'), `${new Date().toISOString()} ${text}\n`, 'utf8')
    } catch { /* 日志写不了不影响裁剪 */ }
  }

  /** 压完之后写交接：只在这一轮真的落了 surface 替换才调。 */
  function writeHandoff({ session, sessionId, prunedCount, savedChars, entries, at }) {
    if (!handoff || typeof handoff.write !== 'function') return null
    try {
      const r = handoff.write({
        afterTrim: true,
        sessionId: String(sessionId || ''),
        // 会话自己的工作区（DSH 存在 session.header.cwd）：交接写到这个工作区，不写死 im
        sessionCwd: sessionCwd(session),
        prunedCount: Number(prunedCount) || 0,
        savedChars: Number(savedChars) || 0,
        recentUserTexts: collectRecentUserTexts(entries, 5),
        at,
      })
      if (r?.written) stats.handoffs += 1
      else if (r && r.ok === false) logLine(`交接没写成：${r.reason || '原因不明'}`)
      return r
    } catch (error) {
      ctx.logger?.warn?.(`[slim-context] 写交接失败：${error?.message ?? error}`)
      return null
    }
  }

  /**
   * 兜底路径：只有真实占用 ≥ pressureStartPct（默认 70%）才动手，
   * 一次压到 pressureTargetPct（默认 45%）左右；只压缩最老的工具输出，一条消息都不删。
   *
   * 迟滞（2026-11-28 21:11 master 定）：压过一次后先把扳机卸下，等占用落回起裁线以下再重新武装；
   * 所以压完 45% 以下后续轮次不会再压，涨回 70% 才会压下一次。
   */
  function emergencyTrim(agent, step, entries) {
    const out = {
      trimmed: false, pruned: 0, savedChars: 0, pct: null,
      startPct: cfg.pressureStartPct, targetPct: cfg.pressureTargetPct,
      estimatedAfterPct: null, hitTarget: false, reason: '',
    }
    if (!meter) { out.reason = '没有测量器'; return out }
    const session = agent.session
    let m
    try {
      m = meter.measure(session)
    } catch {
      out.reason = '测量失败'
      return out
    }
    const pct = Number(m?.pct)
    const pctBody = Number.isFinite(Number(m?.pctBody)) ? Number(m.pctBody) : pct
    const window = Number(m?.windowBody ?? m?.window) || 0
    const tokens = Number(m?.tokensBody ?? m?.tokens) || 0
    if (!Number.isFinite(pctBody)) {
      stats.skipped += 1
      out.reason = '读不到真实占用'
      return out
    }
    out.pct = pct
    out.pctBody = pctBody
    stats.lastPct = pctBody
    stats.lastTotalPct = Number.isFinite(pct) ? pct : stats.lastTotalPct

    // Fresh（2026-12-02 学 CCI）：最新一条工具结果如果超大，不等起裁线也先压一刀。
    // 只看最新一条工具消息；阈值给大（默认 6 万字符），只处理极端大的结果。
    const freshMax = Number(cfg.freshMaxChars) > 0 ? Number(cfg.freshMaxChars) : 0
    let freshIdx = -1
    if (freshMax > 0) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const msg = entries[i]?.message
        if (classify(msg) !== 'tool') continue
        if (messageChars(msg) > freshMax) freshIdx = i
        break
      }
    }

    const st = stateFor(session.id)
    if (!st.armed) {
      if (pctBody < cfg.pressureStartPct) {
        st.armed = true
        st.rearmedAt = Date.now()
        logLine(`会话 ${String(session.id ?? '').slice(-8)} 正文 ${pctBody}% / 总 ${pct}% 已落回起裁线 ${cfg.pressureStartPct}% 以下，重新武装`)
      } else {
        stats.skippedHysteresis += 1
        out.reason = `压过一次，等正文落回 ${cfg.pressureStartPct}% 以下再重新武装`
        return out
      }
    }

    if ((pctBody < cfg.pressureStartPct && freshIdx < 0) || !window || !tokens) {
      stats.skipped += 1
      out.reason = pctBody < cfg.pressureStartPct
        ? (freshIdx < 0 ? '还没到起裁线' : '缺窗口或 token 数')
        : '缺窗口或 token 数'
      if (freshIdx >= 0) out.reason = '缺窗口或 token 数'
      return out
    }

    const messages = entries.map(e => e.message)
    // 「多少字 ≈ 一个 token」的估算（2026-12-02 学 CCI）：
    //   1) 有真实 tokens 时，用工具类内容自己的字数/全量 token 推一个比例，最准；
    //   2) 没 tokens 或算不出来，退回按内容构成分档的系数（中文 1.5、英文 4、代码打折）。
    let surfaceChars = 0
    let toolText = ''
    for (const msg of messages) {
      if (classify(msg) !== 'tool') continue
      surfaceChars += messageChars(msg)
    }
    let charsPerToken = 2
    if (surfaceChars > 0 && tokens > 0) {
      charsPerToken = Math.min(6, Math.max(0.5, surfaceChars / tokens))
    } else {
      for (const msg of messages) {
        if (classify(msg) !== 'tool') continue
        const blocks = Array.isArray(msg?.content) ? msg.content : []
        for (const b of blocks) if (b && typeof b.text === 'string') toolText += b.text
      }
      // 拿不到真实 tokens 时：优先用官方 tokenizer 精确算，没词表才退回分档系数（2026-12-02）
      if (toolText) {
        try {
          const exact = countTokens(toolText)
          charsPerToken = exact > 0 ? toolText.length / exact : charsPerTokenForTool(toolText)
        } catch {
          charsPerToken = charsPerTokenForTool(toolText)
        }
      } else {
        charsPerToken = charsPerTokenFor('')
      }
    }

    // 一次压到目标：70% → 45% 要腾出 25 个百分点的 token
    const needTokens = Math.max(0, (pct - cfg.pressureTargetPct) / 100 * window)
    const needChars = Math.round(needTokens * charsPerToken)
    const plan = planToolPrune(messages, { ...cfg, needChars })
    // Fresh：最新那条超大的工具结果，不管阈值选没选中，也一起压掉
    if (freshIdx >= 0 && Array.isArray(plan.prune) && !plan.prune.includes(freshIdx)) {
      plan.prune.push(freshIdx)
    }
    if (plan.prune.length === 0) {
      out.reason = '没有可压的老工具输出'
      audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: out.reason, before: Math.round(pct) })
      return out
    }

    let archived = 0
    let replaced = 0
    let savedChars = 0
    const originals = []
    for (const idx of plan.prune) {
      const entry = entries[idx]
      const pruned = pruneToolMessage(entry.message, cfg.digestChars)
      if (!pruned) continue
      originals.push({ seq: entry.seq, reason: 'emergency-prune', message: entry.message })
      // 先把原文归档，再落 surface 替换：宁可先存一份，也别让原文丢
      if (cfg.archive) {
        try {
          appendDropped({ dir: cfg.archiveDir, sessionId: session.id, entries: [{ seq: entry.seq, reason: 'emergency-prune', message: entry.message }] })
          archived += 1
        } catch { /* 归档失败不影响压缩 */ }
      }
      if (cfg.dryRun) continue
      try {
        const nextMessage = { ...entry.message, content: pruned.content }
        session.append('tool/result', { ...entry.event.data, message: nextMessage }, {
          surfaceOp: { op: 'replace', startSeq: entry.seq, endSeq: entry.seq },
          sourceEventSeqs: [entry.seq],
        })
        replaced += 1
        savedChars += pruned.charsBefore - pruned.charsAfter
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 兜底压缩失败 [${entry.seq}]：${error?.message ?? error}`)
        break
      }
    }

    if (originals.length === 0) {
      out.reason = '没有可压的老工具输出'
      audit(cfg, { sessionId: session.id, stage: 'trim', action: 'skip', reason: out.reason, before: Math.round(pct) })
      return out
    }
    audit(cfg, {
      sessionId: session.id,
      stage: 'trim',
      action: 'prune',
      reason: `占用 ${Math.round(pct)}% 到线`,
      before: surfaceChars,
      after: Math.round(surfaceChars - savedChars),
      count: replaced,
    })

    // 估算压完还剩多少（用同一份 surface 的字/token 比例；真实值下一轮由 meter 给）
    const afterPct = window > 0 && charsPerToken > 0
      ? Math.max(0, Math.round((pctBody - (savedChars / charsPerToken) / window * 100) * 10) / 10)
      : pctBody
    out.trimmed = !cfg.dryRun && replaced > 0
    out.pruned = replaced
    out.savedChars = savedChars
    out.estimatedAfterPct = afterPct
    out.hitTarget = afterPct <= cfg.pressureTargetPct
    stats.lastAfterPct = afterPct

    stats.trims += 1
    stats.prunes += 1
    stats.pruned += replaced
    stats.archived += archived

    if (out.trimmed) {
      // 压过一轮：先卸下扳机，等占用落回起裁线以下再重新武装
      st.armed = false
      st.trims += 1
      st.lastTrimAt = Date.now()
      st.lastPct = pctBody
      st.lastAfterPct = afterPct
    }

    const line = `[slim-context] 兜底压缩 ${replaced} 条工具输出，腾出约 ${savedChars} 字`
      + `（正文 ${pctBody}% → 估算 ${afterPct}%，总 ${pct}%，窗口 ${window}，目标 ${cfg.pressureTargetPct}%）`
      + (out.hitTarget ? '' : '（可压的老工具输出不够，压到没得压为止）')
      + (cfg.dryRun ? '（dryRun，没真改）' : '')
    if (cfg.notify) {
      ctx.logger?.info?.(line)
      logLine(`${line} · 会话 ${String(session.id ?? '').slice(-8)} · 第 ${step} 步 · 模式 兜底${cfg.pressureStartPct}%`)
    }

    // 每次压缩真的落了 surface 替换 → 写一次交接（没压缩绝不写）
    if (out.trimmed) {
      writeHandoff({
        session,
        sessionId: String(session.id ?? ''),
        prunedCount: replaced,
        savedChars,
        entries,
        at: Date.now(),
      })
    }
    return out
  }

  function trim(agent, step) {
    const session = agent && agent.session
    if (!session || typeof session.append !== 'function') return
    if (typeof session.deriveEventMessage !== 'function') return

    const entries = readSurface(session)
    if (entries.length === 0) return

    // 默认「无上限」：mode=off 一刀不裁；mode=emergency 只在接近窗口上限时压缩工具输出。
    if (cfg.mode === 'off') return { trimmed: false, reason: 'mode=off' }
    if (cfg.mode === 'emergency') {
      try {
        return emergencyTrim(agent, step, entries)
      } catch (error) {
        stats.errors += 1
        ctx.logger?.warn?.(`[slim-context] ${error?.message ?? error}`)
        return { trimmed: false, reason: String(error?.message ?? error) }
      }
    }

    const fileName = dropFileName(cfg.archiveDir)
    const plan = planTrim(entries.map(entry => entry.message), cfg)
    if (plan.droppedCount === 0) return { trimmed: false, reason: '没有可裁的轮次' }

    const runs = plan.runs.map(run => expandRun(entries, run)).filter(run => run.count > 0)
    if (runs.length === 0) return { trimmed: false, reason: '没有可裁的轮次' }

    const droppedEntries = []
    for (const run of runs) {
      for (let i = run.start; i <= run.end; i++) {
        droppedEntries.push({ seq: entries[i].seq, reason: plan.reasons[i] || 'trimmed', message: entries[i].message })
      }
    }

    let archived = 0
    const problems = []
    if (cfg.archive) {
      try {
        const result = appendDropped({ dir: cfg.archiveDir, sessionId: session.id, entries: droppedEntries })
        archived = result.count
      } catch (error) {
        problems.push(`归档失败：${error?.message ?? error}`)
      }
    }

    // 装配错误就当场抛：生产装配必须传 appender；裸 session.append 会把 developer/message
    // 落在上一步 step/end 和下一步 step/start 之间的缝里，回放直接判 corrupt。
    if (!cfg.dryRun && (!appender || typeof appender.append !== 'function')) {
      throw new Error('[slim-context] 装配错误：trim 没有 safe-append 写入口（appender），拒绝直接 session.append —— 那会写出 turn/step 不匹配的坏日志')
    }

    let applied = 0 // 占位真的写进日志、覆盖了多少条原消息
    let queued = 0  // 占位已排队、等 step/start 补写，覆盖多少条原消息（还没落盘）
    if (!cfg.dryRun) {
      for (const run of runs) {
        const startSeq = Number(entries[run.start].seq)
        const endSeq = Number(entries[run.end].seq)
        // sourceEventSeqs 必须覆盖被影子掉的全部 surface 节点（2026-12-02 修，和 idle.mjs 对齐）：
        // 只用 entries 里看得见的 seq 会漏掉「deriveEventMessage 抛错被跳过、但 surface 里还挂着」
        // 或之前折叠留下的节点，DSH 校验当场报 missing <seq>，补写重试 3 次就被当永久错误丢掉，
        // 裁剪永远落不了盘、上下文一路涨到爆。
        const nodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : []
        const i0 = nodes.indexOf(startSeq)
        const i1 = nodes.indexOf(endSeq)
        let sourceSeqs
        if (i0 >= 0 && i1 >= i0) {
          sourceSeqs = nodes.slice(i0, i1 + 1)
        } else {
          sourceSeqs = []
          for (let i = run.start; i <= run.end; i++) sourceSeqs.push(Number(entries[i].seq))
        }
        try {
          const droppedMessages = []
          for (let i = run.start; i <= run.end; i++) droppedMessages.push(entries[i].message)
          // 索引式占位 + （可选）被裁工具输出的一行摘要，合成一条 developer 说明
          const parts = []
          if (cfg.placeholder) parts.push(buildPlaceholder(droppedMessages, fileName))
          if (cfg.toolDigest) parts.push(...buildToolDigest(droppedMessages))
          const replacement = makePlaceholderMessage(parts.join('\n'))
          // 必须带 turn/step：DSH 校验 developer/message 的 data.turn 是非负整数，
          // 不带的话整条会话之后每次发言都报 “turn must be a non-negative safe integer”。
          const at = currentTurnStep(entries, step)
          const payload = { turn: at.turn, step: at.step, message: replacement }
          const writeOpts = { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: sourceSeqs }
          // 预步骤里没有打开的步：交给 appender 排队，等 step/start 用真实的 turn/step 补写。
          // 返回值 false = 只排了队、还没落盘（补写要等在发布边界之外进行），不能算 applied。
          const written = appender.append(session, 'developer/message', payload, writeOpts)
          if (written) applied += run.count
          else queued += run.count
        } catch (error) {
          problems.push(`surface 替换失败 [${startSeq}-${endSeq}]：${error?.message ?? error}`)
          break
        }
      }
    }

    if (applied === 0 && queued === 0 && problems.length > 0) {
      stats.errors += 1
      ctx.logger?.warn?.(`[slim-context] ${problems.join('；')}`)
      return { trimmed: false, reason: problems.join('；') }
    }

    stats.trims += 1
    stats.dropped += applied
    stats.queued += queued
    stats.archived += archived
    const savedChars = droppedEntries.reduce((sum, entry) => sum + messageChars(entry.message), 0)

    // 裁剪后模型看到几条：留下的 + 每段插一条占位（占位关了就是空 developer 节点，不派生消息）
    const afterCount = plan.keptCount + (cfg.placeholder ? runs.length : 0)
    const line = `[slim-context] ${plan.total} → ${afterCount} 条，归档 ${archived} 条`
      + (queued > 0 ? `，${queued} 条排队等 step/start 补写` : '')
      + (cfg.dryRun ? '（dryRun，没真裁）' : '')
    if (cfg.notify) {
      ctx.logger?.info?.(line)
      logLine(`${line} · 会话 ${String(session.id ?? '').slice(-8)} · 第 ${step} 步 · 规则 重${cfg.recentTurns}轮/工具${cfg.keepLastTool ? '留' : '弃'}/占位${cfg.placeholder ? '开' : '关'}`)
    }
    if (problems.length > 0) ctx.logger?.warn?.(`[slim-context] ${problems.join('；')}`)

    // 每次压缩真的落了 surface 替换（含已排队、马上补写）→ 写一次交接（没压缩绝不写）
    if (!cfg.dryRun && (applied > 0 || queued > 0)) {
      writeHandoff({
        session,
        sessionId: String(session.id ?? ''),
        prunedCount: applied + queued,
        savedChars,
        entries,
        at: Date.now(),
      })
    }
    return { trimmed: !cfg.dryRun && (applied > 0 || queued > 0), pruned: applied, queued, savedChars }
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    // 先看「事办完了 / 闲置够久」该不该归档；再按占用做兜底压缩
    if (idle) {
      try {
        idle.check(payload?.agent)
      } catch (error) {
        ctx.logger?.warn?.(`[slim-context] 闲置归档失败（不影响这一轮）：${error?.message ?? error}`)
      }
    }
    try {
      if (!cfg.onlyOnTurnStart || payload.step === 1) trim(payload.agent, payload.step)
    } catch (error) {
      stats.errors += 1
      ctx.logger?.warn?.(`[slim-context] ${error?.message ?? error}`)
    }
    return next()
  })

  return { cfg, stats, trim }
}
