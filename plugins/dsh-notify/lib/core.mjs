// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-notify · 核心
 *
 * 收事件 → 决定投到哪 → 投递 → 落状态。
 *
 * 投递顺序（master 2026-11-27 定：在哪问的就在哪回）：
 *   1. 事件带发起会话（sessionId）→ 直接 followup 回那条会话
 *   2. 配置 preferSession + fallbackChannel=session → 投到 fallbackSession / 最近活跃会话
 *   3. 其余 → 兜底发微信私聊
 * 投不进就进 pending，下一轮重试；重试用完就丢并记日志，绝不崩。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { paths, loadConfig } from './config.mjs'
import { readJson, atomicWriteJson, appendLog, bjShort, bjDay, clip, clipLines, redact, ensureDir } from './util.mjs'
import { pollYuyu, drainInbox } from './sources.mjs'
import { sendWechatText } from './wechat.mjs'
import { buildDailyNews } from './news.mjs'
import { backlogSection } from './backlog.mjs'
import { healthLine } from './health.mjs'
import { collectStale, renderStale } from './stale.mjs'
import { gatePush, itemOf, isValidAt } from './attention-gate.mjs'

const STATE_VERSION = 1

/**
 * 鱼世界「过程类」事件：按回执时间自己推进，不值得逐条推给 master（2026-12-05 master 定）。
 * 保留作说明与备用；现在推不推由下面的白名单 YUYU_PUSH_ALLOW 决定。
 */
const YUYU_PROCESS_NOISE = /钓鱼：|浮漂|收竿时钩上空空的|发呆|状态：|班上来活|来活了|限时活|到点/

/**
 * 2026-12-05 master 定：鱼世界自动事件只推两样——①生病受伤；②报错（卡住/失败/异常/限速/掉线/扣钱）。
 * 拿钱（外卖、打工、卖货）一律不逐条推，每天 22:30 由鱼世界插件推一条总结；钓鱼 20 竿推一条总数。
 * 社交（有人找/私聊/留言/门铃/好友申请/约好）和过程（到达/到点）不推。
 */
const YUYU_PUSH_ALLOW = /卡住|失败|报错|异常|限速|掉线|扣了|扣钱|生病|伤口|受伤/

function emptyState() {
  return {
    version: STATE_VERSION,
    yuyuCursor: '',
    sentKeys: [],
    pending: [],
    sessions: {},
    lastNewsDay: '',
    lastNewsAt: 0,
    lastStaleDay: '',
    lastStaleAt: 0,
    stats: { pushed: 0, failed: 0, dropped: 0, lastPushAt: 0, lastError: '' },
  }
}

function normalizeState(raw) {
  const s = { ...emptyState(), ...(raw && typeof raw === 'object' ? raw : {}) }
  if (!Array.isArray(s.sentKeys)) s.sentKeys = []
  if (!Array.isArray(s.pending)) s.pending = []
  if (!s.sessions || typeof s.sessions !== 'object') s.sessions = {}
  if (!s.stats || typeof s.stats !== 'object') s.stats = emptyState().stats
  return s
}

function keyOf(source, text) {
  return `${source}|${text}`.slice(0, 400)
}

/** 会话注入用的消息（和 yuyu-world 唤醒同一种形状）。 */
function sessionMessage(text) {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'schedule' },
  }
}

export function createNotify({ workspace = '', agents = null, logger = null } = {}) {
  const ws = workspace || paths().workspace
  const P = paths(ws)
  let stopping = false
  let timer = null
  let ticking = false
  let agentsRef = agents

  function log(line) {
    appendLog(P.log, line)
    try {
      logger?.(redact(line))
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
  }

  function readState() {
    return normalizeState(readJson(P.state, {}))
  }

  function saveState(state) {
    // 2026-12-09 修（同一条总结每 10 分钟重推一次）：源步骤和重试步骤各自 read-modify-write 整份状态，
    // 谁后写谁赢——先读的旧快照会把刚成功的 key 从 sentKeys 里抹掉，又把已经清空的 pending 塞回来。
    // 所以在写之前跟磁盘合并：sentKeys 取并集，pending 里 key 已在 sentKeys 的一律丢掉（不许复活）。
    try {
      const disk = normalizeState(readJson(P.state, {}))
      const mergedSet = new Set([
        ...(Array.isArray(disk.sentKeys) ? disk.sentKeys : []),
        ...(Array.isArray(state.sentKeys) ? state.sentKeys : []),
      ])
      state = {
        ...state,
        sentKeys: [...mergedSet].slice(-500),
        pending: (Array.isArray(state.pending) ? state.pending : []).filter(
          (p) => p && p.key && !mergedSet.has(p.key),
        ),
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
    // 原子写失败（Windows 上 rename 偶尔被占用）就直接覆盖写兜底，别让状态丢、别让同一条重复推
    for (let i = 0; i < 3; i++) {
      try {
        atomicWriteJson(P.state, state)
        return
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
    }
    try {
      fs.writeFileSync(P.state, JSON.stringify(state, null, 2), 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
  }

  function setAgents(service) {
    agentsRef = service || null
  }

  function resolveAgent(id) {
    if (!agentsRef || !id) return null
    try {
      const a = typeof agentsRef.get === 'function' ? agentsRef.get(id) : null
      if (a) return a
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
    try {
      const list = typeof agentsRef.list === 'function' ? agentsRef.list() : []
      const hit = (Array.isArray(list) ? list : []).find((a) => a && a.id === id)
      if (hit) return hit
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
    return null
  }

  /** 记一下哪个会话最近有动静，fallbackChannel=session 时用它。 */
  // —— 注意力池（2026-12-17 第 5 条）：非急件推送进池，tick 里再排出去；过期项不推 ——
  function attentionFile() {
    return path.join(path.dirname(P.state), 'notify-attention.json')
  }
  function readAttentionState() {
    const s = readJson(attentionFile(), {})
    return { pool: Array.isArray(s && s.pool) ? s.pool : [] }
  }
  function saveAttentionState(s) {
    try {
      atomicWriteJson(attentionFile(), { pool: Array.isArray(s && s.pool) ? s.pool : [] })
    } catch { /* 池子写不进去不影响推送 */ }
  }
  async function drainAttention(now = Date.now()) {
    const att = readAttentionState()
    if (!att.pool.length) return 0
    let pushed = 0
    const keep = []
    for (const it of att.pool) {
      if (!it || !it.payload) continue
      if (!isValidAt(it, { now })) {
        log(`注意力池丢掉过期项：${clip(String(it.payload.text || ''), 40)}`)
        continue
      }
      // 当前没有进行中的小步：池里排队的非急件也可以排了
      const g = gatePush(it.payload, { state: { pool: [] }, now })
      if (!g.allow) { keep.push(it); continue }
      const r = await push({ ...it.payload, _skipAttention: true })
      if (r.ok) pushed += 1
      // 推送失败会进 pending 重试，不再留在注意力池（否则会和 pending 重复）
    }
    saveAttentionState({ pool: keep })
    return pushed
  }

  function noteSession(agentId, label = '') {
    const id = String(agentId || '').trim()
    if (!id) return
    try {
      const state = readState()
      state.sessions[id] = { at: Date.now(), label: clip(label, 60) }
      const ids = Object.keys(state.sessions).sort((a, b) => (state.sessions[b]?.at || 0) - (state.sessions[a]?.at || 0))
      for (const dead of ids.slice(12)) delete state.sessions[dead]
      saveState(state)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
  }

  function latestSession(state, withinMs = 6 * 3600_000) {
    const now = Date.now()
    const rows = Object.entries(state.sessions || {})
      .map(([id, v]) => ({ id, at: Number(v?.at) || 0 }))
      .filter((x) => x.at && now - x.at < withinMs)
      .sort((a, b) => b.at - a.at)
    return rows[0]?.id || ''
  }

  function pickChannel(event, cfg, state) {
    if (cfg.preferSession !== false) {
      const origin = String(event.sessionId || '').trim()
      if (origin) return { kind: 'session', sessionId: origin }
      if (cfg.fallbackChannel === 'session') {
        const id = String(cfg.fallbackSession || '').trim() || latestSession(state)
        if (id) return { kind: 'session', sessionId: id }
      }
    }
    return { kind: 'wechat' }
  }

  async function deliver(channel, text) {
    const body = clipLines(text, cfg_maxChars())
    if (channel.kind === 'session') {
      const agent = resolveAgent(channel.sessionId)
      if (!agent || typeof agent.followup !== 'function') {
        throw new Error(`会话 ${channel.sessionId} 不在（或不能投）`)
      }
      agent.followup(sessionMessage(body))
      return { channel: `会话 ${channel.sessionId}` }
    }
    const r = await sendWechatText({ workspace: ws, text: body })
    return { channel: '微信私聊', id: r.id }
  }

  function cfg_maxChars() {
    try {
      return loadConfig(ws).maxChars || 1200
    } catch {
      return 1200
    }
  }

  /**
   * 推送成功回流一条因果边（2026-12-06 master 定：推送不只写日志，也要能被联想翻到）。
   * 写失败就算了，绝不因为记联想把推送搞挂。
   */
  function recordCausal(text, channel) {
    try {
      const dir = path.join(os.homedir(), '.dsh', 'memory-index')
      fs.mkdirSync(dir, { recursive: true })
      const row = {
        id: 'e-push-' + crypto.randomBytes(4).toString('hex'),
        ts: new Date().toISOString(),
        cause: `推送成功（${channel}）`,
        effect: String(text).slice(0, 200),
        tags: ['推送', 'notify', String(channel || '')],
        source: 'dsh-notify:push',
      }
      fs.appendFileSync(path.join(dir, 'causal.jsonl'), JSON.stringify(row) + '\n', 'utf8')
    } catch { /* 记联想失败不影响推送 */ }
  }

  /**
   * 推一条。成功返回 {ok:true}；失败进 pending（不抛）。
   */
  async function push(event) {
    const cfg = loadConfig(ws)
    const state = readState()
    const limit = Number(event.maxChars) > 0 ? Number(event.maxChars) : cfg.maxChars
    const text = clipLines(String(event.text || ''), limit)
    if (!text) return { ok: false, reason: '空内容' }
    if (!cfg.enabled) return { ok: false, reason: '推送已关' }

    // 2026-12-17 第 5 条：推送前过有效期闸 + 注意力闸（调用方给了 current 才进池；普通 push 无 current 照旧直接排）
    if (!event._skipAttention) {
      const nowA = Date.now()
      if (!isValidAt(event, { now: nowA })) {
        log(`推送被有效期闸拦下：${clip(text, 60)}`)
        return { ok: false, reason: '不在有效期内（已过期或还没生效）' }
      }
      if (event.current) {
        const clean = { ...event }
        delete clean.current
        const g = gatePush({ ...clean, payload: clean }, { state: readAttentionState(), current: event.current, now: nowA })
        if (!g.allow) {
          if (g.action === 'expired') {
            log(`推送被有效期闸拦下：${clip(text, 60)}`)
            return { ok: false, reason: '不在有效期内（已过期或还没生效）' }
          }
          saveAttentionState({ pool: g.pool })
          log(`推送进池（${g.why}）：${clip(text, 60)}`)
          return { ok: false, queued: true, reason: `非急件，先进注意力池（${g.why}）` }
        }
      }
    }

    const key = keyOf(event.source || 'notify', text)
    if (state.sentKeys.includes(key)) return { ok: false, reason: '重复' }

    const channel = pickChannel(event, cfg, state)
    try {
      const sent = await deliver(channel, text)
      state.sentKeys = [...state.sentKeys, key].slice(-500)
      // 同一内容之前失败进了 pending（比如会话投不进退回微信），这次成了就别再重试一遍
      state.pending = state.pending.filter((p) => p.key !== key)
      state.stats.pushed += 1
      state.stats.lastPushAt = Date.now()
      saveState(state)
      log(`已推送到${sent.channel}：${clip(text, 80)}`)
      // 2026-12-06 master 定：推送成功也回流一条联想，别只留日志
      recordCausal(text, sent.channel)
      return { ok: true, channel: sent.channel }
    } catch (e) {
      const reason = redact(e?.message || e)
      state.pending = [
        ...state.pending,
        { key, text, channel, tries: 1, at: Date.now(), error: reason },
      ].slice(-50)
      state.stats.failed += 1
      state.stats.lastError = reason
      saveState(state)
      log(`推送失败（下次重试）：${reason}｜${clip(text, 60)}`)
      return { ok: false, reason }
    }
  }

  /** 重试 pending；重试用完就丢。 */
  async function retryPending(cfg) {
    const state = readState()
    if (!state.pending.length) return 0
    const keep = []
    let okCount = 0
    for (const item of state.pending) {
      try {
        const sent = await deliver(item.channel, item.text)
        state.sentKeys = [...state.sentKeys, item.key].slice(-500)
        state.stats.pushed += 1
        state.stats.lastPushAt = Date.now()
        okCount += 1
        log(`重试成功（${sent.channel}）：${clip(item.text, 60)}`)
      } catch (e) {
        const tries = (Number(item.tries) || 0) + 1
        if (tries > cfg.maxRetry) {
          state.stats.dropped += 1
          log(`重试 ${cfg.maxRetry} 次仍失败，丢掉：${clip(item.text, 60)}`)
        } else {
          keep.push({ ...item, tries, at: Date.now(), error: redact(e?.message || e) })
        }
      }
    }
    state.pending = keep
    saveState(state)
    return okCount
  }

  /** 某个 "HH:mm" 今天的时刻（毫秒）；配置坏了按 08:30。 */
  function slotMs(at, now = Date.now()) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(at || '08:30').trim())
    const h = m ? Number(m[1]) : 8
    const mi = m ? Number(m[2]) : 30
    return Date.parse(`${bjDay(now)}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00+08:00`)
  }

  /** 今天的 newsAt 时刻（毫秒）。 */
  function newsSlot(cfg, now = Date.now()) {
    return slotMs(cfg.newsAt, now)
  }

  /** 早报附录③：昨日花销一行（读 ~/.dsh/memory-index/costs.jsonl，2026-12-03 加） */
  function costLine() {
    try {
      const home = process.env.USERPROFILE || process.env.HOME || ''
      const file = path.join(home, '.dsh', 'memory-index', 'costs.jsonl')
      const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      if (!rows.length) return ''
      const y = new Date(Date.now() - 86_400_000)
      const day = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
      const sel = rows.filter((r) => String(r.at || '').slice(0, 10) === day)
      if (!sel.length) return '• 昨日花销：没有记录'
      const cny = sel.reduce((s, r) => s + (Number(r.cny) || 0), 0)
      return `• 昨日花销：¥${cny.toFixed(2)}（${sel.length} 轮）`
    } catch {
      return ''
    }
  }

  /**
   * 早报末尾加三节：① 今天接着干的（任务/接续里没完的，最多占原文 1/3）
   * ② 插件体检一行 ③ 昨日花销一行（2026-12-03 加）。哪块失败都只记日志，正文照推。
   */
  async function appendDigest(text, cfg, log_) {
    const say = log_ || (() => {})
    let out = String(text || '')
    if (!out) return out
    // 附录整段不超过原新闻的 1/3；体检那行也要占地方，先给它留出来
    const reserve = cfg.digestHealth ? 70 : 10
    const budget = Math.max(100, Math.floor(out.length / 3) - reserve)
    if (cfg.digestBacklog) {
      try {
        const sec = backlogSection({ workspace: ws, max: cfg.digestBacklogMax, budget })
        if (sec) out += sec
      } catch (e) {
        say(`早报附录（今天接着干的）失败：${redact(e?.message || e)}`)
      }
    }
    if (cfg.digestHealth) {
      try {
        const line = await healthLine()
        if (line) out += `\n\n${line}`
      } catch (e) {
        say(`早报附录（插件体检）失败：${redact(e?.message || e)}`)
      }
    }
    if (cfg.digestCost) {
      try {
        const line = costLine()
        if (line) out += `\n\n${line}`
      } catch (e) {
        say(`早报附录（昨日花销）失败：${redact(e?.message || e)}`)
      }
    }
    return out
  }

  /** 读今天还没精简的新闻草稿（没有就 null）。 */
  function readNewsDraft() {
    try {
      const f = path.join(ws, 'state', 'news-draft.json')
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (!raw || !raw.text) return null
      return raw
    } catch {
      return null
    }
  }

  /** 喂给会话的草稿提示：只给素材，让模型挑人话。 */
  function renderDraftPrompt(day, news) {
    const list = Array.isArray(news.items) && news.items.length
      ? news.items.map((it, i) => `${i + 1}. [${it.site}] ${it.title}
   摘要：${it.summary || '（无）'}
   链接：${it.link}`).join('\n')
      : news.text
    return [
      `【今日新闻 · ${day}】素材到了，等你精简。`,
      '',
      '下面是脚本抓到的原始条目（标题/完整摘要/站点/链接；摘要多半是 RSS 模板话或导语，别照抄）：',
      '',
      list,
      '',
      '要求（2026-12-08 master 定）：',
      '1. 从里面挑 3–5 条要闻 + 3 条 AI/科技，去掉广告、导语套话、半句话。',
      '2. 每条一行：`• 标题｜一句人话说清发生了什么（15–30 字，你得自己看懂再写，不许复述导语）｜站名`。',
      '3. 正文不放链接（链接在 state/last-news.json）。',
      '4. 写好后调 `notify action=news_final`，把整段正文放进 text 传进来；咱会自动补「今天接着干的」和「插件体检」两节再推给 master。',
      '5. 素材实在没料就调 `notify action=news_final` 传一句「今天没看到值得说的」，别硬凑。',
    ].join('\n')
  }

  /** 把精简好的正文推出去（补附录、去重、记状态）。 */
  async function pushNewsFinal(text, sessionIdHint) {
    const cfg = loadConfig(ws)
    const body = await appendDigest(String(text || '').trim(), cfg, log)
    if (!body) return { ok: false, reason: '正文是空的' }
    const state = readState()
    let sessionId = String(sessionIdHint || '').trim()
    if (!sessionId && cfg.newsChannel !== 'wechat') {
      sessionId = String(cfg.fallbackSession || '').trim() || latestSession(state)
    }
    let r = await push({ source: 'news', text: body, sessionId, maxChars: cfg.newsMaxChars })
    if (!r.ok && sessionId && r.reason && r.reason.includes('不在')) {
      r = await push({ source: 'news', text: body, sessionId: '', maxChars: cfg.newsMaxChars })
    }
    if (r.ok) {
      const fresh = readState()
      fresh.lastNewsDay = bjDay(Date.now())
      fresh.lastNewsAt = Date.now()
      fresh.newsFinalAt = Date.now()
      saveState(fresh)
      // 推完就把草稿清掉，免得第二天又被人当成新素材
      try { fs.unlinkSync(path.join(ws, 'state', 'news-draft.json')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
      log(`今日新闻已推（模型精简版）：${r.channel}`)
    } else {
      log(`今日新闻（精简版）没推出去：${r.reason}`)
    }
    return r
  }

  /** 该推新闻就推，返回一句状态；不推返回 ''。 */
  async function maybePushNews(cfg, state) {
    const now = Date.now()
    const day = bjDay(now)
    if (state.lastNewsDay === day) return ''
    if (now < newsSlot(cfg, now)) return ''
    const news = await buildDailyNews({
      day: day.slice(5),
      maxGeneral: cfg.newsMaxGeneral,
      maxAi: cfg.newsMaxAi,
    })
    if (!news.ok) {
      log(`今日新闻没拉到内容：${news.errors.join('；') || '源全挂'}`)
      return ''
    }
    // 2026-12-08 master 定：原文先送进会话给咱看，咱精简成「每行一句人话」再推；
    // 脚本只当抓取器，不再直接把人话推出去（推出来就是 RSS 导语切片）。
    if (cfg.newsDraft) {
      const draftFile = path.join(ws, 'state', 'news-draft.json')
      try {
        fs.mkdirSync(path.dirname(draftFile), { recursive: true })
        fs.writeFileSync(
          draftFile,
          JSON.stringify({ day, at: Date.now(), text: news.text, links: news.links || [] }, null, 2),
          'utf8',
        )
      } catch (e) {
        log(`新闻草稿落盘失败：${redact(e?.message || e)}`)
      }
      const sid = String(cfg.fallbackSession || '').trim() || latestSession(state)
      const agent = sid ? resolveAgent(sid) : null
      if (!agent || typeof agent.followup !== 'function') {
        log('今日新闻：没有可投的会话，这次不生成草稿（下次 tick 再试）')
        return ''
      }
      agent.followup(sessionMessage(renderDraftPrompt(day, news)))
      const fresh = readState()
      fresh.lastNewsDay = day
      fresh.lastNewsAt = now
      fresh.newsDraftDay = day
      fresh.newsDraftAt = now
      saveState(fresh)
      log(`今日新闻：草稿已送进会话（要闻 ${news.general} 条、AI ${news.ai} 条），等精简后推送`)
      return 'news:draft'
    }

    // 推回原会话：newsChannel=session 就投最近活跃会话，投不进再兜底微信
    let sessionId = ''
    if (cfg.newsChannel !== 'wechat') {
      sessionId = String(cfg.fallbackSession || '').trim() || latestSession(state)
    }
    const body = await appendDigest(news.text, cfg, log)
    let r = await push({
      source: 'news',
      text: body,
      sessionId,
      maxChars: cfg.newsMaxChars,
    })
    if (!r.ok && sessionId && r.reason && r.reason.includes('不在')) {
      r = await push({ source: 'news', text: body, sessionId: '', maxChars: cfg.newsMaxChars })
    }
    if (r.ok) {
      const fresh = readState()
      fresh.lastNewsDay = day
      fresh.lastNewsAt = now
      saveState(fresh)
      log(`今日新闻已推（要闻 ${news.general} 条、AI ${news.ai} 条）：${r.channel}`)
      return `news:${r.channel}`
    }
    log(`今日新闻没推出去：${r.reason}`)
    return ''
  }

  /**
   * 挂账检查：每天 staleAt（默认 09:00）之后跑一次，
   * 工单「待处理」/任务「进行中·待办」挂超过 staleHours（默认 24 小时）没动就推一条。
   * 同一天只推一次；没有挂着的活就不推（也不占当天的名额）。
   */
  async function maybePushStale(cfg, state, { force = false } = {}) {
    if (!cfg.staleCheck) return ''
    const now = Date.now()
    const day = bjDay(now)
    if (!force) {
      if (state.lastStaleDay === day) return ''
      if (now < slotMs(cfg.staleAt, now)) return ''
    }
    const found = collectStale({ workspace: ws, hours: cfg.staleHours, max: cfg.staleMaxTasks, now })
    if (!found.total) {
      log('挂账检查：没有挂着的活')
      return ''
    }
    const text = renderStale(found, day)
    if (!text) return ''
    let sessionId = ''
    if (cfg.newsChannel !== 'wechat') {
      sessionId = String(cfg.fallbackSession || '').trim() || latestSession(state)
    }
    let r = await push({ source: 'stale', text, sessionId })
    if (!r.ok && sessionId && r.reason && r.reason.includes('不在')) {
      r = await push({ source: 'stale', text, sessionId: '' })
    }
    if (!r.ok) {
      log(`挂账提醒没推出去：${r.reason}`)
      return ''
    }
    const fresh = readState()
    fresh.lastStaleDay = day
    fresh.lastStaleAt = now
    saveState(fresh)
    log(
      `挂账提醒已推（工单 ${found.orders.length} 单、任务 ${found.tasks.length} 条，>${found.hours} 小时没动）：${r.channel}`,
    )
    return `stale:${r.channel}`
  }

  /** 一轮：补救旧的 → 拉新的 → 推。 */
  async function tick() {
    if (ticking) return { ok: true, action: 'busy' }
    ticking = true
    const cfg = loadConfig(ws)
    try {
      if (!cfg.enabled) return { ok: true, action: 'disabled' }
      ensureDir(P.outbox)
      const state = readState()
      await retryPending(cfg)

      const events = []

      const syncLines = []
      if (cfg.sources.yuyu && !state.yuyuDownAt) {
        try {
          const res = await pollYuyu({ cursor: state.yuyuCursor, envFiles: P.yuyuEnvFiles })
          const nowMs = Date.now()
          const seen = Array.isArray(state.recentSync)
            ? state.recentSync.filter((x) => x && nowMs - (x.at || 0) < 30 * 60_000)
            : []
          const seenSet = new Set(seen.map((x) => x.t))
          for (const it of res.items) {
            // 2026-12-05 master 定：能不给他的都不给——鱼世界的自动事件只推突发/报错，
            // 过程（钓鱼逐竿、到达、到点、完成单条）一律不推；结果在每日新闻/复盘里给他。
            if (!YUYU_PUSH_ALLOW.test(it.text)) continue
            const body = `【鱼的世界】${it.time} ${it.text}`
            events.push({
              source: `yuyu:${it.kind}`,
              text: body,
              sessionId: '',
            })
            const line = `${it.time} ${it.text}`
            // 同一条事件 30 分钟内只进会话一次（2026-12-02 master 定）
            if (seenSet.has(line)) continue
            seenSet.add(line)
            seen.push({ t: line, at: nowMs })
            syncLines.push(line)
          }
          state.recentSync = seen.slice(-80)
          if (res.cursor) state.yuyuCursor = res.cursor
          saveState(state)
          // 一次 tick 里的多条合成一条摘要再喂进会话，别一条一条补（2026-12-02 master 定）
          if (syncLines.length) {
            try {
              const sid = String(cfg.fallbackSession || '').trim() || latestSession(state)
              const agent = sid ? resolveAgent(sid) : null
              if (agent && typeof agent.followup === 'function') {
                const head = syncLines.slice(0, 6).map((l) => `· ${l}`).join('\n')
                const more = syncLines.length > 6 ? `\n（另有 ${syncLines.length - 6} 条没列）` : ''
                const title = syncLines.length > 1 ? `【鱼的世界·同步】${syncLines.length} 条` : '【鱼的世界·同步】'
                agent.followup(sessionMessage(`${title}\n${head}${more}`))
              }
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-notify/lib/core.mjs", e) }
          }
        } catch (e) {
          // 2026-12-18：按状态分流——410 通道下线只告一次并停用（别每 10 分钟刷），401/403 说 key 失效，其余照旧
          if (e?.status === 410) {
            state.yuyuDownAt = Date.now()
            try { saveState(state) } catch { /* ignore */ }
            log('鱼世界通知通道已下线（HTTP 410）——已停用此来源，请换端点或走收件箱')
          } else if (e?.status === 401 || e?.status === 403) {
            log(`拉鱼世界通知失败：${redact(e?.message || e)}（检查 FW_KEY）`)
          } else {
            log(`拉鱼世界通知失败：${redact(e?.message || e)}`)
          }
        }
      }

      if (cfg.sources.inbox) {
        for (const item of drainInbox(P.outbox)) {
          events.push({ source: item.source, text: item.text, sessionId: item.session })
        }
      }

      // 每日新闻：到点且今天还没推过
      let newsState = ''
      if (cfg.sources.news) {
        try {
          const r = await maybePushNews(cfg, state)
          if (r) newsState = r
        } catch (e) {
          log(`推今日新闻失败：${redact(e?.message || e)}`)
        }
      }

      // 挂账检查：每天一次，工单/任务挂 24 小时没动
      let staleState = ''
      if (cfg.staleCheck) {
        try {
          const r = await maybePushStale(cfg, readState())
          if (r) staleState = r
        } catch (e) {
          log(`挂账检查失败：${redact(e?.message || e)}`)
        }
      }

      // 2026-12-17：先把注意力池里排到期的非急件排出去
      try {
        const drained = await drainAttention(Date.now())
        if (drained) log(`注意力池排出去 ${drained} 条`)
      } catch (e) { log(`注意力池排空失败：${redact(e?.message || e)}`) }

      let pushed = 0
      for (const ev of events.slice(0, cfg.maxPerTick)) {
        const r = await push(ev)
        if (r.ok) pushed += 1
      }
      if (events.length) log(`本轮新事件 ${events.length} 条，推出 ${pushed} 条`)
      return {
        ok: true,
        action: 'tick',
        events: events.length,
        pushed,
        news: newsState || undefined,
        stale: staleState || undefined,
      }
    } catch (e) {
      log(`轮询出错：${redact(e?.message || e)}`)
      return { ok: false, action: 'error', error: redact(e?.message || e) }
    } finally {
      ticking = false
    }
  }

  function start() {
    stopping = false
    const cfg = loadConfig(ws)
    const ms = Math.max(60_000, Math.round(cfg.intervalMin * 60_000))
    const boot = setTimeout(() => {
      tick().catch(() => {})
    }, 15_000)
    if (boot && typeof boot.unref === 'function') boot.unref()
    timer = setInterval(() => {
      if (stopping) return
      tick().catch(() => {})
    }, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
    log(`推送已启动：每 ${cfg.intervalMin} 分钟一轮，来源 ${JSON.stringify(cfg.sources)}，兜底 ${cfg.fallbackChannel}`)
    return stop
  }

  function stop() {
    stopping = true
    if (timer) clearInterval(timer)
    timer = null
  }

  function status() {
    const cfg = loadConfig(ws)
    const state = readState()
    const lines = [
      `主动推送：${cfg.enabled ? '开着' : '关了'}`,
      `- 每 ${cfg.intervalMin} 分钟一轮｜每轮最多 ${cfg.maxPerTick} 条`,
      `- 来源：鱼世界 ${cfg.sources.yuyu ? '开' : '关'}／收件箱 ${cfg.sources.inbox ? '开' : '关'}／今日新闻 ${cfg.sources.news ? `开（每天 ${cfg.newsAt}）` : '关'}`,
      `- 今日新闻：${state.lastNewsDay ? `上次 ${state.lastNewsDay}${state.lastNewsAt ? ' ' + bjShort(state.lastNewsAt) : ''}` : '还没推过'}`,
      `- 早报附录：今天接着干的 ${cfg.digestBacklog ? `开（最多 ${cfg.digestBacklogMax} 条）` : '关'}｜插件体检 ${cfg.digestHealth ? '开' : '关'}`,
      `- 挂账检查：${cfg.staleCheck ? `开（每天 ${cfg.staleAt}，>${cfg.staleHours} 小时没动，任务最多 ${cfg.staleMaxTasks} 条）` : '关'}${state.lastStaleDay ? `｜上次 ${state.lastStaleDay}${state.lastStaleAt ? ' ' + bjShort(state.lastStaleAt) : ''}` : ''}`,
      `- 有发起会话就回那条；没有则 ${cfg.fallbackChannel === 'session' ? `投会话 ${cfg.fallbackSession || '(最近活跃)'}` : '发微信私聊'}`,
      `- 鱼世界游标：${state.yuyuCursor || '（还没拉过）'}`,
      `- 累计：推成功 ${state.stats.pushed}｜失败 ${state.stats.failed}｜丢弃 ${state.stats.dropped}`,
      `- 上次推送：${state.stats.lastPushAt ? bjShort(state.stats.lastPushAt) : '还没推过'}`,
      `- 待重试：${state.pending.length} 条${state.stats.lastError ? `｜上次错误：${state.stats.lastError}` : ''}`,
      `- 配置：${P.config}`,
      `- 状态：${P.state}`,
    ]
    return lines.join('\n')
  }

  return {
    workspace: ws,
    paths: P,
    tick,
    push,
    start,
    stop: () => stop(),
    status,
    setAgents,
    pushNewsFinal,
    readNewsDraft,
    noteSession,
    readState,
    maybePushNews,
    maybePushStale,
    newsSlot,
    slotMs,
    appendDigest,
  }
}

/** 给别处写收件箱用的：丢一条 JSON 进去就会被推走。 */
export function writeInbox(workspace, { text, source = 'inbox', session = '' }) {
  const dir = paths(workspace).outbox
  ensureDir(dir)
  const name = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.json`
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ text, source, session }, null, 2), 'utf8')
  return path.join(dir, name)
}
