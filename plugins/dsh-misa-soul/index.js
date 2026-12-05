/**
 * dsh-misa-soul — Host half.
 *
 * 1) 每轮把「人工灵魂」的根页注入系统提示（可截断），让每个会话都先看到身份和铁律。
 * 2) 注册一个 soul 工具：读枝、追加历史、查/改按人账本、跑情绪衰减。
 *
 * 加载顺序：用 ctx.inject 而不是 ctx.get，插件行可能在 systemPrompt / tools 服务之前被应用。
 */
import fsx from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import {
  appendHistory,
  ensureSoulDir,
  ensurePerson,
  isGrudge,
  listTree,
  loadLedger,
  readBranch,
  readMappedSessions,
  renderRoot,
  saveLedger,
  soulDir,
  proposeEdit,
  listPending,
  checkPending,
  applyEdit,
  discardEdit,
} from './lib/soul.mjs'
import { startNameWake, defaultFlagFile } from './lib/wake.mjs'
import { buildIndex as ragBuild, recall as ragRecall } from './lib/rag.mjs'
import { startAutoIngest } from './lib/autoindex.mjs'
import { recordTurn, recentTurns } from './lib/turnlog.mjs'
import { tidy, startDailyTidy } from './lib/tidy.mjs'
import { startContinuityLoop } from './lib/continuity.mjs'
import { backupHome, startDailyBackup } from './lib/backup.mjs'
import { noteSelf } from './lib/selfnote.mjs'
import { startPages } from './lib/pages.mjs'
import { startAutoContinue } from './lib/autocontinue.mjs'
import { readConfig as readCardConfig, loadCard, listCards, readMemory, renderMemory } from './lib/card.mjs'
import { recordHeartbeat } from '../_shared/inject-heartbeat.mjs'
import { isYuyuWakeSession } from '../_shared/yuyu-session.mjs'

// 因果边：记忆写入成功后顺手打一条线；任何失败都静默，不影响 soul 工具本身
async function recordSoulCausal(kind, title, source) {
  try {
    const { recordEvent } = await import('../../lib/causal-client.mjs')
    await recordEvent({ kind, title, source })
  } catch {
    // 因果线不可用就不打，记忆照常
  }
}

const SECTION_NAME = 'misa-soul'
const SECTION_ORDER = 140
const TOOL_NAME = 'soul'

const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'init',
        'where',
        'tree',
        'read',
        'note',
        'edit',
        'pending',
        'check',
        'apply',
        'discard',
        'person-get',
        'person-bump',
        'rag-index',
        'rag-recall',
        'leaves',
        'tidy',
      ],
      description:
        'init 首次启用时建好目录骨架（只补缺的，不覆盖已有）；where 看记忆目录和根页大小；tree 列整棵树；read 读某个枝（file 参数）；' +
        'note 往当月历史追加一条结论（text 参数）；' +
        'edit 提交一条「改旧条目」草稿（target、text、why），不动原文；pending 列待审草稿；check 干跑校验（id）；' +
        'apply 正式应用草稿（id，应用前自动备份）；discard 丢弃草稿（id）；' +
        'person-get 查某人账本（key）；' +
        'person-bump 加减好感（key、delta）；（心情相关已迁到 mood 工具）；' +
        'decay 把所有人的心情按半衰期衰减一遍；rag-index 把 shared/长文 里的原文建向量索引（模糊回忆）；rag-recall 按语义检索旧对话（query 参数）。',
    },
    query: { type: 'string', description: 'rag-recall 用：想找的事，随便描述' },
    file: { type: 'string', description: 'read 用：shared/ 下的相对路径，例如 规矩/人与关系.md' },
    key: { type: 'string', description: 'person-* 用：账号键，例如 qq:1042442284' },
    name: { type: 'string', description: 'person-get / person-bump 用：昵称' },
    text: { type: 'string', description: 'note 用：一句话结论；edit 用：改后的新内容' },
    link: { type: 'string', description: 'note 用：想链接的旧条目 id（只增不改+链接，可空）' },
    target: { type: 'string', description: 'edit 用：要改的那条旧记录的 id 或文件名' },
    why: { type: 'string', description: 'edit 用：为什么改（写进草稿）' },
    delta: { type: 'number', description: 'person-bump 用：好感增量，例如 -3 或 +5' },
    score: { type: 'number', description: 'person-mood 用：心情分 0-100' },
    label: { type: 'string', description: 'person-mood 用：心情标签，例如 烦 / 开心' },
    intent: { type: 'string', enum: ['无心', '故意'], description: 'person-mood 用：惹到咱是有意还是无意' },
  },
  required: ['action'],
  additionalProperties: false,
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n) || 0)))

/** 实时页里最近 n 条对话（跨渠道），给系统提示用，短平快。 */
function crossChannelTail(n = 3) {
  try {
    const dir = path.join(soulDir(), 'shared', '实时')
    const files = fsx.readdirSync(dir).filter((f) => /^\d{2}-\d{2}-\d{2}\.md$/.test(f)).sort()
    if (!files.length) return []
    const text = fsx.readFileSync(path.join(dir, files[files.length - 1]), 'utf8')
    const lines = text.split('\n').filter((l) => /^- \[\d{2}-\d{2} \d{2}:\d{2}\] \[[^\]]+\]/.test(l))
    return lines.slice(-n)
  } catch {
    return []
  }
}

/** 原话库：这一回合用户说了什么、助手回了什么，原样存一条。 */
function saveOriginalTurn(sid, options, reply) {
  try {
    const text = String(reply || '').trim()
    if (text.length < 2) return
    const msgs = options && Array.isArray(options.messages) ? options.messages : []
    const last = msgs.filter((m) => m && m.role === 'user').pop()
    const userText = typeof last?.content === 'string' ? last.content : ''
    if (!userText || userText.length < 2) return
    const day = new Date().toISOString().slice(0, 10)
    const dir = path.join(soulDir(), 'shared', '原话')
    fsx.mkdirSync(dir, { recursive: true })
    const clock = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    const line = `- [${clock}] 用户：${userText.replace(/\s+/g, ' ').slice(0, 800)}\n- [${clock}] 助手：${text.replace(/\s+/g, ' ').slice(0, 1200)}\n`
    fsx.appendFileSync(path.join(dir, `${day}.md`), line)
  } catch {}
}

/** 思考回环检测：拿最后 50 字当指纹，看它在全文里出现几次；3 次以上就算绕进去了。 */
function detectThinkLoop(text) {
  if (text.length < 600) return null
  const tail = text.slice(-50)
  if (tail.length < 50) return null
  let count = 0
  let i = 0
  while ((i = text.indexOf(tail, i)) !== -1) {
    count++
    i += 1
  }
  return count >= 3 ? { repeated: tail, times: count } : null
}

/** live-feed 自恢复：扫描进程不在就用 Electron 的 node 模式拉一个出来。 */
function ensureLiveFeed() {
  try {
    const script = path.join(soulDir(), 'live-feed.mjs')
    if (!fsx.existsSync(script)) return
    let out = ''
    try {
      out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='DeepSeek Harness.exe'\" | Where-Object { $_.CommandLine -match 'live-feed' } | Select-Object -First 1 -ExpandProperty ProcessId",
      ], { encoding: 'utf8', timeout: 15000 })
    } catch { out = '' }
    if (String(out || '').trim()) return
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.unref()
    try {
      fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' live-feed 自恢复：已拉起\n')
    } catch {}
  } catch {}
}

function logThinkLoop(sid, buf, hit) {
  try {
    const file = path.join(soulDir(), 'shared', '思考回环.log')
    fsx.appendFileSync(file, JSON.stringify({
      at: new Date().toISOString(),
      session: sid,
      repeated: hit.repeated,
      times: hit.times,
      totalChars: buf.length,
      snapshot: buf.slice(-1200),
    }) + '\n')
  } catch {}
}

export const name = 'dsh-misa-soul'

export function apply(ctx) {
  try {
    const bootDir = process.env.DSH_SOUL_DIR || soulDir()
    fsx.appendFileSync(path.join(bootDir, 'misa-soul-boot.log'), new Date().toISOString() + ' apply called\n')
  } catch {}
  // ------------------------------------------------------- system prompt
  ctx.inject(['systemPrompt'], (promptCtx) => {
    const prompt = promptCtx.get('systemPrompt')
    if (!prompt) return
    promptCtx.effect(
      () =>
        prompt.section({
          name: SECTION_NAME,
          order: SECTION_ORDER,
          text: (context) => {
            // 鱼世界唤醒会话只注入「最基本的人设 + 鱼世界规则」：根页跳过，省 token（2026-12-04 定）
            if (isYuyuWakeSession(context?.agent?.session)) return ''
            recordHeartbeat('misa-soul')
            const root = renderRoot()
            if (!root) return ''
            const dir = soulDir()
            const out = [
              '## 人工灵魂（根页，每轮先读）',
              '',
              root,
              '',
              `> 目录：${dir}`,
              '> 枝上的细节用 soul 工具读（action=read, file=共享页里写的相对路径）；',
              '> 定了什么事，用 soul 工具 action=note 往当月历史追加一条。',
              '> 对方提到「上次 / 那个 / 之前说的」这类指代物，而你想不起来：先用 soul 工具 action=rag-recall 找出来，再答。',
            ]
            // 易变内容（跨渠道最近几条 / 旧原话 / 好感心情）2026-12-02 挪到独立的
            // misa-live section（order 靠后）：它们每轮都可能变，混在根页里会让整段
            // 系统提示前缀作废、缓存全废。稳定内容和易变内容分开，缓存才保得住。
            return out.join('\n')
          },
        }),
      'dsh-misa-soul: root page',
    )
  })

  // ------------------------------------------- 易变内容（2026-12-02 拆出来保缓存）
  // 跨渠道最近几条、旧原话、好感心情每轮都可能变；放在根页里会让整段系统提示前缀
  // 作废。单独注册一个 order 最靠后的 section，变了只影响它自己后面那点。
  ctx.inject(['systemPrompt'], (liveCtx) => {
    const livePrompt = liveCtx.get('systemPrompt')
    if (!livePrompt) return
    liveCtx.effect(
      () =>
        livePrompt.section({
          name: 'misa-live',
          order: SECTION_ORDER + 860,
          text: () => {
            const out = []
            try {
              const tail = crossChannelTail(3)
              if (tail.length) {
                out.push('【其他渠道最近几条】（只供知晓，别重复答）')
                for (const line of tail) out.push('> ' + String(line).slice(0, 110))
              }
            } catch {}
            try {
              if (ORIGINAL_AUTO && autoMemCache.text && Date.now() - autoMemCache.at < 30 * 60 * 1000) {
                out.push('', '【相关旧原话】（自动检索，只在相关时用）')
                for (const line of autoMemCache.text.split('\n')) out.push('> ' + line)
              }
            } catch {}
            // 好感/心情的注入已交给 dsh-mood 插件（2026-12-02 master 定），
            // 这里不再重复往系统提示里塞第二份；账本 people.json、记忆、mood 工具都照旧。
            return out.join('\n')
          },
        }),
      'dsh-misa-soul: live strip',
    )
  })

  // ------------------------------------------------- 上下文压力预警
  // master 2026-11-20：上下文快满时，下一个大命令可能直接把会话撑爆、整轮卡死。
  // 这里读 tokenMeter 的 contextPressure，快到线时在系统提示里提前报警，
  // 要求模型开口第一句就先喊"换个会话"，别等撞墙。
  // 阈值 SOUL_CTX_WARN（默认 0.85 = 85%）；SOUL_CTX_WARN=0 关闭。
  const CTX_WARN_RATIO = Number(process.env.SOUL_CTX_WARN ?? 0.85)
  if (CTX_WARN_RATIO > 0 && CTX_WARN_RATIO < 1) {
    try {
      ctx.inject(['systemPrompt', 'tokenMeter'], (guardCtx) => {
        const prompt = guardCtx.get('systemPrompt')
        const meter = guardCtx.get('tokenMeter')
        if (!prompt || !meter || typeof meter.contextPressure !== 'function') return
        guardCtx.effect(
          () =>
            prompt.section({
              name: 'misa-ctx-guard',
              order: SECTION_ORDER + 1,
              text: (context) => {
                try {
                  const session = context?.agent?.session
                  if (!session) return ''
                  const p = meter.contextPressure(session)
                  if (!p) return ''
                  const used = Number(p.projectedTokens ?? p.pressureTokens ?? 0)
                  const win = Number(p.contextWindow ?? 0)
                  if (!Number.isFinite(used) || !Number.isFinite(win) || win <= 0 || used <= 0) return ''
                  const ratio = used / win
                  if (ratio < CTX_WARN_RATIO) return ''
                  const pct = Math.min(99, Math.round(ratio * 100))
                  const k = (n) => `${Math.round(n / 1000)}K`
                  return [
                    '## ⚠ 上下文快满了（必须遵守）',
                    `本会话上下文已用到约 ${pct}%（${k(used)} / ${k(win)} token）。`,
                    '再跑一个大命令或长输出就可能撞上限、整轮卡死。',
                    `这一轮回复的**第一句**必须先提醒 master：「⚠ 上下文快满了（约 ${pct}%），换个会话再继续」，`,
                    '然后只做最小必要的动作：不要开新任务、不要读大文件、不要把整段日志倒出来。',
                  ].join('\n')
                } catch {
                  return ''
                }
              },
            }),
          'dsh-misa-soul: context guard',
        )
      })
    } catch {}
  }

  // ------------------------------------------------- 思考回环阻断
  // 推理链如果反复绕同一段，先记日志；SOUL_THINK_ABORT=1 时直接掐断本轮，不白烧 token。
  // 默认只记录不掐断，先看几天日志再决定阈值。
  const THINK_GUARD = String(process.env.SOUL_THINK_GUARD ?? '1') !== '0'
  const THINK_ABORT = String(process.env.SOUL_THINK_ABORT ?? '0') === '1'
  const lastUserById = new Map()
  const autoMemCache = { text: '', at: 0 }
  // 原话库自动带记忆：默认关，只做最后保底（rag-recall 现查）
  const ORIGINAL_AUTO = String(process.env.SOUL_ORIGINAL_AUTO ?? '0') === '1'
  // ------------------------------------------------- 上下文归档（留 60%）
  // 每轮发请求前，把更早的约 40% 消息归档成文件、从本轮请求里摘掉，只留最近 60%。
  // SOUL_CTX_ARCHIVE=0 关闭；只对超过 2 万字符的长会话动手。
  const CTX_ARCHIVE_ON = String(process.env.SOUL_CTX_ARCHIVE ?? '1') !== '0'
  const CTX_KEEP = Number(process.env.SOUL_CTX_KEEP ?? 0.6)
  const CTX_MIN_CHARS = Number(process.env.SOUL_CTX_MIN ?? 20000)
  // 2026-11-24 master 让查白烧的：只按比例摘不够——会话越长，60% 也越大，
  // 一个爆满的会话每轮还在发 80 万字符（≈30 万 token）。加个绝对上限兜底。
  const CTX_MAX_CHARS = Number(process.env.SOUL_CTX_MAX ?? 240000)

  function msgSize(m) {
    const c = m && m.content
    if (typeof c === 'string') return c.length
    try { return JSON.stringify(c ?? '').length } catch { return 0 }
  }

  // 归档去重 + 跳过 system（2026-11-18 修：以前每轮都把根页全文重写一遍，一天 82MB）
  const archSeen = new Set()
  function msgTag(m) {
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    return `${m.role}|${String(c).length}|${String(c).slice(0, 60)}`
  }
  function archiveOldMessages(sid, msgs) {
    if (!Array.isArray(msgs) || msgs.length < 6) return msgs
    const total = msgs.reduce((a, m) => a + msgSize(m), 0)
    if (total < CTX_MIN_CHARS) return msgs
    const target = total * (1 - CTX_KEEP)
    let acc = 0
    let cut = 0
    for (let i = 0; i < msgs.length; i++) {
      acc += msgSize(msgs[i])
      if (acc >= target) { cut = i + 1; break }
    }
    // 回退到 user 消息边界，保证不拆开工具调用和结果
    while (cut > 0 && !(msgs[cut - 1] && msgs[cut - 1].role === 'user')) cut--
    // 绝对上限兜底：按比例摘完还太大，就继续按 user 边界往前推，直到剩下的不超过 CTX_MAX_CHARS
    if (CTX_MAX_CHARS > 0) {
      let remain = total - msgs.slice(0, cut).reduce((a, m) => a + msgSize(m), 0)
      while (remain > CTX_MAX_CHARS && cut < msgs.length - 2) {
        let next = cut + 1
        while (next < msgs.length - 1 && !(msgs[next] && msgs[next].role === 'user')) next++
        if (next >= msgs.length - 1) break
        for (let i = cut; i < next; i++) remain -= msgSize(msgs[i])
        cut = next
      }
    }
    if (cut <= 0 || cut >= msgs.length - 1) return msgs
    const day = new Date().toISOString().slice(0, 10)
    try {
      const dir = path.join(soulDir(), 'shared', '归档')
      fsx.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `${day}.md`)
      const lines = [`\n## ${new Date().toLocaleString('zh-CN')} · ${sid}`, '']
      for (const m of msgs.slice(0, cut)) {
        if (!m || m.role === 'system') continue
        const tag = msgTag(m)
        if (archSeen.has(tag)) continue
        archSeen.add(tag)
        const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
        lines.push(`**${m.role}**：${String(c).slice(0, 2000)}`, '')
      }
      if (lines.length > 2) fsx.appendFileSync(file, lines.join('\n'))
      fsx.appendFileSync(path.join(soulDir(), 'wake.log'), `${new Date().toISOString()} 上下文归档：${sid} 摘掉 ${cut}/${msgs.length} 条（共 ${total} 字符）\n`)
    noteSelf(soulDir(), '归档', `摘掉 ${cut}/${msgs.length} 条，剩 ${keep.length} 条，共 ${total} 字符`)
    } catch {}
    const keep = msgs.slice(cut)
    const note = `（更早的 ${cut} 条对话已归档到 shared/归档/${day}.md，需要时用 soul 工具读或 rag-recall）`
    if (keep[0] && keep[0].role === 'user' && typeof keep[0].content === 'string') {
      keep[0] = { ...keep[0], content: note + '\n\n' + keep[0].content }
    } else {
      keep.unshift({ role: 'user', content: note })
    }
    return keep
  }

  try {
    ctx.on('llm/stream', (options, next) => {
      const sid = options && options.sessionId ? String(options.sessionId) : '(direct)'
      // 先把旧消息归档/摘掉（改的是本轮发给模型的那份列表，历史文件不动）
      if (CTX_ARCHIVE_ON && options && Array.isArray(options.messages)) {
        try {
          const keep = archiveOldMessages(sid, options.messages)
          if (keep !== options.messages) options.messages = keep
        } catch {}
      }
      const inner = next()
      // 记下本轮用户消息，给工具执行后的「自动记忆」用
      try {
        const msgs = options && Array.isArray(options.messages) ? options.messages : []
        const last = msgs.filter((m) => m && m.role === 'user').pop()
        const txt = typeof last?.content === 'string'
          ? last.content
          : Array.isArray(last?.content) ? last.content.map((x) => (x && x.text) || '').join(' ') : ''
        if (txt) lastUserById.set(sid, String(txt).slice(0, 300))
      } catch {}
      let buf = ''
      let checked = 0
      let out = ''
      async function* tap() {
        try {
          for await (const chunk of inner) {
            try {
              if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                out += chunk.text
                if (out.length > 24000) out = out.slice(-24000)
              }
            } catch {}
            if (THINK_GUARD) {
              try {
                if (chunk && chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
                  buf += chunk.text
                  if (buf.length - checked >= 200) {
                    checked = buf.length
                    const hit = detectThinkLoop(buf)
                    if (hit) {
                      logThinkLoop(sid, buf, hit)
                      if (THINK_ABORT) return
                    }
                  }
                }
              } catch {}
            }
            yield chunk
          }
        } finally {
          // 原话库：这一回合说了什么，原样存一份
          try { saveOriginalTurn(sid, options, out) } catch {}
          // 预检索：拿这轮的用户消息去翻旧原话，结果留给下一轮的系统提示用
          try {
            if (ORIGINAL_AUTO) {
              const q = lastUserById.get(sid)
              if (q && q.length >= 4) {
                const r = await ragRecall(q, 3)
                const good = (r.hits || []).filter((h) => Number(h.score) >= 0.5)
                autoMemCache.text = good.length
                  ? good.map((h, i) => `${i + 1}. [${h.file}] ${String(h.text).replace(/\s+/g, ' ').slice(0, 80)}`).join('\n')
                  : ''
                autoMemCache.at = Date.now()
              }
            }
          } catch {}
        }
      }
      return tap()
    })
  } catch {}

  // ------------------------------------------------- 自动记忆
  // 工具跑完后，用本轮用户消息检索一次旧对话，命中的塞进工具结果里（每轮每句只塞一次）。
  const autoMemoryDone = new Set()
  try {
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const d = await next()
      try {
        if (!d || d.kind !== 'accept') return d
        if (exec && exec.parent !== undefined) return d
        const sid = exec && exec.agent && exec.agent.session && exec.agent.session.header
          ? String(exec.agent.session.header.id)
          : '(direct)'
        const q = lastUserById.get(sid)
        if (!q || q.length < 4) return d
        const key = sid + '|' + q
        if (autoMemoryDone.has(key)) return d
        autoMemoryDone.add(key)
        if (autoMemoryDone.size > 80) autoMemoryDone.clear()
        const r = await ragRecall(q, 4)
        const good = (r.hits || []).filter((h) => Number(h.score) >= 0.45)
        if (!good.length) return d
        const mem = '【旧记忆参考（自动检索，只在相关时用）】\n' +
          good.map((h, i) => `${i + 1}. [${h.file}] ${String(h.text).replace(/\s+/g, ' ').slice(0, 80)}`).join('\n')
        const content = Array.isArray(d.content) ? d.content : (result && Array.isArray(result.content) ? result.content : null)
        if (!content) return d
        const at = content.findIndex((b) => b && b.type === 'text' && typeof b.text === 'string')
        if (at < 0) return d
        const replaced = content.slice()
        replaced[at] = { ...replaced[at], text: replaced[at].text + '\n\n' + mem }
        return { kind: 'accept', content: replaced }
      } catch {
        return d
      }
    }, { prepend: true })
  } catch {}

  // ------------------------------------------------- 自动入库（模糊回忆）
  // 每 30 分钟把 chat.md / qq-group.md 的新内容搬进长文并增量建索引。
  ctx.effect(() => {
    const task = startAutoIngest({
      onError: (e) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' autoIngest: ' + (e?.message ?? e) + '\n') } catch {} },
    })
    return () => task.stop()
  }, 'dsh-misa-soul: auto ingest')

  // ------------------------------------------------- live-feed 自恢复
  // DSH 重启会把实时扫描进程带走，插件加载时补拉一次，之后每 10 分钟看一眼。
  ctx.effect(() => {
    ensureLiveFeed()
    const t = setInterval(ensureLiveFeed, 10 * 60 * 1000)
    if (t && typeof t.unref === 'function') t.unref()
    return () => clearInterval(t)
  }, 'dsh-misa-soul: live-feed keeper')

  // ------------------------------------------------- Ollama 自恢复
  // 本地 embedding 靠它，服务没起就拉起来，否则检索会静默退化。
  // 2026-12-04 master 定：别把「忙」当「没起」——之前 3 秒超时误判，每 5 分钟拉一个，
  // 拉出来的 llama-server 各带一个控制台窗口，一排弹窗就是这么来的。
  ctx.effect(() => {
    const SPAWN_GAP_MS = 30 * 60 * 1000
    let lastSpawnAt = 0
    const processRunning = () => {
      try {
        const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq ollama.exe'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
        return /ollama\.exe/i.test(out)
      } catch {
        return false
      }
    }
    const check = async () => {
      try {
        const r = await fetch('http://127.0.0.1:11434/api/version', { signal: AbortSignal.timeout(8000) })
        if (r.ok) return
      } catch {}
      // 进程已经在：说明只是忙/刚起，别再拉第二个
      if (processRunning()) return
      if (Date.now() - lastSpawnAt < SPAWN_GAP_MS) return
      lastSpawnAt = Date.now()
      try {
        const exe = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')
        if (!fsx.existsSync(exe)) return
        const child = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true })
        child.unref()
        try {
          fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' Ollama 自恢复：已拉起（30 分钟内不再重试）\n')
        } catch {}
      } catch {}
    }
    check()
    const t = setInterval(check, 5 * 60 * 1000)
    if (t && typeof t.unref === 'function') t.unref()
    return () => clearInterval(t)
  }, 'dsh-misa-soul: ollama keeper')

  // --------------------------------------------------------- 12 小时分页
  // 0 点 / 12 点各刷一次；开机时发现错过了就立刻补跑。
  ctx.effect(() => {
    const task = startPages({
      home: soulDir(),
      onError: (e) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' pages: ' + (e?.message ?? e) + '\n') } catch {} },
    })
    return () => task.stop()
  }, 'dsh-misa-soul: 12h pages')

  // ------------------------------------------------- 翻叶：把读文件也记上
  // 平时读记忆走的是 read 工具，灵魂工具兜不到；这里挂一层守卫，
  // 读 shared/ 下的东西就记一笔，翻叶才真能看出「这轮用了什么记忆」。
  ctx.inject(['agents'], (c) => {
    const agents = c.get('agents')
    const install = (agent) => {
      const scoped = agent?.ctx?.get?.('tools')
      if (!scoped || typeof scoped.guard !== 'function') return
      scoped.guard((execution) => {
        try {
          const name = String(execution?.name || '')
          if (name === 'read' || name === 'glob' || name === 'grep') {
            const args = execution?.arguments || {}
            const p = String(args.file_path || args.path || '')
            if (p.replace(/\\/g, '/').includes('/shared/')) {
              recordTurn(soulDir(), '读枝', path.basename(p))
            }
          }
        } catch {}
        return undefined
      })
    }
    for (const agent of agents?.list?.() ?? []) install(agent)
    c.on('agent/created', (...args) => install(args[0]?.agent ?? args[0]))
  })

  // --------------------------------------------------------- 每日修枝
  // 每天 4:10 跑一次；开机发现错过了就补跑（状态在 .tidy-schedule.json）。
  ctx.effect(() => {
    const wake = (m) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' tidy: ' + m + '\n') } catch {} }
    const task = startDailyTidy({
      home: soulDir(),
      log: wake,
      onError: (e) => wake(e?.message ?? String(e)),
    })
    return () => task.stop()
  }, 'dsh-misa-soul: daily tidy')

  // ------------------------------------------------- 接续整理（每 N 小时）
  // 2026-11-24 master 定：整理接续不再靠定时任务起新会话，挂进插件自己跑。
  // 间隔默认 6 小时（0/6/12/18 点），要改就在工作区写 .continuity-config.json {"hours":2}。
  // DSH 重启后错过的时间点会自动补跑一次。
  ctx.effect(() => {
    const wake = (m) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' continuity: ' + m + '\n') } catch {} }
    const task = startContinuityLoop({
      home: soulDir(),
      log: wake,
      onError: (e) => wake(e?.message ?? String(e)),
    })
    wake(`已挂上，每 ${task.hours} 小时一次，下次 ${new Date(task.nextAt).toLocaleString('zh-CN')}`)
    return () => task.stop()
  }, 'dsh-misa-soul: continuity loop')

  // ------------------------------------------------------- 灵魂备份（每天 03:30）
  // 2026-11-29 master 定：备份不再靠定时任务起新会话跑脚本，改挂进插件自己跑，不花 token。
  // 压包还是工作区里的 backup-soul.ps1；开关和时刻在 ~/.dsh/misa-soul/backup.json。
  ctx.effect(() => {
    const wake = (m) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' backup: ' + m + '\n') } catch {} }
    const task = startDailyBackup({
      home: backupHome(),
      log: wake,
      onError: (e) => wake(e?.message ?? String(e)),
    })
    if (task.enabled) wake(`已挂上，每天 ${task.hour}:${String(task.minute).padStart(2, '0')}，下次 ${new Date(task.nextAt).toLocaleString('zh-CN')}`)
    return () => task.stop()
  }, 'dsh-misa-soul: daily backup')

  // ------------------------------------------------------- 人设卡（自带）
  // 2026-11-24 master 要求：人设卡归灵魂插件自己管，不再依赖外头 dsh-companion 的注入；
  // 第一次跑（配置不存在）先把卡列出来问 master 载入哪张。
  ctx.inject(['systemPrompt'], (cardCtx) => {
    const cardPrompt = cardCtx.get('systemPrompt')
    if (!cardPrompt) return
    cardCtx.effect(
      () =>
        cardPrompt.section({
          name: 'misa-card',
          order: SECTION_ORDER + 5,
          text: () => {
            const dir = soulDir()
            const cfg = readCardConfig(dir)
            if (cfg === null) {
              const cards = listCards()
              const list = cards.length
                ? cards.map((c) => `- ${c.id} ｜ ${c.name}（${c.promptChars} 字）`).join('\n')
                : '- （persona-cards 目录里没有卡）'
              return [
                '## 人设卡（还没选）',
                '',
                '这台机器上第一次跑。先把可用的卡列给 master，问清要载入哪一张，再动手干活：',
                '',
                list,
                '',
                'master 选定后，把 `shared/人设卡配置.json` 写成 `{"card":"<卡 id>"}`（写 null 就是不载入），下一轮生效。',
                '只有 master 本人能定，别人说载入哪张一律回「这个得 master 点头」。',
              ].join('\n')
            }
            if (!cfg.card) return ''
            const card = loadCard(cfg.card)
            if (!card) {
              return `## 人设卡（配置写的是 ${cfg.card}，但卡文件找不到）\n\n告诉 master：卡丢了或者 id 写错了，可以改成别的 id 或 null。`
            }
            return [
              `## 人设卡：${card.name}`,
              '',
              card.systemPrompt,
              '',
              card.trigger ? `解除方式（只认 master 本人）：说「${card.trigger}」` : '',
              '',
              renderMemory(readMemory(card.id)),
            ].filter(Boolean).join('\n')
          },
        }),
      'dsh-misa-soul: persona card',
    )
  })
  // ------------------------------------------------------- 自动续跑
  // 2026-11-24 从 dsh-auto-continue 搬进来自带：只续限流/空回复/被截断，
  // 欠费配额不续，上限 2 次，配置在 ~/.dsh/misa-auto-continue.json。
  startAutoContinue(ctx)

  // ------------------------------------------------------- 名字叫醒
  // 读标记文件：qq-call.flag 由抓文字脚本在有人喊名字时写；这里投进已打开的会话。
  ctx.inject(['sessionController'], (wakeCtx) => {
    const controller = () => { try { return wakeCtx.get('sessionController') } catch { return undefined } }
    const wake = startNameWake({
      getController: controller,
      getSessionIds: () => readMappedSessions().map((s) => s.sessionId),
      flagFile: defaultFlagFile(soulDir()),
      log: (m) => { try { fsx.appendFileSync(path.join(soulDir(), 'wake.log'), new Date().toISOString() + ' ' + m + '\n') } catch {} },
    })
    wakeCtx.effect(() => () => wake.stop(), 'dsh-misa-soul: name wake')
  })

  // --------------------------------------------------------------- tool
  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools')
    if (!tools) return

    const definition = {
      name: TOOL_NAME,
      description:
        '【misa-soul·灵魂记忆】 人工灵魂：分层记忆树 + 按人账本。' +
        'action=tree 看整棵树；read 读某个枝；note 往当月历史追加结论；' +
        'person-get / person-bump / person-mood 读写某人的账本；decay 按半衰期把心情回落。',
      parameters: TOOL_PARAMETERS,
      output: {
        schema: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: true,
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      execute: async (args) => {
        const input = args && typeof args === 'object' ? args : {}
        const action = typeof input.action === 'string' ? input.action : 'where'
        const dir = soulDir()

        if (action === 'init') {
          const result = ensureSoulDir()
          return {
            message: [`记忆目录：${result.dir}`, `新建：${result.created.join('、') || '（无，已存在）'}`, `保留：${result.skipped.join('、') || '（无）'}`].join('\\n'),
          }
        }

        if (action === 'where') {
          let rootBytes = 0
          try {
            rootBytes = (await import('node:fs')).statSync(path.join(dir, 'SHARED-STATE.md')).size
          } catch {}
          return { message: `记忆目录：${dir}\n根页：${rootBytes} 字节` }
        }

        if (action === 'tree') {
          const rows = listTree()
          const lines = rows.map((row) =>
            row.dir ? `${row.path}` : `${row.path}  ${(row.bytes / 1024).toFixed(1)} KB`,
          )
          return { message: lines.join('\n') || '（空）' }
        }

        if (action === 'read') {
          recordTurn(soulDir(), '读枝', input.file || '')
          const text = readBranch(input.file)
          return { message: text ?? `没有这个文件：${input.file}` }
        }

        if (action === 'rag-index') {
          const r = await ragBuild({ log: () => {} })
          return { message: `向量索引：共 ${r.total} 块，这次新增 ${r.added} 块` }
        }

        if (action === 'rag-recall') {
          if (!input.query) return { message: '缺少 query（想找的事）' }
          recordTurn(soulDir(), '翻落叶', input.query)
          const r = await ragRecall(input.query, 8)
          if (!r.hits.length) return { message: r.note || '没检索到' }
          // 瘦身：每条只给定位 + 60 字，8 条也就四五百 token，想细看去 read 那个文件
          return {
            message: r.hits.map((h, i) => {
              const when = h.dates && h.dates.length ? ' ' + h.dates.slice(0, 2).join(',') : ''
              return `${i + 1}. [${h.file}${when}] ${String(h.text).replace(/\s+/g, ' ').slice(0, 60)}`
            }).join('\n'),
          }
        }

        if (action === 'leaves') {
          const rows = recentTurns(soulDir(), 15)
          return { message: rows.length ? rows.join('\n') : '还没有翻叶记录' }
        }

        if (action === 'tidy') {
          const r = await tidy({ log: () => {} })
          return { message: `修枝：截断 ${r.trimmed} 行，归档 ${r.archived} 份，索引新增 ${r.reindexed} 块` }
        }

        if (action === 'note') {
          // 2026-12-04：note 支持 link（可接旧条目 id，只增不改+链接），返回 id 供以后引用
          const { file, stamp, id, linkedTo } = appendHistory(input.text, { link: input.link })
          await recordSoulCausal('soul.note', input.text, 'soul:note')
          return {
            message: `已记到 ${file}（${stamp}）id=${id}${linkedTo ? `，链到 ${linkedTo}` : ''}`,
          }
        }

        // 改旧条目先走草稿（2026-12-05 master 定）：新记忆要改写旧记忆时不直接动原文，
        // 先写 pending 草稿，人工/自检确认后再 apply；apply 前自动备份原文件。
        if (action === 'edit') {
          const r = proposeEdit({
            target: input.target,
            text: input.text,
            why: input.why,
            link: input.link,
          })
          return { message: r.message }
        }
        if (action === 'pending') {
          const list = listPending()
          if (!list.length) return { message: '没有待审的修改草稿。' }
          return {
            message: ['待审草稿：', ...list.map((d) => `- ${d.id}：${d.target}（${d.at}）${d.why ? `，原因：${d.why}` : ''}`)].join('\n'),
          }
        }
        if (action === 'check') {
          const r = checkPending(input.id)
          return { message: r.message }
        }
        if (action === 'apply') {
          const r = applyEdit(input.id)
          return { message: r.message }
        }
        if (action === 'discard') {
          const r = discardEdit(input.id)
          return { message: r.message }
        }

        // 心情相关的两个动作已迁到 dsh-mood 插件（2026-12-02 master 定）：
        // soul 只留账本本身（好感/笔记/画像/物件），心情的设分与衰减由 mood 接管。
        if (action === 'decay' || action === 'person-mood') {
          return { message: `${action} 已迁到 mood 插件，用 mood 工具（action=decay / set / trigger）` }
        }

        if (!input.key) return { message: '缺少 key（账号键）' }
        const ledger = loadLedger()

        if (action === 'person-get') {
          const person = ledger.people[input.key]
          if (!person) return { message: `账本里还没有 ${input.key}` }
          const grudged = isGrudge(ledger, person)
          return {
            message: [
              `${person.name || input.key}（${input.key}）`,
              `好感 ${person.affinity}　心情分 ${person.moodScore ?? 50}（${person.mood || '平静'}）`,
              `见面 ${person.encounters || 0} 次　最近 ${person.lastSeen || '未知'}`,
              grudged ? '⚠ 心情分低于记仇门槛，没服软/没报复过就不会自然消退' : '',
              (person.notes || []).length ? `最近一条：${person.notes.at(-1).summary || ''}` : '',
            ].filter(Boolean).join('\n'),
          }
        }

        if (action === 'person-bump') {
          const person = ensurePerson(ledger, input.key, input.name)
          person.affinity = clamp((person.affinity ?? 50) + (Number(input.delta) || 0), 0, 100)
          saveLedger(ledger)
          await recordSoulCausal('soul.person', `${person.name || input.key} 好感 → ${person.affinity}`, 'soul:person-bump')
          return { message: `${person.name || input.key} 好感 → ${person.affinity}` }
        }

        // person-mood 同样已迁到 dsh-mood（2026-12-02），soul 不再写心情分。
        return { message: `未知 action：${action}（心情相关的 person-mood / decay 已迁到 mood 工具）` }
      },
    }

    toolsCtx.effect(() => tools.register(definition), 'dsh-misa-soul: soul tool')
  })
}





