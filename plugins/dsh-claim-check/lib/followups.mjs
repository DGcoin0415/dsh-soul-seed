/**
 * 后续承诺入账（followups）— 2026-12-16 master 定
 *
 * 「说完了（承诺了后续动作）能设一个自动化任务/能到点提醒」，通用（所有会话、所有渠道）。
 *   - extractFollowups(answer, now)：从回答里抽「什么时候做什么」（绝对时间 HH:MM / 相对说法），
 *     算不出时间的相对说法按 15 分钟后兜底并标 fuzzy；
 *   - addFollowups / dueFollowups / markDone / expire：持久化到 ~/.dsh/claim-check/followups.json；
 *   - renderDueLines(now)：每轮注进事实表，到点没做的提醒一句「做完调 followup_done 标掉」。
 *
 * 纯本机、零依赖、不调模型；文件读写出错都吞掉，不影响主流程。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { isValidAt } from './attention.mjs'

export const FOLLOWUPS_FILE = 'C:/Users/Administrator/.dsh/claim-check/followups.json'
export const FUZZY_FALLBACK_MIN = 15
export const EXPIRE_AFTER_MS = 2 * 60 * 60 * 1000

const HOUR_MS = 60 * 60 * 1000
const MIN_MS = 60 * 1000

// 绝对时间：HH:MM / H：MM（中文冒号也认）
const ABS_COLON_RE = /(?<!\d)(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)/
// 中文「N 点 / N 点半 / N 点 M 分」——必须带数字，避免把「到点」「一点」当时间
const ABS_DIAN_RE = /(?<!\d)(\d{1,2})\s*点\s*(半|\d{1,2}\s*分?)?/
// 相对时长：N 小时后 / N 分钟后 / 半小时后
const REL_UNIT_RE = /(\d+|半|[一两二三四五六七八九十])\s*(个)?\s*(小时|钟头|分钟|分)(钟)?\s*(后|以后|之后|过后)?/
// 模糊相对说法（没有可算的数）
const REL_VAGUE_RE = /(过会儿|过一会|过一会儿|等会儿|等会|待会儿|待会|一会儿|稍后|过阵子|晚点|晚些|等一阵)/
// 承诺语气词
const CUE_RE = /(到点|到时候|届时|回头|待会|待会儿|等会儿|等会|一会儿|过会儿|过一会|稍后|之后|明早|明天|明晚|晚点|晚些|过阵子|接下去|下回)/
// 常见动作词（判断这一句是不是在说「做什么」）
const ACTION_RE = /(去|把|接着|弄|办|发|问|买|钓|收|回|看|查|改|做|写|洗|吃|睡|起|接|送|拿|打|开|关|跑|找|等|叫|帮|练|学|撒|甩|喂|给|带|取|交|还|记|约|订|退|修|换|搬|剪|晒|拖|扫|煮|烧|泡|喝|聊|起|干|上班|下工|出门|回家|睡觉|起床)/
// 只是时间锚点（「10:15 结束」），本身不算要做的事
const ANCHOR_ONLY_RE = /^(结束|完|到|收工|下班|开始|整|左右|前后|准时|整点|了|就|咱们|咱|我)*$/
// 过去时标记，跳过
const PAST_RE = /(已经|刚才|昨天|前天|上次|之前|那时|当时|刚刚|早先)/

const CN_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 }

function numOf(s) {
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '半') return 0.5
  if (CN_NUM[s] != null) return CN_NUM[s]
  return NaN
}

/** 把 HH:MM 落到 now 当天；已经过去超过 1 分钟就顺延到明天。 */
export function clockToEpoch(h, m, now) {
  if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) return NaN
  const d = new Date(now)
  d.setHours(h, m, 0, 0)
  let t = d.getTime()
  if (t < now - 60_000) t += 24 * HOUR_MS
  return t
}

export function fmtClock(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 从一段话里认时间：返回 {at, fuzzy, used} 或 null。used 是命中的原文。 */
export function parseWhen(text, now) {
  const s = String(text || '')
  const mc = s.match(ABS_COLON_RE)
  if (mc) {
    const at = clockToEpoch(Number(mc[1]), Number(mc[2]), now)
    if (Number.isFinite(at)) return { at, fuzzy: false, used: mc[0] }
  }
  const md = s.match(ABS_DIAN_RE)
  if (md) {
    const h = Number(md[1])
    let m = 0
    if (md[2] === '半') m = 30
    else if (md[2]) m = Number(String(md[2]).replace(/\D/g, '')) || 0
    const at = clockToEpoch(h, m, now)
    if (Number.isFinite(at)) return { at, fuzzy: false, used: md[0] }
  }
  const mr = s.match(REL_UNIT_RE)
  if (mr) {
    const n = numOf(mr[1])
    if (Number.isFinite(n) && n > 0) {
      const unit = mr[3] === '小时' || mr[3] === '钟头' ? HOUR_MS : MIN_MS
      return { at: now + Math.round(n * unit), fuzzy: false, used: mr[0] }
    }
  }
  if (REL_VAGUE_RE.test(s)) {
    return { at: now + FUZZY_FALLBACK_MIN * MIN_MS, fuzzy: true, used: (s.match(REL_VAGUE_RE) || [''])[0] }
  }
  return null
}

/** 把一句里的时间词、语气词、主语去掉，留下「做什么」。 */
export function cleanAction(clause, used) {
  let s = String(clause || '')
  if (used) s = s.replace(used, '')
  s = s.replace(/[（(][^）)]*[）)]/g, '')
  // 去掉时间前的连接词（「大概」「就」「那」）
  s = s.replace(/^[\s，,、：:。!！?？]*(大概|大约|差不多|预计|应该|可能|就|那|然后|所以|另外|再)?[\s，,、：:]*/, '')
  // 去掉承诺语气词
  let prev
  do {
    prev = s
    s = s.replace(/^(到点|到时候|届时|回头|待会|待会儿|等会儿|等会|一会儿|过会儿|过一会|稍后|之后|明早|明天|明晚|晚点|晚些|过阵子|接下去|下回)[\s，,、：:]*/, '')
  } while (s !== prev)
  // 去掉主语 + 助动词
  s = s.replace(/^(咱们|咱|我们|我)(就|会|再|要|得)?[\s，,、：:]*/, '')
  s = s.replace(/^(就|再|会|要)(?=[\u4e00-\u9fff])/, '')
  // 去掉时间锚点残留（「结束」「开始」「左右」）
  s = s.replace(/^[\s，,、：:]*(结束|完事|完|左右|前后|整|准时)[\s，,、：:]*/, '')
  s = s.replace(/^[\s，,、：:。!！?？]+|[\s，,、：:。!！?？]+$/g, '')
  return s
}

function splitClauses(text) {
  return String(text || '')
    .split(/[。！？!?\n；;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 从一条回答里抽后续承诺。
 * 返回 [{at: 毫秒, text: 动作, quote: 原话, fuzzy: boolean}]（已去重）。
 */
export function extractFollowups(answer, now = Date.now()) {
  const clauses = splitClauses(answer)
  const out = []
  const seen = new Set()
  let pending = null // 上一句只给了时间、没给动作，如「10:15 结束」

  const push = (when, action, clause, quote) => {
    const text = cleanAction(action, when.used)
    if (!text || text.length < 2) return
    // 纯时间锚点（结束/开始）不算动作
    if (ANCHOR_ONLY_RE.test(text)) return
    const key = `${when.at}|${text}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ at: when.at, text, quote: String(quote || clause).trim(), fuzzy: Boolean(when.fuzzy) })
  }

  for (const clause of clauses) {
    if (PAST_RE.test(clause)) {
      pending = null
      continue
    }
    const when = parseWhen(clause, now)
    const hasAction = ACTION_RE.test(clause)
    const hasCue = CUE_RE.test(clause)

    if (when) {
      // 去掉时间词后看还剩什么
      const rest = clause.replace(when.used, '').replace(/[\s，,、：:。!！?？]/g, '')
      const anchorOnly = ANCHOR_ONLY_RE.test(rest) || rest.length <= 2 && !hasAction
      if (anchorOnly) {
        pending = { when, clause }
        continue
      }
      if (hasAction || hasCue) {
        push(when, clause, clause, clause)
        pending = null
        continue
      }
      // 有时间但看不出动作：留作后面「到点咱…」的锚点
      pending = { when, clause }
      continue
    }

    // 本句没有时间：看有没有承诺语气或动作
    if (!hasCue && !hasAction) continue
    if (pending) {
      // 「10:15 结束。到点咱接着钓」→ 用上文时间
      const quote = `${pending.clause}。${clause}`
      push(pending.when, clause, clause, quote)
      pending = null
      continue
    }
    // 「到点咱接着…」但全文都没有时间 → 兜底 15 分钟，标 fuzzy
    if (hasCue) {
      push({ at: now + FUZZY_FALLBACK_MIN * MIN_MS, fuzzy: true, used: '' }, clause, clause, clause)
    }
  }
  return out
}

// ---------- 持久化 ----------

export function loadFollowups(file = FOLLOWUPS_FILE) {
  try {
    if (!existsSync(file)) return []
    const j = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(j) ? j.filter((x) => x && typeof x === 'object') : []
  } catch {
    return []
  }
}

export function saveFollowups(list, file = FOLLOWUPS_FILE) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(Array.isArray(list) ? list : [], null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function makeId(at, text) {
  let h = 5381
  const s = `${at}|${text}`
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return `fu-${at.toString(36)}-${h.toString(36).slice(0, 6)}`
}

/** 写入新承诺（同 at+text 不重复写）。返回实际新增的条目。 */
export function addFollowups(items, opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  const sessionId = opts.sessionId || ''
  const now = opts.now || Date.now()
  const list = loadFollowups(file)
  const have = new Set(list.map((x) => `${x.at}|${x.text}`))
  const added = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !Number.isFinite(Number(it.at)) || !it.text) continue
    const at = Number(it.at)
    const text = String(it.text)
    const key = `${at}|${text}`
    if (have.has(key)) continue
    have.add(key)
    const entry = {
      id: makeId(at, text),
      at,
      text,
      quote: String(it.quote || text),
      status: 'pending',
      sessionId: String(it.sessionId || sessionId || ''),
      fuzzy: Boolean(it.fuzzy),
      createdAt: now,
    }
    // 2026-12-17 第 5 条：带有效期/生效期的承诺落盘保留，due/expire 都过 isValidAt
    if (it.validFrom != null && it.validFrom !== '') entry.validFrom = it.validFrom
    if (it.validUntil != null && it.validUntil !== '') entry.validUntil = it.validUntil // scan-assume-ok：落盘保留字段，due/expire 都过 isValidAt
    list.push(entry)
    added.push(entry)
  }
  if (added.length) saveFollowups(list, file)
  return added
}

/** 把超时 2 小时还没做的 pending 标 expired；顺带落盘。返回过期条数。 */
export function expireFollowups(opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  const now = opts.now || Date.now()
  const list = loadFollowups(file)
  let n = 0
  for (const x of list) {
    if (x.status !== 'pending') continue
    // 过了 validUntil：自动失效（跟超 2 小时同一个出口）。还没到 validFrom 不算过期，只是不提醒。
    const expiredByValidUntil = x.validUntil != null && x.validUntil !== '' && !isValidAt({ validUntil: x.validUntil }, { now })
    if (expiredByValidUntil || now - Number(x.at) > EXPIRE_AFTER_MS) {
      x.status = 'expired'
      x.expiredAt = now
      n++
    }
  }
  if (n) saveFollowups(list, file)
  return n
}

/** 到点该做的（at <= now 且 pending）；顺带把过期 2 小时的清掉。 */
export function dueFollowups(now = Date.now(), opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  expireFollowups({ file, now })
  return loadFollowups(file)
    .filter((x) => x.status === 'pending' && Number(x.at) <= now && isValidAt(x, { now }))
    .sort((a, b) => Number(a.at) - Number(b.at))
}

export function markDone(id, opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  const now = opts.now || Date.now()
  const list = loadFollowups(file)
  const x = list.find((it) => it.id === String(id))
  if (!x) return false
  x.status = 'done'
  x.doneAt = now
  return saveFollowups(list, file)
}

/** 按文字片段找 pending 并标 done；返回标掉的条目。 */
export function markDoneByText(needle, opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  const now = opts.now || Date.now()
  const q = String(needle || '').trim()
  if (!q) return []
  const list = loadFollowups(file)
  const hit = list.filter((it) => it.status === 'pending' && (it.text.includes(q) || it.quote.includes(q)))
  if (!hit.length) return []
  for (const it of hit) {
    it.status = 'done'
    it.doneAt = now
  }
  saveFollowups(list, file)
  return hit
}

/** 每轮注入事实表：到点未做的承诺。 */
// 2026-12-20 概念化（master 定：别换个词就不认）：到点后续默认都是「要去动手做的事」；
// 只有整句是纯记录/提醒/转告（记一下、记着、提醒我、说一声…）才不算动手承诺。
// 不再枚举去/回/钓/接单这些具体动作词——换个说法（把碗洗了、把电插上、把书念完）一样算。
const REMIND_ONLY_RE = /^\s*(记一下|记着|记一记|记下|提醒我?|到时候提醒|说一声|告诉|问一下|备注|备忘|记住)/
export function isActionPromise(text = '') {
  const s = String(text || '').trim()
  if (!s) return false
  if (REMIND_ONLY_RE.test(s)) return false
  return true
}

export function renderDueLines(now = Date.now(), opts = {}) {
  const due = dueFollowups(now, opts)
  const lines = []
  for (const it of due) {
    const tail = it.fuzzy ? '（时间没说准，按 15 分钟兜底）' : ''
    const head = isActionPromise(it.text || it.quote)
      ? `【到点·现在就得动手】${fmtClock(Number(it.at))}`
      : `【你说过的后续·到点该做了】${fmtClock(Number(it.at))}`
    const must = isActionPromise(it.text || it.quote)
      ? '——只回「收到/这就去」不算：这一轮必须真调工具（world_go/world_do 等）把它做掉，做完再调 followup_done 标掉'
      : '——做完调 followup_done 标掉'
    lines.push(`${head} ${it.text}（原话：${it.quote}）${tail}${must}（id:${it.id}）`)
  }
  return lines
}

/** 列出所有 pending（给 followup_done 查/工具用）。 */
export function listPending(opts = {}) {
  const file = opts.file || FOLLOWUPS_FILE
  const now = opts.now || Date.now()
  expireFollowups({ file, now })
  return loadFollowups(file).filter((x) => x.status === 'pending' && isValidAt(x, { now }))
}
