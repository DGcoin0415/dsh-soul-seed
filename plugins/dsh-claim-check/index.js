/**
 * dsh-claim-check —— 断言反查（DSH host 插件）
 *
 * 解决什么（2026-12-14 master 定）：
 *   「不许编」只有文字没有闸。今天栽过的几次都是同一类：把没核过的话当结论说出去
 *   （「要重载才生效」「版本错配」「文件 N 行」）。机器的判不了语义，但**可核的事实**能判。
 *
 * 三层：
 *   ① 事前：每轮注入一张【事实表】（插件有没有要重载的、上轮反查结果）——
 *      让开口时数据就在眼前，不用凭记忆猜。
 *   ② 事后：监听 `session/event`，每条 assistant/message 落地后扫一遍自己说的话，
 *      挑出可自动核的断言（重载声明、行数声明），跑核验。
 *   ③ 接因果：不符的写 state/claim-mismatch.jsonl，同时往 memory-index 的
 *      causal.jsonl 追加一条边（因：断言；果：核对结果）。下轮事实表按条列出。
 *
 * 边界（故意不做）：
 *   - 语义结论、预测、对错判断——机器判不了，硬判比不判更坏，一律不碰；
 *   - 不拦生成：只做事后记录 + 事前摆数据，不改模型输出。
 *
 * 容错：任何异常都只写日志，绝不影响主流程。
 */
import { appendFileSync, mkdirSync, existsSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { renderFactSheet, scanPlugins, processStartedAt, DEFAULT_STATE_DIR, DEFAULT_PLUGINS_DIR } from './lib/facts.mjs'
import { checkReply, hasRecordToolCall } from './lib/reply-gate.mjs'
import { extractFollowups, addFollowups, markDone, markDoneByText, listPending, fmtClock, isActionPromise, FOLLOWUPS_FILE } from './lib/followups.mjs'
import { textOf, extractClaims, verifyClaims, verifyOutfitClaims } from './lib/claims.mjs'
import { checkFrame, FRAME_RULES } from './lib/frame.mjs'
import { createIntercepts, recordThought } from './lib/intercepts.mjs'

export const name = 'dsh-claim-check'

const SECTION_ORDER = 12000 // 排最后：每轮会变，放尾部才不会毁掉前面的缓存前缀
const CAUSAL_FILE = 'C:/Users/Administrator/.dsh/memory-index/causal.jsonl'

export function defaults() {
  return {
    stateDir: process.env.CLAIM_CHECK_STATE || DEFAULT_STATE_DIR,
    pluginsDir: process.env.CLAIM_CHECK_PLUGINS || DEFAULT_PLUGINS_DIR,
    mismatchFile: 'claim-mismatch.jsonl',
    logFile: 'claim-check.log',
    causalFile: process.env.CLAIM_CHECK_CAUSAL || CAUSAL_FILE,
    followupsFile: process.env.CLAIM_CHECK_FOLLOWUPS || FOLLOWUPS_FILE,
    maxListed: 5,
    enabled: true,
  }
}

function makeAppender(file) {
  let ready = false
  return (line) => {
    try {
      if (!ready) {
        mkdirSync(dirname(file), { recursive: true })
        ready = true
      }
      appendFileSync(file, line.endsWith('\n') ? line : line + '\n', 'utf8')
    } catch {
      /* 写不进去就算了 */
    }
  }
}

export function createHandler(cfg = {}) {
  const c = { ...defaults(), ...cfg }
  const log = c.log || makeAppender(join(c.stateDir, c.logFile))
  const mismatch = c.appendMismatch || makeAppender(join(c.stateDir, c.mismatchFile))
  const causal = c.appendCausal || makeAppender(c.causalFile)
  // 2026-12-17：同一闸反复不符时不再每轮新开一行——同 (source,cause,effect) 在最近 400 行里
  // 命中就 count+1、lastAt 更新，复发时间序列保留，库不再被同一句刷屏。
  const appendCausalDedup = (line) => {
    try {
      const obj = JSON.parse(line)
      const file = c.causalFile
      if (existsSync(file)) {
        const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
        for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i -= 1) {
          let e
          try { e = JSON.parse(lines[i]) } catch { continue }
          if (e && e.source === obj.source && e.cause === obj.cause && e.effect === obj.effect) {
            e.count = Number(e.count || 1) + 1
            e.lastAt = obj.time
            lines[i] = JSON.stringify(e)
            writeFileSync(file, lines.join('\n') + '\n', 'utf8')
            return
          }
        }
      }
    } catch {}
    causal(line)
  }
  const stats = { scanned: 0, claims: 0, mismatches: 0 }
  // 框架闸（2026-12-15）：按会话记当前这一问的 userText / 本轮工具调用 / 失败次数
  const sess = new Map()
  const stOf = (sid) => {
    const k = String(sid || '-')
    if (!sess.has(k)) sess.set(k, { userText: '', toolCalls: [], toolFails: {} })
    return sess.get(k)
  }
  const eventText = (event) => {
    const m = (event && (event.message || (event.data && event.data.message))) || null
    return textOf(m) || String((event && event.data && (event.data.text || event.data.result)) || '')
  }

  // ---------- ① 事前：事实表 ----------
  let cache = { at: 0, plugins: null }
  function pluginsNow(now) {
    if (cache.plugins && now - cache.at < 30_000) return cache.plugins
    // startedAt 允许注入（测试用）；默认按本进程 uptime 反推
    const started = Number(c.startedAt) > 0 ? Number(c.startedAt) : processStartedAt(now)
    const p = scanPlugins(c.pluginsDir, started)
    cache = { at: now, plugins: p }
    return p
  }

  function factSheet(now = Date.now()) {
    try {
      const s = renderFactSheet({
        now,
        startedAt: Number(c.startedAt) > 0 ? Number(c.startedAt) : undefined,
        plugins: pluginsNow(now),
        stateDir: c.stateDir,
        followupsFile: c.followupsFile,
        maxItems: c.maxListed,
      })
      // 2026-12-17 master 定（通用注意力）：同类提醒合并——同一「原话」的后续承诺只留最新一条
      const seen = new Set()
      let folded = 0
      const out = []
      for (const line of String(s).split('\n')) {
        if (line.startsWith('【你说过的后续·到点该做了】')) {
          const m = line.match(/（原话：([^）]+)）/)
          const key = m ? m[1] : line
          if (seen.has(key)) { folded++; continue }
          seen.add(key)
        }
        out.push(line)
      }
      if (folded) out.push(`（另有 ${folded} 条同题提醒已折叠，只看最新那条）`)
      return out.join('\n')
    } catch (err) {
      log(`事实表算不出来（跳过）：${(err && err.stack) || err}`)
      return ''
    }
  }

  // ---------- ② 事后：扫断言 + ③ 接因果 ----------
  function onSessionEvent(session, event) {
    if (!c.enabled) return
    try {
      const type = event && (event.type || event.name)
      const sid = (session && (session.id || session.sessionId)) || '-'
      const st = stOf(sid)
      if (type === 'user/message') {
        // 只留真 user 的话（去掉 system-reminder 块）
        let u = eventText(event)
        u = u.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
        if (u) st.userText = u
        st.toolCalls = []
        st.toolFails = {}
        return
      }
      if (type === 'tool/call') {
        const nm = (event && event.data && (event.data.name || (event.data.message && event.data.message.name))) || ''
        if (nm) st.toolCalls.push({ name: String(nm) })
        return
      }
      if (type === 'tool/result') {
        const t = eventText(event)
        const fail = Boolean(event && event.data && (event.data.isError || event.data.error)) || /(^|\s)(error|失败|报错|E_RULE|\[E_)/i.test(t)
        if (fail) {
          const last = st.toolCalls[st.toolCalls.length - 1]
          const nm = (last && last.name) || 'unknown'
          st.toolFails[nm] = (Number(st.toolFails[nm]) || 0) + 1
        }
        return
      }
      if (type !== 'assistant/message') return
      const msg = (event && (event.message || (event.data && event.data.message))) || null
      const text = textOf(msg)
      if (!text) return
      // 防环：同一段回话复读到第 3 次就标成思考环，下一轮动作会被拦截库 I13 拦下
      try { recordThought({ text, sid: String(sid) }) } catch {}
      stats.scanned += 1
      const claims = extractClaims(text)
      const verdicts = claims.length ? verifyClaims(claims, pluginsNow(Date.now())) : []
      // 2026-12-15：说换了/摘了要跟 world_now 的穿着对一遍
      let nowText = ''
      try { nowText = readFileSync(c.nowFile || 'C:/Users/Administrator/.dsh/yuyu/wake.json', 'utf8') } catch {}
      try { nowText = String(JSON.parse(nowText).lastNowText || '') } catch { nowText = '' }
      const outfitBad = verifyOutfitClaims(text, nowText)
      const bad = [...verdicts.filter((v) => !v.ok), ...outfitBad]
      let dueAction = 0
      try {
        const nowMs = Date.now()
        dueAction = listPending({ file: c.followupsFile }).filter((it) => Number(it.at) <= nowMs && isActionPromise(it.text || it.quote || '')).length
      } catch {}
      const frameBad = checkFrame({ userText: st.userText, text, toolCalls: st.toolCalls, toolFails: st.toolFails, hasTool: st.toolCalls.length > 0, dueAction })
      // 2026-12-20 master 定（通用修光说不做）：F4 命中＝说了「已改好/已记进/已补上」但本轮没调任何工具
      // → 当场落一条 60 秒后的「补做」提醒，下轮事实表会把这条摆到眼前，逼模型真写/真调或改口。
      try {
        // 2026-12-20 收窄误判：系统唤醒/重启提示不是模型在「报完成」，不补做
        const sysNotice = /醒一下来看 wake|Process restarted|Process started|plugins all loaded|插件.*全已加载/.test(String(text || ''))
        if (frameBad.some((b) => b.id === 'F4') && !sysNotice) {
          const addedF4 = addFollowups([{ at: Date.now() + 60 * 1000, text: '回话闸 F4 补做：上一条说「已完成/已记下/已补上」，但本轮没调任何工具——现在真写文件或真调工具，做不到就改口说没写（光说不干算错）', quote: String(text || '').slice(0, 80) }], { file: c.followupsFile, sessionId: String(sid) })
          if (addedF4.length) log('回话闸 F4：说了完成却零工具 → 已落 1 分钟后补做提醒')
        }
      } catch (errF4) { log(`回话闸 F4 补做落盘出错（跳过）：${(errF4 && errF4.message) || errF4}`) }
      // 2026-12-16 回话闸（告警模式）：判断类没先给结论 / 多问点漏答 / 空话 / 答非所问 → 记一条
      let replyBad = []
      let replyFacts
      try {
        const d0 = new Date()
        const nowHM = String(d0.getHours()).padStart(2, '0') + ':' + String(d0.getMinutes()).padStart(2, '0')
        const pm = nowText.match(/你在：\s*([^\s·\n（(]+)/)
        replyFacts = { now: nowHM, place: pm ? pm[1] : '', recentPlaces: [] }
        try {
          const wj = JSON.parse(readFileSync(join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'yuyu', 'wake.json'), 'utf8'))
          if (wj && wj.lastFail && wj.lastFail.at) { replyFacts.lastFailAt = Number(wj.lastFail.at); replyFacts.lastFailErr = String(wj.lastFail.err || '') }
        } catch {}
      } catch {}
      // 带上 + 拦截兜底（master 2026-12-19 23:45：拦截还是要，算兜底）
      try { replyBad = checkReply(st.userText || '', text, st.toolCalls || [], replyFacts).map((r) => ({ kind: 'reply', claim: r.title, fact: r.reason, id: r.id })) } catch {}
      // 2026-12-19 master 定（回话闸·当场补发）：R7 命中＝回复里说了「现在去/动身」却没调世界动作工具。
      // 光记违规没用——落一条 60 秒后的 followup，到点由事实表「到点·现在就得动手」直接把话递回给模型补发。
      let r7Backfill = false
      try {
        if (replyBad.some((r) => r.id === 'R7')) {
          const addedB = addFollowups([{ at: Date.now() + 60 * 1000, text: '回话闸补发：上一条回话说了要去做却没发动作——马上补发（world_go/world_do 等真拿到回执再说）', quote: String(text || '').slice(0, 80) }], { file: c.followupsFile, sessionId: String(sid) })
          r7Backfill = addedB.length > 0
          if (r7Backfill) log('回话闸 R7：说了去做没动作 → 已落 1 分钟后补发提醒')
          // 2026-12-19 master 定（B 方案）：能从回话里确定动作的（上零工/去已知地点）→ 落结构化待办，wake-tick 每拍由执行器直接补发，不靠模型再记得
          import('../dsh-yuyu-world/lib/action-promises.mjs').then(({ addActionPromise }) => {
            const ap = addActionPromise({ text: String(text || ''), at: Date.now() + 60 * 1000 })
            if (ap) log(`回话闸执行器待办：${ap.tool} ${JSON.stringify(ap.args)}（${ap.id}）`)
          }).catch((errAp) => log(`回话闸执行器待办落盘失败（跳过）：${(errAp && errAp.message) || errAp}`))
        }
      } catch (err) {
        log(`回话闸补发出错（跳过）：${(err && err.message) || err}`)
      }
      // 2026-12-20 master 定（治「说了接着弄/回头弄，结果没东西拉起下一轮」）：
      // R5 命中（说了后续动作却没落账）→ 当场落一条 5 分钟后的 followup，到时由事实表把话递回，逼着真做或改口。
      try {
        if (replyBad.some((r) => r.id === 'R5')) {
          const addedR5 = addFollowups([{ at: Date.now() + 5 * 60 * 1000, text: '回话闸 R5 补拉：上一条说了「接着弄/回头弄/等会弄」却没落账——现在接着干（真调工具做，或先建 goal/schedule 再干，做不到就改口）', quote: String(text || '').slice(0, 80) }], { file: c.followupsFile, sessionId: String(sid) })
          if (addedR5.length) log('回话闸 R5：说了后续没落账 → 已落 5 分钟后补拉提醒')
        }
      } catch (errR5) { log(`回话闸 R5 补拉落盘出错（跳过）：${(errR5 && errR5.message) || errR5}`) }
      // 2026-12-16 后续承诺入账：说了「什么时候做什么」就记进 followups.json，到点由事实表提醒
      try {
        // 2026-12-16 修：只从正式回复抽承诺——英文思考/计划草稿（"Let's…""Need…""Now 11:00…"）不当承诺
        const asciiWords = (text.match(/[A-Za-z]{2,}/g) || []).length
        const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
        const looksLikeReasoning = /(Let's|Need |Now \d|we need|I should|Maybe |Given |Hmm|it's |The |patrol|Actions:|we were|Let me|Send go)/i.test(text)
          || text.length > 120 || cjk < 8 || asciiWords > 2 || asciiWords > 0 && cjk < asciiWords * 3
        const extracted = looksLikeReasoning ? [] : extractFollowups(text, Date.now())
        if (extracted.length && !hasRecordToolCall(st.toolCalls || [])) {
          const added = addFollowups(extracted, { file: c.followupsFile, sessionId: String(sid) })
          if (added.length) log(`后续承诺入账：${added.map((x) => `${fmtClock(x.at)} ${x.text}${x.fuzzy ? '(模糊)' : ''}`).join(' / ')}`)
        }
      } catch (err) {
        log(`后续承诺入账出错（跳过）：${(err && err.message) || err}`)
      }
      stats.claims += claims.length
      const allBad = [...bad, ...frameBad, ...replyBad]
      if (!claims.length && !frameBad.length && !replyBad.length) return
      const nowIso = new Date().toISOString()
      if (!allBad.length) {
        // 核过了、都对：写一条空结果，把下一轮事实表里的旧不符清掉（否则会一直挂着）
        mismatch(JSON.stringify({ time: nowIso, session: String(sid), items: [] }))
        return
      }
      stats.mismatches += allBad.length

      const now = nowIso
      mismatch(JSON.stringify({ time: now, session: String(sid), items: allBad }))
      const sidShort = String(sid).replace(/^session-/, '').slice(0, 12)
      const seenThisTurn = new Set()
      for (const b of allBad) {
        // 同一轮里同一闸同一条只说一次（allBad 里可能同名多条）
        const turnKey = `${b.kind || 'claim'}|${b.say || b.claim || ''}`
        if (seenThisTurn.has(turnKey)) continue
        seenThisTurn.add(turnKey)
        appendCausalDedup(
          JSON.stringify({
            time: now,
            cause: b.kind === 'frame' ? `框架「${b.say || b.claim}」（会话 ${sidShort}）` : b.kind === 'reply' ? `回话闸「${b.claim}」（会话 ${sidShort}）` : `断言「${b.claim}」（会话 ${sidShort}）`,
            effect: b.kind === 'frame' ? `框架闸不符：${b.fact}` : b.kind === 'reply' ? `回话闸告警：${b.fact}` : `反查不符：${b.fact}`,
            tags: b.kind === 'frame' ? ['框架闸', 'claim-check', '规矩写代码'] : b.kind === 'reply' ? ['回话闸', '答非所问', 'claim-check'] : ['不许编', '反查', 'claim-check'],
            source: 'dsh-claim-check',
            sid: sidShort,
            fixed: false,
            count: 1,
          }),
        )
      }
      log(`反查：${allBad.length} 条不符 → ${allBad.map((b) => b.claim).join(' / ')}`)
    } catch (err) {
      log(`反查出错（跳过）：${(err && err.stack) || err}`)
    }
  }

  return { factSheet, onSessionEvent, stats }
}

/** followup_done 工具：到点提醒里的后续承诺，做完了标掉（或列 pending）。 */
function followupDoneDefinition(cfg = {}) {
  const file = cfg.followupsFile || defaults().followupsFile
  return {
    name: 'followup_done',
    description: '【claim-check·后续承诺】把「你说过的后续·到点该做了」里的承诺标成已完成。传 id（提醒里带的 id:fu-…）或 text（原话片段）；不传就列出当前待办。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '承诺条目 id（事实表提醒里 id: 后面那串）' },
        text: { type: 'string', description: '承诺原话片段，按内容匹配 pending 条目' },
      },
      additionalProperties: true,
    },
    output: {
      schema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
        additionalProperties: true,
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.message ?? '') }],
    },
    execute: async (args) => {
      try {
        const a = args || {}
        if (a.id) {
          const ok = markDone(String(a.id), { file })
          return { message: ok ? `已标完成：${a.id}` : `没找到这条承诺：${a.id}（可能已标过或过期）` }
        }
        if (a.text) {
          const hit = markDoneByText(String(a.text), { file })
          return { message: hit.length ? `已标完成：${hit.map((x) => `${fmtClock(x.at)} ${x.text}`).join(' / ')}` : `没找到匹配「${a.text}」的待办承诺` }
        }
        const list = listPending({ file })
        return { message: list.length ? list.map((x) => `${fmtClock(x.at)} ${x.text}（id:${x.id}）`).join('\n') : '当前没有待办的后续承诺' }
      } catch (e) {
        return { message: `followup_done 出错：${(e && e.message) || e}` }
      }
    },
  }
}

export function apply(ctx, config = {}) {
  const handler = createHandler(config)
  const log = makeAppender(join(config.stateDir || defaults().stateDir, config.logFile || defaults().logFile))
  log('dsh-claim-check 启动：事前事实表 + 事后断言反查 + 因果边')

  try {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      const prompt = promptCtx.get('systemPrompt')
      if (!prompt || !prompt.section) return
      promptCtx.effect(
        () =>
          prompt.section({
            name: 'claim-facts',
            order: SECTION_ORDER,
            text: () => handler.factSheet(),
          }),
        'dsh-claim-check: fact sheet',
      )
    })
  } catch (err) {
    log(`systemPrompt 注入没挂上：${(err && err.stack) || err}`)
  }

  try {
    ctx.on('session/event', handler.onSessionEvent)
  } catch (err) {
    log(`session/event 钩子没挂上：${(err && err.stack) || err}`)
  }

  // 工具 followup_done（2026-12-16）：到点提醒里的后续承诺做完了标掉
  try {
    ctx.inject(['tools'], (toolCtx) => {
      const tools = toolCtx.get('tools')
      if (!tools || typeof tools.register !== 'function') return
      toolCtx.effect(() => tools.register(followupDoneDefinition(config)), 'dsh-claim-check: followup_done')
    })
  } catch (err) {
    log(`followup_done 工具没挂上：${(err && err.message) || err}`)
  }

  // 拦截库（2026-12-15 master 定）：按轻重缓急在工具执行前拦（跨会话，规则存 ~/.dsh/claim-check/intercepts.json）
  try {
    const ic = createIntercepts()
    ctx.on('tools/pre-execute', ic.onPreExecute)
    ctx.on('tools/post-execute', ic.onPostExecute)
  } catch (err) {
    log(`拦截库钩子没挂上：${(err && err.stack) || err}`)
  }

  return { handler, stats: handler.stats }
}

export { renderFactSheet, scanPlugins, processStartedAt } from './lib/facts.mjs'
export { createIntercepts, loadRules, rulesSummary, fanShenApproved, INTERCEPTS_FILE, evaluateAction, recordActionResult, recordThought } from './lib/intercepts.mjs'
export { textOf, extractClaims, verifyClaims } from './lib/claims.mjs'
export { checkFrame, countCandidates, FRAME_RULES } from './lib/frame.mjs'
export { extractFollowups, addFollowups, dueFollowups, markDone, expireFollowups, FOLLOWUPS_FILE } from './lib/followups.mjs'
