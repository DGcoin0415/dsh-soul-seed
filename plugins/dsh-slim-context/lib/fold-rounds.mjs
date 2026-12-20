// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · fold-rounds —— 对话轮次折叠归档
 *
 * 2026-11-30 master 定：老的「工具输出」压完还不够时，把最老的一批**对话轮次**
 * （user / assistant 的文字消息）折叠归档：
 *   - 每轮产出一份 8 块的归档文档（FILTER-RULES.md 是唯一口径，规则式与模型共用）；
 *   - 原文另存全量文件，一条不丢；
 *   - 主会话里把被折叠的轮次换成一张短卡片；
 *   - `shared/折叠.md` 追加一条节点（复用 lib/folds.mjs，不另造一套）。
 *
 * 触发顺序（2026-11-30 master 定）：
 *   平台 compact 永远排前面；只有平台压过至少一次、占用仍 ≥ foldTriggerPct（默认 65%）
 *   才折叠。平台压不动、占用撞到绝对线（默认 72%）时，就算还没见过平台压缩也要接着折叠。
 *
 * 默认不调模型：allowModelSummary=false。打开也只留接口，不实现调用。
 *
 * 铁律：全包 try/catch、失败只记日志、配置有缺省值、不写死绝对路径、不动 system/injected。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { classify, messageChars, PLUGIN_SOURCE_KIND } from './plan.mjs'
import { recordEstimate, calibration } from './accuracy.mjs'
import { readDraft, draftFile } from './jit.mjs'
import fsx from 'node:fs'

// ===== 召回记录（2026-12-05 master 定：按召回记录决定裁谁）=====
// memory-index 的 memory_sessions 搜到过的文本，指纹记在 recall-hits.jsonl；
// 折叠时候选轮次先查一遍：被搜到过的留着，别裁正在用的。
const HITS_FILE = path.join(process.env.DSH_MEMORY_INDEX || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'memory-index'), 'recall-hits.jsonl')
let hitCache = { at: 0, set: new Set() }

function loadHitHashes() {
  const now = Date.now()
  if (now - hitCache.at < 60 * 1000) return hitCache.set
  const set = new Set()
  try {
    for (const line of fs.readFileSync(HITS_FILE, 'utf8').split('\n')) {
      if (!line) continue
      try {
        const e = JSON.parse(line)
        if (e.hash) set.add(e.hash)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
  hitCache = { at: now, set }
  return set
}

/** 这轮内容有没有被搜到过（按前 80 字指纹）。 */
function roundRecalled(round, list) {
  const hits = loadHitHashes()
  if (!hits.size) return false
  for (let i = round.startIdx; i <= round.endIdx; i++) {
    const msg = list[i]?.message
    if (!msg) continue
    const text = typeof msg === 'string' ? msg : (Array.isArray(msg.content) ? msg.content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('') : String(msg.text || ''))
    if (!text) continue
    const h = crypto.createHash('sha1').update(text.slice(0, 80)).digest('hex').slice(0, 16)
    if (hits.has(h)) return true
  }
  return false
}

/**
 * 找 causal-client.mjs（联想插件的边库客户端）。
 * 源码副本装在 ~/.dsh/plugins/<name>/lib，运行副本装在
 * ~/.dsh/profiles/<profile>/node_modules/<name>/lib —— 两者层数不同，
 * 写死一个相对路径必然有一边找不到（2026-11-30 实测就是这条把因果标签静默废掉的）。
 * 按候选路径依次找，找不到返回 null，让调用处记日志，别再静默吞掉。
 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(fileURLToPath(import.meta.url)) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    // 源码副本：~/.dsh/plugins/<name>/lib → ~/.dsh/lib
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    // 运行副本：~/.dsh/profiles/<profile>/node_modules/<name>/lib → ~/.dsh/lib
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    // 兜底：按 home 直接拼，不依赖层数
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
  }
  return null
}
import { extractKeywords } from './folds.mjs'
import { makePlaceholderMessage, readSurface } from './surface.mjs'
import { audit } from './audit.mjs'
import { extractCausalPairs } from './causal-tags.mjs'
import { platformGivenUp } from './platform-fail.mjs'

/** 全部配置缺省值（装配层不传也能跑）。 */
export const FOLD_ROUNDS_DEFAULTS = {
  enabled: true,
  // 2026-12-04 master 定：触发线 70→78、收手线 40→55。
  // 依据：精确裁剪审计（473 条）里 70% 线折得狠（96 万→36 万字节），75% 线折不动（只省 4 万）——
  // 到 75% 老轮次基本折光，再往上只剩平台 compact/换会话。所以触发定 78，不再往 88 拉。
  // 收手 55 比原来 40 轻，缓存不用每次都从头攒。
  foldTriggerPct: 78,       // 正文占用 ≥ 这个百分比才折叠
  foldTargetPct: 55,        // 兼容旧配置：一次折到这个百分比以下就停
  foldKeepOldestPct: 55,    // 折完只留最新 55% 正文，旧边折掉 45%
  keepRecentRounds: 8,      // 永远保留最近 N 轮完整对话
  foldMaxRounds: 8,         // 一次最多折几轮（防止一口气砍光）
  foldMaxSentences: 8,      // 每轮最多保留几句关键句
  foldCardMaxChars: 600,    // 折叠卡片正文上限
  foldAbsolutePct: 85,      // 平台压不动的绝对线：到这儿即使没见过平台压缩也折叠
  allowModelSummary: false, // 默认不调模型（不花钱）；打开后用本机 ollama 写摘要（2026-12-13）
  localSummaryModel: 'qwen2.5:3b', // 本机 ollama 模型名；连不上就退回规则卡片
  localSummaryTimeoutMs: 25000,    // 本机 3b 在 4G 显存上会慢，给足时间；超时直接放弃
  allowCloudSummaryFallback: false, // 2026-12-14 master 定：本地 ollama 摘要失败就走云端免费通道兜底
  cloudSummaryModel: 'xing4.1-preview', // 与 jit.mjs 同一份本地凭据（天翼 MaaS 免费）
  cloudSummaryTimeoutMs: 60000,
  archiveDir: '',           // 空 = 走 cfg.archiveDir / ~/.dsh/slim-context
  foldArchiveSubdir: 'folds', // 归档子目录（沿用 archive.mjs 的日期分法）
}

export function normalizeFoldRounds(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const num = (v, d, min, max) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return d
    return Math.min(max, Math.max(min, Math.trunc(n)))
  }
  const cfg = { ...FOLD_ROUNDS_DEFAULTS, ...src }
  // 显式开关优先 enableFoldRounds；否则跟插件总开关 enabled 一致（默认 true）
  cfg.enabled = src.enableFoldRounds !== undefined
    ? Boolean(src.enableFoldRounds)
    : (src.enabled === undefined ? FOLD_ROUNDS_DEFAULTS.enabled : Boolean(src.enabled))
  cfg.foldTriggerPct = num(src.foldTriggerPct, FOLD_ROUNDS_DEFAULTS.foldTriggerPct, 1, 100)
  cfg.foldTargetPct = Math.min(cfg.foldTriggerPct, num(src.foldTargetPct, FOLD_ROUNDS_DEFAULTS.foldTargetPct, 1, 100))
  cfg.foldKeepOldestPct = num(src.foldKeepOldestPct, FOLD_ROUNDS_DEFAULTS.foldKeepOldestPct, 1, 99)
  cfg.keepRecentRounds = num(src.keepRecentRounds, FOLD_ROUNDS_DEFAULTS.keepRecentRounds, 1, 100)
  cfg.foldMaxRounds = num(src.foldMaxRounds, FOLD_ROUNDS_DEFAULTS.foldMaxRounds, 1, 40)
  cfg.foldMaxSentences = num(src.foldMaxSentences, FOLD_ROUNDS_DEFAULTS.foldMaxSentences, 1, 20)
  cfg.foldCardMaxChars = num(src.foldCardMaxChars, FOLD_ROUNDS_DEFAULTS.foldCardMaxChars, 200, 2000)
  cfg.foldAbsolutePct = Math.max(cfg.foldTriggerPct, num(src.foldAbsolutePct, FOLD_ROUNDS_DEFAULTS.foldAbsolutePct, 1, 100))
  cfg.allowModelSummary = src.allowModelSummary === true
  cfg.localSummaryModel = typeof src.localSummaryModel === 'string' && src.localSummaryModel.trim()
    ? src.localSummaryModel.trim()
    : FOLD_ROUNDS_DEFAULTS.localSummaryModel
  cfg.localSummaryTimeoutMs = num(src.localSummaryTimeoutMs, FOLD_ROUNDS_DEFAULTS.localSummaryTimeoutMs, 3000, 120000)
  cfg.allowCloudSummaryFallback = src.allowCloudSummaryFallback === true
  cfg.cloudSummaryModel = typeof src.cloudSummaryModel === 'string' && src.cloudSummaryModel.trim()
    ? src.cloudSummaryModel.trim()
    : FOLD_ROUNDS_DEFAULTS.cloudSummaryModel
  cfg.cloudSummaryTimeoutMs = num(src.cloudSummaryTimeoutMs, FOLD_ROUNDS_DEFAULTS.cloudSummaryTimeoutMs, 3000, 180000)
  cfg.archiveDir = typeof src.archiveDir === 'string' ? src.archiveDir.trim() : ''
  cfg.foldArchiveSubdir = typeof src.foldArchiveSubdir === 'string' && src.foldArchiveSubdir.trim()
    ? src.foldArchiveSubdir.trim().replace(/^[\\/]+/, '')
    : FOLD_ROUNDS_DEFAULTS.foldArchiveSubdir
  return cfg
}

/** 8 个区块的名字，顺序固定（FILTER-RULES.md 第一节）。 */
export const BLOCK_TITLES = [
  '主要请求和意图',
  '关键技术概念',
  '文件和代码',
  '错误和修复',
  '没干完的活',
  '当前在做',
  '下一步',
  '关键上下文',
]

const NONE = '(none)'
const PUNCT_RE = /[\s，。！？；：、,.!?;:'"“”‘’（）()【】\[\]…—-]+/g

const DECISION_WORDS = ['结论是', '结论', '决定', '定了', '改成', '就按这个', '已经', '完成', '没办成', '不做', '确认', '拍板']
// 卡片/摘要只取「真拍板」的句子：已经/完成太宽，单拎出来
const STRONG_DECISION_WORDS = ['结论是', '结论：', '决定', '定了', '改成', '就按这个', '拍板', '确认：', '没办成', '没做成', '不做']
const TODO_WORDS = ['待办', '下一步', '下次', '还要', '没完', '剩', '继续', 'TODO', '回头', '未完成', '剩下']
const ERROR_WORDS = ['错误', '失败', '报错', '修好', '修了', 'bug', 'Bug', '异常', '挂了', '不生效', '根因']
const CHITCHAT_WHITELIST = new Set(['嗯', '好的', '好', '收到', '在', '谢谢', '行', '可以', 'ok', 'OK', '收到，按老顺序'])

const PATH_RE = /(?:[A-Za-z]:\\|\.dsh\/|\/[\w.-]+\/|[\w.-]+\.(?:mjs|js|json|md|yml|yaml|ts|ps1|zstd|jsonl)\b)/
const NUM_RE = /\d+(?:\.\d+)?\s*(?:%|¥|字|条|轮|分钟|秒|次|个|MB|KB|token)/
const CMD_RE = /^(?:node|pwsh|npm|git|npm|pnpm)\b/
const TECH_RE = /(?:压缩|折叠|归档|上下文|插件|会话|节点|缓存|模型|测试|配置|注入|队列|surface|token|prompt|schema|hook|api)/i

// 缓存账（2026-12-02，学 CCI）：折叠改写历史前段，折叠点往后整段都要按全价重算。
// 省下的 token 若不够 FOLD_PAYBACK_ROUNDS 轮补回来就先不折；正文过 FOLD_FORCE_ABOVE_PCT 是硬顶，无视成本照折。
const FOLD_PAYBACK_ROUNDS = 3
const FOLD_FORCE_ABOVE_PCT = 85

export function stripPunct(text) {
  return String(text || '').replace(PUNCT_RE, '')
}

/** 流水账判定（FILTER-RULES.md 第二节）。 */
export function isChitchat(text) {
  const raw = String(text || '').trim()
  if (!raw) return true
  if (CHITCHAT_WHITELIST.has(raw)) return true
  if (/^[\s\p{Emoji}\p{P}]+$/u.test(raw)) return true
  const flat = stripPunct(raw)
  if (flat.length < 8 && !/\d/.test(flat) && !/[A-Za-z]{2,}/.test(flat) && !PATH_RE.test(raw)) return true
  return false
}

/** 切句：按 。！？；和换行，去空行，保留原顺序。 */
export function splitSentences(text) {
  const out = []
  const raw = String(text || '')
  for (const line of raw.split(/\r?\n/)) {
    const pieces = line.split(/(?<=[。！？；!?;])/)
    for (const piece of pieces) {
      const s = piece.replace(/\s+/g, ' ').trim()
      if (s) out.push(s)
    }
  }
  return out
}

/** 句子上限 200 字，截断加 …（FILTER-RULES 第三节）。 */
export function clipSentence(s, max = 200) {
  const text = String(s || '').trim()
  if (!text) return ''
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** 按 FILTER-RULES 第三节打分。 */
export function scoreSentence(sentence) {
  const s = String(sentence || '')
  if (!s) return 0
  let score = 0
  if (DECISION_WORDS.some(w => s.includes(w))) score += 2
  if (PATH_RE.test(s) || NUM_RE.test(s) || CMD_RE.test(s.trim())) score += 2
  if (TODO_WORDS.some(w => s.includes(w))) score += 2
  if (/(master 说|master 定|你说|要求)/.test(s)) score += 1
  if (isChitchat(s)) score -= 3
  return score
}

/** 每轮取分数 > 0 的 ≤N 句，按原文顺序，去重。 */
export function pickKeySentences(texts, max = 8) {
  const seen = new Set()
  const scored = []
  const all = []
  for (const text of Array.isArray(texts) ? texts : [texts]) {
    for (const s of splitSentences(text)) {
      const clipped = clipSentence(s)
      if (!clipped || seen.has(clipped)) continue
      seen.add(clipped)
      const score = scoreSentence(clipped)
      const order = all.length
      all.push(clipped)
      if (score > 0) scored.push({ text: clipped, score, order })
    }
  }
  scored.sort((a, b) => (b.score - a.score) || (a.order - b.order))
  return scored.slice(0, Math.max(1, max)).sort((a, b) => a.order - b.order).map(x => x.text)
}

/** 抽出「带细节」的句子：路径/命令/数字/配置项。 */
function detailSentences(sentences, max = 6) {
  const out = []
  for (const s of sentences) {
    if (PATH_RE.test(s) || NUM_RE.test(s) || CMD_RE.test(s.trim()) || /`[^`]+`/.test(s)) out.push(s)
    if (out.length >= max) break
  }
  return out
}

// 配对闸：一段折叠区间里，每个 assistant 的 tool-call 都要有同 callId 的 tool/result，
// 每条 tool/result 也都要有配对调用。缺一边就不折——宁可留着，也不制造孤立的调用/结果。
function pairCoverage(entries, from, to) {
  const calls = new Map()
  const results = new Map()
  for (let i = from; i <= to; i += 1) {
    const message = entries[i]?.message
    if (!message) continue
    if (message.role === 'assistant') {
      const content = Array.isArray(message.content) ? message.content : []
      const ids = content
        .filter((block) => block && (block.type === 'tool-call' || block.type === 'tool_call') && block.id)
        .map((block) => String(block.id))
      if (ids.length) calls.set(i, ids)
    } else if (message.role === 'tool') {
      const id = String(message.toolCallId || '')
      if (id) results.set(i, id)
    }
  }
  const resultIds = new Set(results.values())
  for (const [seq, ids] of calls) {
    for (const id of ids) {
      if (!resultIds.has(id)) {
        return { ok: false, reason: `跳过折叠（seq ${from}..${to}）：调用 ${id} 没有配对结果（seq ${seq}）` }
      }
    }
  }
  for (const [seq, id] of results) {
    let paired = false
    for (const ids of calls.values()) if (ids.includes(id)) { paired = true; break }
    if (!paired) return { ok: false, reason: `跳过折叠（seq ${from}..${to}）：结果 ${id} 没有配对调用（seq ${seq}）` }
  }
  return { ok: true }
}

function firstText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  for (const block of content) {
    if (block && typeof block.text === 'string' && block.text.trim()) return block.text.trim()
  }
  return ''
}

function allText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block && typeof block.text === 'string' && block.text.trim()) parts.push(block.text)
  }
  return parts.join('\n')
}

const KEYWORD_SKIP = new Set(['master', 'start', 'step', 'user', 'assistant', 'message', 'true', 'false', 'null', 'undefined', 'json', 'text', 'type', 'role'])
function cleanKeywords(list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const k = String(raw || '')
    if (!k || KEYWORD_SKIP.has(k.toLowerCase())) continue
    if (/^[0-9a-f]{6,16}$/i.test(k)) continue // 会话 id 片段/哈希
    if (/^\d+$/.test(k)) continue
    if (!out.includes(k)) out.push(k)
  }
  return out.slice(0, 6)
}

/**
 * 把 surface entries 切成「轮」：每轮从一个真 user 消息开始，到下一条真 user 之前。
 * 跳过 system / injected / placeholder / tool / assistant-tool（都不算对话文字）。
 */
export function buildRounds(entries) {
  const list = Array.isArray(entries) ? entries : []
  const userIdx = []
  for (let i = 0; i < list.length; i++) {
    if (classify(list[i].message) === 'user') userIdx.push(i)
  }
  const rounds = []
  for (let k = 0; k < userIdx.length; k++) {
    const start = userIdx[k]
    const end = k + 1 < userIdx.length ? userIdx[k + 1] - 1 : list.length - 1
    const userText = firstText(list[start].message)
    const assistantTexts = []
    for (let i = start + 1; i <= end; i++) {
      const kind = classify(list[i].message)
      if (kind === 'assistant') {
        const t = allText(list[i].message)
        if (t) assistantTexts.push(t)
      }
    }
    const chars = (() => {
      let n = 0
      for (let i = start; i <= end; i++) {
        const kind = classify(list[i].message)
        if (kind === 'user' || kind === 'assistant') n += messageChars(list[i].message)
      }
      return n
    })()
    rounds.push({
      index: rounds.length + 1,
      startIdx: start,
      endIdx: end,
      seqStart: Number(list[start].seq),
      seqEnd: Number(list[end].seq),
      userText,
      assistantTexts,
      chars,
      chitchat: isChitchat(userText) && assistantTexts.every(t => isChitchat(t)),
      keywords: cleanKeywords(extractKeywords([userText, ...assistantTexts].join('\n'), { min: 3, max: 8 })),
    })
  }
  return rounds
}

/** 一轮 → 8 个块（规则式；缺信息写 (none)）。 */
export function buildRoundBlocks(round) {
  const userText = clipSentence(round.userText, 80)
  const sentences = []
  for (const text of round.assistantTexts) sentences.push(...splitSentences(text))
  const keys = pickKeySentences([round.assistantTexts.join('\n')], 8)
  const decisions = keys.filter(s => STRONG_DECISION_WORDS.some(w => s.includes(w))).slice(0, 3)
  const details = detailSentences(sentences, 6)
  const errors = keys.filter(s => ERROR_WORDS.some(w => s.includes(w))).slice(0, 3)
  const todos = keys.filter(s => TODO_WORDS.some(w => s.includes(w))).slice(0, 3)
  const last = keys.length ? keys[keys.length - 1] : ''

  if (round.chitchat) {
    return {
      blocks: BLOCK_TITLES.map((title) => ({ title, text: title === '主要请求和意图' ? '（流水账，仅存原文）' : NONE })),
      decisions: [],
      todos: [],
      keywords: round.keywords,
    }
  }

  const blocks = [
    { title: '主要请求和意图', text: userText || NONE },
    { title: '关键技术概念', text: round.keywords.length ? round.keywords.join('、') : NONE },
    { title: '文件和代码', text: details.length ? `关键细节：${details.join('；')}` : NONE },
    { title: '错误和修复', text: errors.length ? errors.join('；') : NONE },
    { title: '没干完的活', text: todos.length ? `未完成项：${todos.join('；')}` : NONE },
    { title: '当前在做', text: last || NONE },
    { title: '下一步', text: todos[0] || NONE },
    { title: '关键上下文', text: keys.length ? keys.join('；') : NONE },
  ]
  return { blocks, decisions, todos, keywords: round.keywords }
}

/** 估算「多少字 ≈ 一个 token」，用 surface 自己的字/token 比，别写死。 */
export function estimateCharsPerToken(entries, tokens) {
  let chars = 0
  for (const e of Array.isArray(entries) ? entries : []) {
    const kind = classify(e.message)
    if (kind === 'user' || kind === 'assistant') chars += messageChars(e.message)
  }
  const t = Number(tokens)
  if (chars > 0 && Number.isFinite(t) && t > 0) return Math.min(6, Math.max(0.5, chars / t))
  return 2
}

/**
 * 算折叠方案（纯函数，不写盘、不改会话）。
 * @returns {{qualified, reason, rounds, selected, keepRounds, lastUserIdx, needChars,
 *            freedChars, estimatedAfterPct, roundRecords}}
 */
export function planFoldRounds(entries, options = {}) {
  const cfg = normalizeFoldRounds(options)
  const pct = Number(options.pct)
  const window = Number(options.window) || 0
  const tokens = Number(options.tokens) || 0
  const list = Array.isArray(entries) ? entries : []
  const rounds = buildRounds(list)
  const lastUserIdx = (() => {
    for (let i = list.length - 1; i >= 0; i--) if (classify(list[i].message) === 'user') return i
    return -1
  })()
  const empty = {
    qualified: false, reason: '', rounds, selected: [], keepRounds: [], lastUserIdx,
    needChars: 0, freedChars: 0, estimatedAfterPct: pct, roundRecords: [],
  }
  if (!cfg.enabled) return { ...empty, reason: 'enabled=false' }
  if (!Number.isFinite(pct)) return { ...empty, reason: '读不到占用' }
  if (pct < cfg.foldTriggerPct) return { ...empty, reason: `占用 ${pct}% < 触发线 ${cfg.foldTriggerPct}%` }
  if (rounds.length === 0) return { ...empty, reason: '没有对话轮次' }

  const keepRounds = rounds.slice(Math.max(0, rounds.length - cfg.keepRecentRounds))
  const keepFromIdx = keepRounds.length ? keepRounds[0].startIdx : list.length
  const minSeq = Number(options.minSeq)
  // 候选 = 最近 N 轮之前、且整轮都在最后一条 user 之前的老轮次；
  // 水位线（上次折叠到的 seq）之前的已经折过，不再重复选。
  const candidates = rounds.filter(r => r.startIdx < keepFromIdx && r.endIdx < lastUserIdx
    && (!Number.isFinite(minSeq) || Number(r.seqStart) > minSeq))
  if (candidates.length === 0) return { ...empty, keepRounds, reason: '老轮次都被保留规则挡住了' }

  const charsPerToken = estimateCharsPerToken(list, tokens)
  const needChars = Number(options.needChars) > 0
    ? Math.trunc(options.needChars)
    : (window > 0 && Number.isFinite(pct)
      ? Math.max(0, Math.round(((pct - cfg.foldTargetPct) / 100) * window * charsPerToken))
      : 0)

  const selected = []
  let freed = 0
  // 从 seq 最小的老轮次开始折：一直折到剩余正文 ≤ bodyChars*foldKeepOldestPct% 或 foldMaxRounds 上限
  const bodyChars = Number(options.bodyChars) > 0
    ? Math.trunc(options.bodyChars)
    : list.reduce((sum, e) => sum + messageChars(e.message), 0)
  const keepTargetChars = Math.max(0, Math.round(bodyChars * cfg.foldKeepOldestPct / 100))
  for (const round of candidates) {
    if (selected.length >= cfg.foldMaxRounds) break
    if (bodyChars > 0 && bodyChars - freed <= keepTargetChars) break
    // 被 memory_sessions 搜到过的轮次留着，别裁正在用的（2026-12-05）
    if (roundRecalled(round, list)) continue
    selected.push(round)
    freed += round.chars
  }
  if (selected.length === 0) return { ...empty, keepRounds, reason: '没有可折叠的老轮次' }

  const estimatedAfterPct = (tokens > 0 && charsPerToken > 0 && Number.isFinite(pct))
    ? Math.max(0, Math.round((pct - (freed / charsPerToken) / tokens * 100) * 10) / 10)
    : pct
  const roundRecords = selected.map(r => ({ round: r, ...buildRoundBlocks(r) }))
  return {
    qualified: true, reason: '', rounds, selected, keepRounds, lastUserIdx,
    needChars, freedChars: freed, estimatedAfterPct, roundRecords, charsPerToken,
    bodyChars, keepTargetChars,
  }
}

/** 3–5 条关键结论（卡片和 doc 头部共用）。 */
export function collectConclusions(plan) {
  const out = []
  for (const rec of plan.roundRecords || []) {
    for (const d of rec.decisions || []) {
      const clipped = clipSentence(d, 90)
      if (clipped && !out.includes(clipped)) out.push(clipped)
      if (out.length >= 5) return out
    }
  }
  return out
}

/** 渲染归档文档（8 块 + 顶部摘要）。 */
export function renderArchiveDoc({ plan, sessionId = '', at = Date.now(), rawFile = '' } = {}) {
  const selected = plan.selected || []
  const first = selected[0]
  const last = selected[selected.length - 1]
  const stamp = new Date(Number(at) || Date.now()).toISOString()
  const lines = []
  lines.push(`# 对话轮次折叠归档 · 会话 ${String(sessionId || 'unknown').slice(-8)}`)
  lines.push('')
  lines.push(`- 归档时间：${stamp}`)
  lines.push(`- 覆盖轮次：第 ${first ? first.index : 0}–${last ? last.index : 0} 轮（共 ${selected.length} 轮，seq ${first ? first.seqStart : 0}–${last ? last.seqEnd : 0}）`)
  lines.push(`- 原文全量：${rawFile || '（同目录 .raw.md）'}`)
  lines.push(`- 估算占用：${plan.estimatedAfterPct}%（释放约 ${plan.freedChars} 字）`)
  lines.push('')
  lines.push('## 折叠摘要')
  lines.push('')
  const conclusions = collectConclusions(plan)
  lines.push('关键结论：')
  if (conclusions.length === 0) lines.push('- (none)')
  else for (const c of conclusions) lines.push(`- ${c}`)
  lines.push('')
  for (const rec of plan.roundRecords || []) {
    const r = rec.round
    lines.push(`## 第 ${r.index} 轮（seq ${r.seqStart}–${r.seqEnd}）`)
    lines.push('')
    for (const block of rec.blocks) {
      lines.push(`### ${block.title}`)
      lines.push(block.text || NONE)
      lines.push('')
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}

/** 渲染全量原文备份（一条不丢，按轮分节）。 */
export function renderRawDoc({ plan, sessionId = '', at = Date.now(), entries = [] } = {}) {
  const stamp = new Date(Number(at) || Date.now()).toISOString()
  const lines = [`# 折叠轮次原文全量 · 会话 ${String(sessionId || 'unknown').slice(-8)}`, '', `- 归档时间：${stamp}`, '']
  for (const rec of plan.roundRecords || []) {
    const r = rec.round
    lines.push(`## 第 ${r.index} 轮（seq ${r.seqStart}–${r.seqEnd}）`)
    lines.push('')
    lines.push(`### user（seq ${r.seqStart}）`)
    lines.push('```text')
    lines.push(r.userText || '（空）')
    lines.push('```')
    lines.push('')
    let n = 0
    for (let i = r.startIdx + 1; i <= r.endIdx; i++) {
      const kind = classify(entries[i]?.message)
      if (kind !== 'assistant') continue
      n++
      lines.push(`### assistant ${n}（seq ${entries[i].seq}）`)
      lines.push('```text')
      lines.push(allText(entries[i].message) || '（空）')
      lines.push('```')
      lines.push('')
    }
  }
  return lines.join('\n')
}

/** 渲染主会话里的折叠卡片（短，3–5 条结论 + 文件位置）。 */
export function renderCard({ plan, file = '', rawFile = '', config = {}, causalPairs = [], cardReasons = [], modelDraft = '' } = {}) {
  const cfg = normalizeFoldRounds(config)
  const selected = plan.selected || []
  const first = selected[0]
  const last = selected[selected.length - 1]
  const conclusions = collectConclusions(plan)
  const lines = []
  lines.push(`[折叠卡片·不是用户原话] 已折叠第 ${first ? first.index : 0}–${last ? last.index : 0} 轮（${selected.length} 轮，seq ${first ? first.seqStart : 0}–${last ? last.seqEnd : 0}）。`)
  lines.push(`归档：${file || '（未落盘）'}`)
  if (rawFile) lines.push(`原文全量：${rawFile}`)
  // jit 预热草稿（2026-12-05）：占用快到线时用免费模型写好的四节检查点，到线直接用
  if (modelDraft) {
    lines.push('模型摘要（jit 预热）：')
    for (const line of String(modelDraft).split('\n')) {
      const t = line.trim()
      if (t) lines.push(t)
    }
  }
  // 混合卡（2026-12-02 master 定）：先放因果链，再放关键结论；因果抽不出的细节靠这两样兜
  if (Array.isArray(causalPairs) && causalPairs.length) {
    // 理由里已经讲到的因果对不再重复放（只比长度 ≥6 的部分，短词容易误杀）
    const reasonText = Array.isArray(cardReasons) ? cardReasons.join(' ') : ''
    const filtered = causalPairs.filter((p) => {
      const c = String(p?.cause || '').trim()
      const e = String(p?.effect || '').trim()
      if (!c || !e) return false
      if (!reasonText) return true
      // 用「前 3 个字」这种短锚点匹配，整句完全相等太严；锚点太短容易误杀所以取 3
      const anchor = (s) => (s.length >= 3 ? s.slice(0, 3) : s)
      const cHit = reasonText.includes(anchor(c))
      const eHit = reasonText.includes(anchor(e))
      return !(cHit || eHit)
    })
    if (filtered.length) {
      lines.push('因果链：')
      for (const p of filtered.slice(0, 8)) lines.push(`- ${String(p.cause).trim()} → ${String(p.effect).trim()}`)
    }
  }
  if (conclusions.length > 0) {
    lines.push('关键结论：')
    for (const c of conclusions) lines.push(`- ${c}`)
  }
  // 「为什么」：带因为/所以/决定的句子优先；没有就从因果链推一条并标「推断」；都没有就写未说明
  if (Array.isArray(cardReasons) && cardReasons.length) {
    lines.push('理由：')
    for (const r of cardReasons.slice(0, 4)) lines.push(`- ${r}`)
  } else if (Array.isArray(causalPairs) && causalPairs.length) {
    const p = causalPairs[0]
    const c = String(p?.cause || '').trim()
    const e = String(p?.effect || '').trim()
    if (c && e) lines.push(`理由：推断：${c} → ${e}（依据：因果链）`)
    else lines.push('理由：（原文未说明理由）')
  } else {
    lines.push('理由：（原文未说明理由）')
  }
  lines.push(`最近 ${cfg.keepRecentRounds} 轮和最后一条 user 未动。`)
  let text = lines.join('\n')
  const cardCap = Number(cfg.foldCardMaxChars) + (modelDraft ? Math.min(4000, String(modelDraft).length) : 0)
  if (text.length > cardCap) text = `${text.slice(0, cardCap - 1)}…`
  return text
}

function pad2(n) { return String(n).padStart(2, '0') }

/** 归档目录：<archiveDir>/folds/YYYYMMDD/（沿用 archive.mjs 的日期分法）。 */
export function foldArchiveDir(config = {}, date = new Date()) {
  const cfg = normalizeFoldRounds(config)
  const base = cfg.archiveDir || config.archiveDir || ''
  if (!base) return ''
  return path.join(base, cfg.foldArchiveSubdir,
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`)
}

/** 原子写：临时文件 + 改名，UTF-8 无 BOM。 */
export function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, String(text), { encoding: 'utf8' })
  fs.renameSync(tmp, file)
  return file
}

/**
 * 落盘：归档文档 + 原文全量。
 * @returns {{ok:boolean, file:string, rawFile:string, reason:string}}
 */
export function writeFoldArchive({ plan, entries = [], sessionId = '', at = Date.now(), config = {} } = {}) {
  try {
    const dir = foldArchiveDir(config, new Date(Number(at) || Date.now()))
    if (!dir) return { ok: false, file: '', rawFile: '', reason: '没配 archiveDir' }
    const selected = plan.selected || []
    if (selected.length === 0) return { ok: false, file: '', rawFile: '', reason: '没有选中的轮次' }
    const sid = String(sessionId || 'unknown').replace(/[^0-9A-Za-z._-]/g, '').slice(-12) || 'unknown'
    const base = `fold-${sid}-${selected[0].seqStart}-${selected[selected.length - 1].seqEnd}`
    const file = path.join(dir, `${base}.md`)
    const rawFile = path.join(dir, `${base}.raw.md`)
    writeFileAtomic(file, renderArchiveDoc({ plan, sessionId, at, rawFile }))
    writeFileAtomic(rawFile, renderRawDoc({ plan, sessionId, at, entries }))
    return { ok: true, file, rawFile, reason: '' }
  } catch (error) {
    return { ok: false, file: '', rawFile: '', reason: String(error?.message || error) }
  }
}

/** 折叠节点正文（不含节点头，节点头由 folds.appendFoldNode 按「折叠第 N 次」补上）。 */
export function buildFoldNodeText({ plan, file = '', at = Date.now() } = {}) {
  const selected = plan.selected || []
  const first = selected[0]
  const last = selected[selected.length - 1]
  const cons = collectConclusions(plan).slice(0, 3)
  const keywords = []
  for (const rec of plan.roundRecords || []) for (const k of rec.keywords || []) if (!keywords.includes(k)) keywords.push(k)
  return [
    `  摘要：折叠第 ${first ? first.index : 0}–${last ? last.index : 0} 轮（${selected.length} 轮）：${cons[0] || '（无明确结论）'}`,
    `  关键词：${keywords.slice(0, 6).join(' ') || '（没抽到）'}`,
    `  关键结论：${cons.length ? cons.join('；') : '（无）'}`,
    `  原文：${file || '（未落盘）'}`,
  ].join('\n')
}

/* ==== 本机小模型写摘要（2026-12-13 master 定）=========================
 * 只在一段活干完、真要折叠时调一次，不每轮调。
 * 走本机 ollama（默认 qwen2.5:3b），不联网、不花钱；连不上/超时/输出不像话
 * 一律 fail-soft 返回 ok:false，调用处退回规则卡片，绝不影响折叠。
 * =================================================================== */
const LOCAL_BASE = () => process.env.OLLAMA_BASE || 'http://127.0.0.1:11434'
const CLOUD_SUMMARY_DEFAULT_ENDPOINT = 'https://api-maas.teleai.com.cn/v1/chat/completions'
const SUMMARY_SYSTEM_PROMPT =
  '你是压缩助手。把下面这段对话压成中文摘要，只写原文有的事实。' +
  '要求：3–5 句；写清「要做什么、怎么做的、结果如何、还有什么没做完」；' +
  '结论、数字、文件名、路径、命令、是谁说的，原样保留、不许省；' +
  '原文没有的信息写 (none)，不许猜、不许编。' +
  '摘要末尾加一行「原文：fold-<会话短id>-<起>-<止>.md」。' +
  '只输出摘要正文，不要标题、不要解释、不要 markdown。'

/** 读云端摘要凭据（与 jit.mjs 同一份 ~/.dsh/credentials/teleai.json；不写进代码/日志）。 */
export function readCloudSummaryCred() {
  try {
    const file = process.env.DSH_TELEAI_CRED || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'credentials', 'teleai.json')
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!j?.key) return null
    return {
      key: String(j.key),
      endpoint: j.endpoint || CLOUD_SUMMARY_DEFAULT_ENDPOINT,
      model: j.model || FOLD_ROUNDS_DEFAULTS.cloudSummaryModel,
    }
  } catch {
    return null
  }
}

/** 本地 ollama 不行时走云端免费摘要（xing4.1-preview）。失败一律 fail-soft。 */
export async function summarizeWithCloud(text, options = {}) {
  const src = String(text || '').trim()
  if (src.length < 40) return { ok: false, reason: '内容太短，不值得调模型' }
  const cred = options.cred === undefined ? readCloudSummaryCred() : options.cred
  if (!cred?.key) return { ok: false, reason: '没有云端凭据' }
  const model = options.model || cred.model || FOLD_ROUNDS_DEFAULTS.cloudSummaryModel
  const timeoutMs = Math.max(3000, Number(options.timeoutMs) || FOLD_ROUNDS_DEFAULTS.cloudSummaryTimeoutMs)
  const maxChars = Math.max(600, Number(options.maxChars) || 8000)
  const input = src.length > maxChars ? src.slice(0, maxChars) + '\n…（后略）' : src
  const fetchImpl = options.fetchImpl || fetch
  // 2026-12-14：xing4.1-preview 会先耗推理 token；800 会被推理吃光、content 返回空
  const maxTokens = Math.max(200, Number(options.maxTokens) || 4000)
  const at = Date.now()
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const r = await fetchImpl(cred.endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cred.key}`, 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          model,
          stream: false,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
            { role: 'user', content: input },
          ],
        }),
      })
      clearTimeout(timer)
      if (!r.ok) return { ok: false, reason: `云端返回 ${r.status}` }
      const j = await r.json()
      let out = String(j?.choices?.[0]?.message?.content || '').trim()
      out = out.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim()
      if (!out) continue // 空回 → 再试一次
      if (out.length > 1200) return { ok: false, reason: `输出太长（${out.length} 字）` }
      return { ok: true, text: out, model, ms: Date.now() - at, source: 'cloud' }
    } catch (error) {
      clearTimeout(timer)
      return { ok: false, reason: String(error?.message || error) }
    }
  }
  return { ok: false, reason: '模型返回空' }
}

/** 本机模型在不在：不在就整段跳过，别白等超时。 */
export async function localSummaryReady({ base = LOCAL_BASE(), timeoutMs = 1200 } = {}) {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const r = await fetch(`${base}/api/tags`, { signal: ac.signal })
    clearTimeout(timer)
    if (!r.ok) return false
    const j = await r.json()
    return Array.isArray(j.models) && j.models.length > 0
  } catch {
    return false
  }
}

function roundToText(round) {
  const parts = []
  if (round?.userText) parts.push('用户：' + String(round.userText))
  for (const t of round?.assistantTexts || []) if (t) parts.push('助手：' + String(t))
  return parts.join('\n')
}

/**
 * 用本机小模型给一轮对话写摘要。
 * @returns {Promise<{ok:boolean,text?:string,model?:string,ms?:number,reason?:string}>}
 */
export async function summarizeRoundWithModel(round, options = {}) {
  const text = String(options.text || roundToText(round)).trim()
  if (text.length < 40) return { ok: false, reason: '内容太短，不值得调模型' }
  const model = options.model || FOLD_ROUNDS_DEFAULTS.localSummaryModel
  const timeoutMs = Math.max(3000, Number(options.timeoutMs) || FOLD_ROUNDS_DEFAULTS.localSummaryTimeoutMs)
  const maxChars = Math.max(600, Number(options.maxChars) || 8000)
  const src = text.length > maxChars ? text.slice(0, maxChars) + '\n…（后略）' : text
  const at = Date.now()
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const r = await fetch(`${LOCAL_BASE()}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ac.signal,
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0, seed: 0, num_predict: 400 },
        messages: [
          {
            role: 'system',
            content: SUMMARY_SYSTEM_PROMPT,
          },
          { role: 'user', content: src },
        ],
      }),
    })
    clearTimeout(timer)
    if (!r.ok) return { ok: false, reason: `ollama 返回 ${r.status}` }
    const j = await r.json()
    let out = String(j?.message?.content || j?.response || '').trim()
    out = out.replace(/^```[a-z]*\n?/i, '').replace(/```$/,'').trim()
    if (!out) return { ok: false, reason: '模型返回空' }
    // 明显不像摘要（太长/整段抄原文）就不要，宁可退回规则卡片
    if (out.length > 1200) return { ok: false, reason: `输出太长（${out.length} 字）` }
    return { ok: true, text: out, model, ms: Date.now() - at }
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) }
  }
}

/**
 * 给「一次折叠」写一份摘要（整段活干完调一次，不是每轮调）。
 * plan.selected 里的轮次拼起来喂给模型。
 */
export async function summarizePlanWithModel(plan, options = {}) {
  const rounds = Array.isArray(plan?.selected) ? plan.selected : []
  if (!rounds.length) return { ok: false, reason: '没有可折的轮次' }
  const cfg = options.config || {}
  const text = rounds.map(roundToText).filter(Boolean).join('\n\n')
  if (text.trim().length < 40) return { ok: false, reason: '内容太短，不值得调模型' }
  const ready = await localSummaryReady()
  const cloudOpts = {
    model: cfg.cloudSummaryModel,
    timeoutMs: cfg.cloudSummaryTimeoutMs,
    cred: options.cloudCred,
    fetchImpl: options.fetchImpl,
  }
  let localFail = ''
  if (ready) {
    const local = await summarizeRoundWithModel(
      { texts: [text] },
      {
        text,
        model: cfg.localSummaryModel,
        timeoutMs: cfg.localSummaryTimeoutMs,
      },
    )
    if (local?.ok) return { ...local, source: 'local' }
    localFail = local?.reason || '本地摘要失败'
  } else {
    localFail = '本机 ollama 没起'
  }
  if (!cfg.allowCloudSummaryFallback) return { ok: false, reason: localFail }
  const cloud = await summarizeWithCloud(text, cloudOpts)
  if (cloud.ok) return cloud
  return { ...cloud, reason: `本地摘要失败（${localFail}），云端也失败（${cloud.reason || '未知'}）` }
}

/** 同一会话同时只预热一次，别每步都起一个请求。 */
const warmInflight = new Set()

/**
 * 本机模型摘要「预热」：快到折叠线（距 foldTriggerPct 差 8 个点以内）时，
 * 后台用本机小模型写一份摘要存成 jit 草稿；真折叠时直接拿来用，不卡当轮。
 * 全程 fail-soft：模型没起、超时、写盘失败，都只记日志。
 */
export function maybeWarmLocalDraft({ session, entries = [], pctBody = 0, cfg = {}, log = () => {} } = {}) {
  try {
    if (!cfg.allowModelSummary) return false
    const id = String(session?.id || '')
    if (!id || warmInflight.has(id)) return false
    const dir = cfg.archiveDir || ''
    if (!dir) return false
    const trigger = Number(cfg.foldTriggerPct) || 78
    if (!Number.isFinite(pctBody) || pctBody < trigger - 8) return false
    const lastSeq = Number(entries[entries.length - 1]?.seq) || 0
    if (!lastSeq) return false
    const d = readDraft(dir, id)
    if (d?.text && (Number(d.watermark) || 0) >= lastSeq) return false // 已有够新的草稿
    warmInflight.add(id)
    void (async () => {
      try {
        const rounds = buildRounds(entries).slice(-12) // 只喂最近 12 轮，够写摘要
        const r = await summarizePlanWithModel({ selected: rounds }, { config: cfg })
        if (!r.ok || !r.text) {
          log(`[本地摘要] 没写出来：${r.reason || '没结果'}`)
          return
        }
        const label = r.source === 'cloud' ? '云端摘要' : '本机模型摘要'
        const payload = { at: Date.now(), watermark: lastSeq, text: `[${label} ${r.model}]\n${r.text}`, model: r.model }
        fsx.writeFileSync(draftFile(dir, id), JSON.stringify(payload), 'utf8')
        log(`[本地摘要] 预热好了：${r.ms}ms / ${r.model} / ${r.text.length} 字`)
      } catch (error) {
        log(`[本地摘要] 失败（不影响折叠）：${error?.message || error}`)
      } finally {
        warmInflight.delete(id)
      }
    })()
    return true
  } catch {
    return false
  }
}

/** 平台压过没有：看会话日志里有没有 compaction 事务的结束标记。 */
export function hasPlatformCompaction(session) {
  try {
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i--) {
      const t = events[i]?.type
      if (t === 'compaction/end' || t === 'compaction/summary') return true
    }
  } catch { /* 读不到就当没压过，交给绝对线兜底 */ }
  return false
}

/**
 * 折叠门控（纯函数，方便自测）：返回 '' 表示放行，否则是跳过原因。
 * 平台压过 → 到触发线就折；平台连续失败判废（30 分钟内 ≥2 次）→ 也到触发线就折，
 * 不再死等平台 compact（2026-12-13 master 定）；别的没压过的，必须先撞绝对线。
 */
export function foldGateReason(opts = {}) {
  const pct = Number(opts.pctBody)
  if (!Number.isFinite(pct)) return '读不到正文占用'
  if (opts.force === true) return ''
  const trigger = Number(opts.foldTriggerPct)
  const absolute = Number(opts.foldAbsolutePct)
  if (pct < trigger) return `正文 ${pct}% < 触发线 ${trigger}%`
  if (!opts.hasCompaction && !opts.givenUp && pct < absolute) {
    return `平台还没压过，正文 ${pct}% 未到绝对线 ${absolute}%`
  }
  return ''
}

/**
 * 挂上「对话轮次折叠」。只注册一个 agent/pre-step，跟平台 compact 的先后关系靠门控保证：
 *   - 平台压过（会话里有 compaction/end|summary）且占用仍 ≥ foldTriggerPct → 折叠；
 *   - 平台连续失败 ≥2 次（30 分钟内，platform-fail 记账）→ 当平台裁不动，到 foldTriggerPct 就折；
 *   - 还没压过但占用已撞 foldAbsolutePct（默认 72%）→ 也折叠（平台压不动了，接上）。
 */
export function installFoldRounds(ctx = {}, config = {}, deps = {}) {
  const cfg = normalizeFoldRounds(config)
  const meter = deps.meter || null
  const appender = deps.appender || null
  const appendFold = deps.appendFold || null
  const logFile = deps.logFile || path.join(config.archiveDir || '', 'slim-context.log')
  const states = new Map()
  const stats = {
    checks: 0, folded: 0, rounds: 0, chars: 0, cards: 0, errors: 0, skipped: 0,
    lastPct: null, lastAfterPct: null, lastFile: '', lastReason: '',
  }

  function log(text) {
    try { deps.log?.(text) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
    try {
      if (!logFile) return
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      fs.appendFileSync(logFile, `${new Date().toISOString()} [slim-context] ${text}\n`, 'utf8')
    } catch { /* 日志写不了不影响折叠 */ }
  }

  function stateFor(sid) {
    const key = String(sid || '')
    let s = states.get(key)
    if (!s) { s = { foldedSeq: -1, folds: 0, lastAt: 0 }; states.set(key, s) }
    return s
  }

  /** 只读跑一遍，给自检/真实日志核验用：不写盘、不改会话。 */
  function planFor(session, step = 1, force = false) {
    try {
      const entries = readSurface(session)
      let m = { pct: null, pctBody: null, tokens: 0, window: 0, templateRatio: 0 }
      try { m = (meter && meter.measure(session)) || m } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
      const pct = Number(m.pct)
      const pctBody = Number.isFinite(Number(m.pctBody)) ? Number(m.pctBody) : pct
      const st = stateFor(session?.id)
      const totalChars = entries.reduce((sum, e) => sum + messageChars(e.message), 0)
      const templateUrl = Number(m.templateRatio) > 0 && Number(m.templateRatio) < 1 ? Number(m.templateRatio) : 0
      const bodyChars = Math.max(0, Math.round(totalChars * (1 - templateUrl)))
      // 2026-12-15 修（微信/QQ 躯体撞满事故）：正文过绝对线、平台已放弃、或溢出抢救时，
      // 「最近 8 轮永不折」会把候选全挡掉——日志天天报「老轮次都被保留规则挡住了」，
      // 结果 100% 也一个字折不掉。这种时候只留最近 2 轮，剩下的都能折。
      // 2026-12-17 修（15:45 又撞 CONTEXT_WINDOW_EXCEEDED）：触发线比的是「正文 pctBody」（扣掉固定模板），
      // 可接口上限算的是「总输入 + 预留输出 256k」。总输入 794k 时正文还没到 70% 线，就没折，
      // 再加 256k 输出直接顶穿窗口。这里加一条按总 token 的硬线：总输入 + 预留输出 > 窗口 97% 就强制折。
      const maxOutTokens = 256000
      const totalTokens = Number(m.tokens) || 0
      const winTokens = Number(m.window) || 0
      const reserveTight = winTokens > 0 && totalTokens > 0 && totalTokens + maxOutTokens > winTokens * 0.97
      const hardLine = (Number.isFinite(pctBody) && pctBody >= cfg.foldAbsolutePct) || reserveTight
      const emergency = force === true || hardLine || platformGivenUp(session?.id)
      const keepRecent = emergency ? Math.min(cfg.keepRecentRounds, 2) : cfg.keepRecentRounds
      const plan = planFoldRounds(entries, {
        ...cfg, keepRecentRounds: keepRecent, pct: pctBody, tokens: m.tokensBody ?? m.tokens, window: m.windowBody ?? m.window,
        bodyChars, minSeq: st.foldedSeq,
      })
      // 强制（溢出抢救）：跳过触发线和平台前置，配对闸和归档检查照旧
      const givenUp = platformGivenUp(session?.id)
      const gate = reserveTight ? '' : foldGateReason({
        pctBody,
        force,
        hasCompaction: hasPlatformCompaction(session),
        givenUp,
        foldTriggerPct: cfg.foldTriggerPct,
        foldAbsolutePct: cfg.foldAbsolutePct,
      })
      // 缓存账（学 CCI 2026-12-02）：折叠改写历史前段，从折叠点往后整段都要按全价重算。
      // 省下的 token 不够 3 轮补回来就先不折；正文过 85% 是硬顶，无视成本强行折。
      // 2026-12-15 修：force（溢出抢救）不看缓存账——接口已经超限，这会儿多省一个字都是赚的，
      // 再拿「回本期」拦它等于见死不救（昨晚 00:16 三次硬压全吐 folded:false，根子就在这）。
      let cacheGate = ''
      const tokensNow = Number(m.tokensBody ?? m.tokens) || 0
      // 2026-12-15 补：平台已经连续压不动（givenUp）也不看缓存账——再等就是撞上限。
      if (!force && !givenUp && !reserveTight && !gate && plan?.qualified && Number.isFinite(pctBody) && pctBody < FOLD_FORCE_ABOVE_PCT && tokensNow > 0) {
        const perTok = estimateCharsPerToken(entries, tokensNow) || 2
        const freedTokens = Math.ceil((Number(plan.freedChars) || 0) / perTok)
        const recalcTokens = Math.max(0, tokensNow - freedTokens)
        if (freedTokens * FOLD_PAYBACK_ROUNDS < recalcTokens) {
          cacheGate = `缓存不划算：只省 ${freedTokens} tok，要重算 ${recalcTokens} tok`
        }
      }
      return { entries, pct, pctBody, tokens: m.tokens, window: m.window, plan, gate: gate || cacheGate, step }
    } catch (error) {
      return { entries: [], pct: null, plan: { qualified: false, selected: [], reason: String(error?.message || error) }, gate: String(error?.message || error) }
    }
  }

  function run(agent, opts = {}) {
  const force = opts?.force === true
    const out = { folded: false, rounds: 0, file: '', reason: '' }
    // 2026-12-15 master 定：跳过/失败的原因要落日志，别让人只能猜。
    // force（溢出抢救）每次必记；平时只在正文到线（≥ foldTriggerPct）或原因变了才记，5 分钟同因去重，免刷屏。
    const lastSkip = new Map()
    const logSkip = (sid, reason, pctVal) => {
      const key = String(sid || '')
      const now = Date.now()
      const prev = lastSkip.get(key) || { reason: '', at: 0 }
      if (!force && prev.reason === reason && now - prev.at < 5 * 60 * 1000) return
      if (!force && !(Number.isFinite(pctVal) && pctVal >= cfg.foldTriggerPct)) return
      lastSkip.set(key, { reason, at: now })
      const pctTxt = Number.isFinite(pctVal) ? `${Math.round(pctVal * 10) / 10}%` : '?'
      log(`${force ? '溢出抢救' : '折叠跳过'}（${key.slice(-8) || '?'} 正文 ${pctTxt}）：${reason}`)
    }
    const session = agent && agent.session
    if (!session || typeof session.append !== 'function' || typeof session.deriveEventMessage !== 'function') {
      out.reason = '没有可用会话'; if (force) log(`溢出抢救失败：${out.reason}`); return out
    }
    if (!cfg.enabled) { out.reason = 'enabled=false'; if (force) log(`溢出抢救失败：${out.reason}`); return out }
    const st = stateFor(session.id)
    stats.checks += 1
    const { entries, pct, pctBody, tokens, window: win, plan, gate } = planFor(session, 1, force)
    stats.lastPct = Number.isFinite(pctBody) ? pctBody : stats.lastPct
    stats.lastTotalPct = Number.isFinite(pct) ? pct : stats.lastTotalPct
    // 快到折叠线就把本机摘要先热上（后台跑，不阻塞这一轮；到线时草稿已经在了）
    maybeWarmLocalDraft({ session, entries, pctBody, cfg, log })
    if (gate) { stats.skipped += 1; stats.lastReason = gate; out.reason = gate; logSkip(session.id, gate, pctBody); return out }
    if (!plan.qualified) { stats.skipped += 1; stats.lastReason = plan.reason; out.reason = plan.reason; logSkip(session.id, plan.reason, pctBody); return out }
    // 配对闸：折叠区间必须成对（assistant tool-call + 同 callId 的 tool/result）。
    // 宁可这一轮不折，也绝不把 tool/result 单独折掉，否则下一条请求会被接口整包拒收
    // （2026-11-30 微信会话 INTERNAL_UNKNOWN 事故）。
    const pair = pairCoverage(entries, plan.selected[0].startIdx, plan.selected[plan.selected.length - 1].endIdx)
    if (!pair.ok) { stats.skipped += 1; stats.lastReason = pair.reason; logSkip(session.id, pair.reason, pctBody); out.reason = pair.reason; return out }

    const written = writeFoldArchive({ plan, entries, sessionId: session.id, config: cfg })
    if (!written.ok) {
      stats.errors += 1
      logSkip(session.id, `折叠归档没写成：${written.reason}`, pctBody)
      out.reason = `归档失败：${written.reason}`
      return out
    }
    // 混合卡（2026-12-02 master 定）：先同步抽一次因果对，写边和卡片共用，不重复抽。
    let cardPairs = []
    let cardReasons = []
    if (cfg.causalTags !== false) {
      try {
        const from = plan.selected[0].startIdx
        const to = plan.selected[plan.selected.length - 1].endIdx
        const picked = []
        for (let i = from; i <= to; i += 1) {
          const row = entries[i]
          if (!row) continue
          const msg = row.message ?? row.msg ?? row
          picked.push({ seq: Number(row.seq), text: typeof msg === 'string' ? msg : '', content: msg && typeof msg === 'object' ? msg.content : undefined })
        }
        cardPairs = extractCausalPairs(picked, { maxPairs: 8 })
        // 顺手抽「为什么」：带因为/所以/决定/权衡这些词的句子，比纯因果链更能还原理由
        const REASON_RE = /(因为|所以|决定|权衡|考虑|不然|否则|与其|宁可|原因)/
        const reasons = []
        for (const p of picked) {
          const texts = []
          if (typeof p.text === 'string' && p.text) texts.push(p.text)
          if (Array.isArray(p.content)) for (const b of p.content) if (b && typeof b.text === 'string') texts.push(b.text)
          for (const t of texts) {
            for (const sent of String(t).split(/[。！？\n]/)) {
              const s = sent.trim().replace(/\s+/g, ' ')
              if (s.length < 8 || s.length > 120) continue
              if (!REASON_RE.test(s)) continue
              if (reasons.includes(s)) continue
              reasons.push(s)
              if (reasons.length >= 4) break
            }
            if (reasons.length >= 4) break
          }
          if (reasons.length >= 4) break
        }
        cardReasons = reasons
      } catch (error) {
        log(`因果抽取失败（不影响归档和卡片）：${error?.message || error}`)
      }
    }
    // 报一条事件给联想插件；因/果/标签由它的规则表决定（这里只说「发生了什么」）。
    // 再把被剔除的消息过一遍本地因果规则，抽到的「因→果」直接落成边（2026-11-30 master 定）。
    void (async () => {
      try {
        const clientUrl = causalClientUrl()
        if (!clientUrl) throw new Error('找不到 causal-client.mjs（候选路径都不存在）')
        const { recordEvent, recordEdge } = await import(clientUrl)
        const n = plan.selected.length
        const range = `${plan.selected[0].seqStart}..${plan.selected[plan.selected.length - 1].seqEnd}`
        await recordEvent({ kind: 'slim.archive', title: `剔除归档 ${n} 组（seq ${range}）`, source: `slim-context:${session.id || ''}` })
        if (cfg.causalTags !== false) {
          try {
            const pairs = cardPairs
            for (const p of pairs) {
              await recordEdge({
                cause: p.cause,
                effect: p.effect,
                tags: [...p.tags, 'slim.archive'],
                source: `slim-context:${session.id || ''}#${written.file || ''}#seq${p.seq}`,
              })
            }
            stats.causalEdges = Number(stats.causalEdges || 0) + pairs.length
            if (pairs.length > 0) log(`因果标签：抽出 ${pairs.length} 条边（seq ${range}）`)
          } catch (error) {
            log(`因果标签抽取失败（不影响归档）：${error?.message || error}`)
          }
        }
      } catch (error) {
        // 别静默：之前这里吞掉异常，导致因果标签一条没写还查不出来（2026-11-30 修）
        log(`因果边库没接上（不影响归档）：${error?.message || error}`)
      }
    })()
    // jit 预热草稿（2026-12-05 master 定）：到线时优先把预热好的四节检查点放进卡片；
    // 先核对水位：草稿必须覆盖到要被折叠的最后一条，否则算旧了，不用。
    let modelDraft = ''
    try {
      const d = readDraft(cfg.archiveDir || config.archiveDir || '', session.id)
      const lastSeq = Number(last.seqEnd) || 0
      if (d?.text && (Number(d.watermark) || 0) >= lastSeq) {
        modelDraft = d.text
      } else if (d?.text) {
        log(`jit 草稿水位不够（${Number(d.watermark) || 0} < ${lastSeq}），这轮不用草稿`)
      }
    } catch { /* 没草稿就按规则卡片走 */ }
    // 本机模型摘要不在这里现算：run() 是同步的，等模型会把 pre-step 卡住。
    // 摘要靠「预热」——快到折叠线时后台调一次，写好存成草稿，到线时上面那段直接取（2026-12-13）。
    if (!modelDraft && cfg.allowModelSummary) {
      log('这轮没草稿，用规则卡片；本机摘要会在下次到线前预热')
    }
    const cardText = renderCard({ plan, file: written.file, rawFile: written.rawFile, config: cfg, causalPairs: cardPairs, cardReasons, modelDraft })
    const card = makePlaceholderMessage(cardText)
    const first = plan.selected[0]
    const last = plan.selected[plan.selected.length - 1]
    // sourceEventSeqs 必须覆盖被影子掉的全部 surface 节点（不只是 readSurface 看得见的那些：
    // 有些节点 deriveEventMessage 抛错会被跳过，但 surface 里还在）。
    const nodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes].map(Number) : []
    const i0 = nodes.indexOf(Number(first.seqStart))
    const i1 = nodes.indexOf(Number(last.seqEnd))
    const seqs = i0 >= 0 && i1 >= i0
      ? nodes.slice(i0, i1 + 1).map(Number)
      : (() => { const out = []; for (let i = first.startIdx; i <= last.endIdx; i++) out.push(Number(entries[i].seq)); return out })()
    const surfaceOp = { op: 'replace', startSeq: first.seqStart, endSeq: last.seqEnd }
    let queued = true
    if (appender && typeof appender.append === 'function') {
      queued = !appender.append(session, 'developer/message', { message: card }, { surfaceOp, sourceEventSeqs: seqs })
    } else {
      try {
        session.append('developer/message', { message: card }, { surfaceOp, sourceEventSeqs: seqs })
        queued = false
      } catch (error) {
        stats.errors += 1
        log(`折叠卡片写入失败：${error?.message || error}`)
        out.reason = String(error?.message || error)
        return out
      }
    }
    st.foldedSeq = last.seqEnd
    st.folds += 1
    st.lastAt = Date.now()
    stats.folded += 1
    stats.rounds += plan.selected.length
    stats.chars += plan.freedChars
    stats.cards += 1
    stats.lastAfterPct = plan.estimatedAfterPct
    stats.lastFile = written.file

    // 2026-12-05 master 定（校准接折叠）：折叠也记精度账本——下一轮 trim 的 settle 拿真实占用对账；
    // 估省用 trim 同一份校准倍数校正，两边口径一致（之前 accuracy 只有 trim 在用）。
    try {
      const dirAcc = cfg.archiveDir || config.archiveDir || ''
      if (dirAcc) {
        const calib = calibration(dirAcc, session.id)
        const factor = Number(calib.factor) > 0 ? Number(calib.factor) : 1
        const perTok = Number(plan.charsPerToken) > 0 ? Number(plan.charsPerToken) : 2
        const freed = Number(plan.freedChars) || 0
        const savedPctRaw = tokens > 0 ? (freed / perTok) / tokens * 100 : 0
        const savedPct = savedPctRaw * factor
        recordEstimate(dirAcc, {
          session: session.id,
          beforePct: pctBody,
          estAfterPct: Math.max(0, Math.round((Number(pctBody) - savedPct) * 10) / 10),
          estAfterRaw: Math.max(0, Math.round((Number(pctBody) - savedPctRaw) * 10) / 10),
          savedPctRaw: Math.round(savedPctRaw * 10) / 10,
          savedChars: freed,
          window: Number(win) || 0,
          pruned: plan.selected.length,
          factor,
        })
      }
    } catch { /* 账本坏了不影响折叠 */ }

    // shared/折叠.md 节点：复用 folds.appendFoldNode，不另造一套
    if (appendFold && typeof appendFold === 'function') {
      try {
        appendFold({
          workspace: deps.workspace || '',
          sessionId: String(session.id || ''),
          nodeText: buildFoldNodeText({ plan, file: written.file, sessionId: session.id }),
          at: Date.now(),
          config: cfg,
          logFile,
        })
      } catch (error) { log(`写折叠节点失败：${error?.message || error}`) }
    }

    const line = `[slim-context] 折掉旧边 ${plan.selected.length} 轮（第 ${first.index}–${last.index} 轮，seq ${first.seqStart}–${last.seqEnd}）`
      + `，释放约 ${plan.freedChars} 字，正文 ${pctBody}% → ${plan.estimatedAfterPct}%（总 ${pct}%）`
      + (queued ? '，卡片排队等 step/start 补写' : '，卡片已落盘')
      + ` · 会话 ${String(session.id ?? '').slice(-8)}`
    log(line)
    if (config.notify) ctx.logger?.info?.(line)
    audit(config, {
      sessionId: session.id,
      stage: 'fold',
      action: 'fold',
      reason: `正文 ${pctBody}% 到线`,
      before: Math.round(pctBody),
      after: Math.round(plan.estimatedAfterPct),
      count: plan.selected.length,
      extra: { freedChars: plan.freedChars, queued: Boolean(queued) },
    })
    return { folded: true, rounds: plan.selected.length, file: written.file, queued, reason: '' }
  }

  try {
    ctx.on('agent/pre-step', async (payload, next) => {
      try {
        if (!config.onlyOnTurnStart || payload?.step === 1) run(payload?.agent)
      } catch (error) {
        stats.errors += 1
        try { log(`折叠失败（不影响这一轮）：${error?.message || error}`) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/fold-rounds.mjs", e) }
      }
      return next()
    })
  } catch (error) {
    log(`挂不上 agent/pre-step，折叠停用：${error?.message || error}`)
  }

  return { cfg, stats, run, planFor, stateFor, force: (agent) => run(agent, { force: true }) }
}

/** 自检：折叠归档目录里最近一份文档、轮次数、文件数。只读、不抛。 */
export function healthFoldRounds({ config = {}, now = Date.now() } = {}) {
  const out = { ok: false, dir: '', files: 0, latest: '', latestAt: '', rounds: 0, note: '' }
  try {
    const cfg = normalizeFoldRounds(config)
    const base = cfg.archiveDir || config.archiveDir || ''
    out.dir = base ? path.join(base, cfg.foldArchiveSubdir) : ''
    if (!out.dir || !fs.existsSync(out.dir)) {
      out.note = '还没有折叠归档（目录不存在）'
      out.ok = true
      return out
    }
    const files = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.md$/i.test(entry.name) && !/\.raw\.md$/i.test(entry.name)) files.push(full)
      }
    }
    walk(out.dir)
    out.files = files.length
    if (files.length === 0) { out.ok = true; return out }
    files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    out.latest = files[0]
    out.latestAt = new Date(fs.statSync(files[0]).mtimeMs).toISOString()
    try {
      const text = fs.readFileSync(files[0], 'utf8')
      const m = text.match(/覆盖轮次：第 \d+–\d+ 轮（共 (\d+) 轮/)
      out.rounds = m ? Number(m[1]) : 0
    } catch { /* 读不到就 0 */ }
    out.ok = true
    return out
  } catch (error) {
    out.note = String(error?.message || error)
    return out
  }
}

export const _internals = { detailSentences, firstText, allText, pairCoverage, DECISION_WORDS, TODO_WORDS, ERROR_WORDS, TECH_RE, PLUGIN_SOURCE_KIND, makePlaceholderMessage, readSurface }
