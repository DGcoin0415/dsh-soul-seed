// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · 纯裁剪规划（不依赖 DSH，selftest 可直接跑）
 *
 * 输入是「派生消息数组」（role/content/source 跟 dsh-llm 的 Message 一致），
 * 输出是「留哪些、扔哪些、每一段被扔的连续区间」。真正的落盘/改 surface 在 index.js。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { skeletonize, looksLikeSource } from './skeleton.mjs'

export const DEFAULTS = {
  enabled: true,
  /**
   * 裁剪模式。默认就是「无上限」：
   *   off        —— 一刀不裁，历史原样给模型看
   *   emergency  —— 只有真实占用到 pressureStartPct 才兜底，
   *                 兜底只压缩最老的工具输出（tool/result 原地改小），
   *                 永不丢真人对话、永不丢注入块（2026-11-28 master 定）
   *   turns      —— 老的固定预算模式（recentTurns + maxChars），默认关，只在显式开启时用
   */
  mode: 'emergency',
  pressureStartPct: 70,     // 起裁线：真实占用 ≥ 70% 才动手（2026-11-28 21:11 master 定）
  pressureTargetPct: 45,    // 一次压到 45% 左右就停；低于 45% 后不反复压（迟滞在 trim.mjs）
  hugeToolChars: 20000,     // 单条工具输出超过这个字数：即使不在最老位置，也优先摘要化
  dedupeTools: true,        // 同一文件反复 read/grep 的重复输出：只留最新一份，老的先压
  digestChars: 200,         // 兜底压缩后每条工具输出留多少字
  /**
   * 分类无损压缩（2026-12-03 master 定）：工具输出先认类型再压——
   *   回执（短 + 成功词）只留前两行；报错只留头 3 行 + 错误行 + 尾 2 行；
   *   日志留头尾各若干行。三类合计能多压一倍，且信息不丢（原文都在归档里）。
   * 关掉就退回一刀切「留前 digestChars 字」。
   */
  classifyPrune: true,
  // —— 保留规则（每条可单独关）——
  keepSystem: true,        // system 提示词全留
  keepRecentTurns: true,   // 保留最近 K 轮完整对话（mode=turns 的硬保底）
  recentTurns: 8,
  maxChars: 0,             // 默认 0 = 关。仅 mode=turns 时是「留着的正文字数上限」
  keepLastTool: true,      // 保留最近一次工具调用 + 结果（成对）
  keepCurrentUser: true,   // 当前这一轮的 user 消息不留掉
  // —— 附加规则 ——
  maxMessages: 0,          // >0 时再按「最多 N 条」硬砍一刀；0 = 关
  toolDigest: true,        // 被裁的工具输出留一行摘要（工具名 + 前 80 字 + 字数）
  placeholder: true,       // 裁剪位置插一句索引式占位
  archive: true,           // 被裁掉的原消息写 jsonl
  notify: true,            // 裁剪时打一行日志
  archiveDir: path.join(os.homedir(), '.dsh', 'slim-context'),
  onlyOnTurnStart: true,   // 只在每轮第一步裁（工具循环中途不动）
  dryRun: false,
  // —— 稳定前缀模板（2026-11-28 21:13 master 定）——
  stablePrefixTemplate: true,  // 压缩只动模板之后的对话区；占位文案确定性（不带时间戳/随机 id）
  prefixTemplateMaxChars: 12000, // 模板最多算多少字符，超了只取前段
  // —— 旧系统提示副本（2026-12-04 master 定）——
  // DSH 的 systemPromptUpdate=in-history：系统提示一有变化就追加一条 system/message 进历史，
  // 一轮一份（本机 ~2.5 万字 ≈ 1.2 万 token），不收拾会一路涨到超窗。
  // 这里每轮把旧的副本换成一行指针，只留最新 systemCopyKeep 条。
  systemCopyPrune: true,
  systemCopyKeep: 1,
  // 一次最多收几条：老会话攒了几百份时别一口气全换（一次 pre-step 写上百个 surface 太重），
  // 每轮收一批，几轮就追平；新会话每轮只多 1~2 份，一两次就收干净。
  systemCopyPruneMax: 12,
  // 攒批门槛（2026-12-05 master 定：跟别的裁剪一样，攒一波大的再裁）：
  // 旧副本攒够 minBatch 条、或累计能省 minChars 字才动手；都不够就再攒一轮。
  // 以前只要多出 1 份（2.5 万字）就每轮收一次，前缀每轮断一次，命中率被拖垮。
  systemCopyMinBatch: 3,
  systemCopyMinChars: 30000,
  // 占用到这个百分比才收旧副本（2026-12-05 master 定：快满了才裁，平时让副本攒着）
  systemCopyTriggerPct: 70,
  // 占用到这个百分比就别攒了，有多少收多少（都要爆了还攒什么）
  systemCopyUrgentPct: 80,
  // —— 压不动时的重试（2026-12-04 master 定）——
  // 压完没落回起裁线，别一直每轮都压（每压一次动前缀、缓存全废、费钱），
  // 允许连续重试 retryLimit 次；还压不动就停手，等占用再涨 retryResetDelta 个点再给一轮。
  retryLimit: 3,
  retryResetDelta: 10,
  // —— 压前算账（2026-12-04 master 定；08:05 放宽）——
  // 压一刀会把「第一个被压位置」往后的历史前缀作废，下一发要按全价重算。
  // 省下的字数不够赔重算的 paybackRounds 倍就先不压；占用过了硬顶就无视成本照压。
  // 2026-12-04 08:05 master 定「放宽点，省得压不了」：回本期 3→10。
  // 2026-12-05 master 定：硬顶 75→70——75% 窗口 + 25.6 万回复预留正好顶到 1 兆，
  // 涨一点就超窗（08:38 那次请求 1052001 > 1048576），提前 5 个点动手。
  costGate: true,
  costGatePaybackRounds: 10,
  // 2026-12-05：压前算账改用钱——缓存命中价相对全价的比例（DeepSeek 约 25%）
  cachePriceRatio: 0.25,
  costGateForcePct: 70,
  // 被迫压时（过了 costGateForcePct=70）压到位：目标跟 pressureTargetPct 一致（45%），
  // 但依旧从靠后的工具输出开始挑（前缀缓存从第一个被压位置往后全作废，越靠后损失越小）。
  // 12-05 修：原来只小压 1 个点（74%），08:38 证明压了还是超窗，到线就得腾够。
  forceTrimTargetPct: 45,
  forcePreferLatest: true,
}

/** 占位节点来源标记：用来认得「这是咱自己插的」，别把它再裁一次 */
export const PLUGIN_SOURCE_KIND = 'slim-context'

export function isPlaceholder(message) {
  return !!message && message.role === 'developer'
    && message.source && message.source.kind === PLUGIN_SOURCE_KIND
}

function hasToolCall(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return content.some(block => block && (block.type === 'tool-call' || block.type === 'tool_call'))
}

/**
 * 把一条消息归到某一类，规则就是按类开关的。
 * @returns {'system'|'injected'|'placeholder'|'user'|'assistant'|'assistant-tool'|'tool'|'other'}
 */
export function classify(message) {
  if (!message || typeof message !== 'object') return 'other'
  const role = message.role
  if (role === 'system') return 'system'
  if (role === 'developer') return isPlaceholder(message) ? 'placeholder' : 'injected'
  if (role === 'tool') return 'tool'
  if (role === 'assistant') return hasToolCall(message) ? 'assistant-tool' : 'assistant'
  if (role === 'user') {
    const kind = message.source && message.source.kind
    // 真·人说的话来源是 'user'；注入块（根页/规矩/记忆）带别的来源
    return kind === 'user' ? 'user' : 'injected'
  }
  return 'other'
}

/** 文件名：dropped-YYYYMMDD.jsonl（本地时区） */
export function dropFileName(dir, date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return path.join(dir, `dropped-${y}${m}${d}.jsonl`)
}

/** 消息正文有多少字（文本块 + 工具参数，够用来判字数预算） */
export function messageChars(message) {
  let chars = 0
  const content = Array.isArray(message?.content) ? message.content : []
  for (const block of content) {
    if (!block) continue
    if (typeof block.text === 'string') chars += block.text.length
    else if (typeof block.arguments === 'string') chars += block.arguments.length
    else if (typeof block.content === 'string') chars += block.content.length
  }
  return chars
}

const FLAT = /\s+/g

/** 取第一条文本，压成一行，截到 max 字以内 */
function flatText(message, max) {
  const content = Array.isArray(message?.content) ? message.content : []
  for (const block of content) {
    if (block && typeof block.text === 'string' && block.text.trim() !== '') {
      const flat = block.text.replace(FLAT, ' ').trim()
      return flat.length > max ? flat.slice(0, max) + '…' : flat
    }
  }
  return ''
}

/**
 * 索引式占位：裁了几条、都是些什么角色、最早最晚各一句。
 * 例：已裁 10 条：用户 5 / 助手 3 / 工具 2，最早「…」 最晚「…」；原文 dropped-20261128.jsonl
 */
export function buildPlaceholder(droppedMessages, fileName) {
  const list = Array.isArray(droppedMessages) ? droppedMessages : []
  let user = 0
  let assistant = 0
  let tool = 0
  let other = 0
  for (const message of list) {
    const kind = classify(message)
    if (kind === 'user') user++
    else if (kind === 'assistant' || kind === 'assistant-tool') assistant++
    else if (kind === 'tool') tool++
    else other++
  }
  const parts = []
  if (user > 0) parts.push(`用户 ${user}`)
  if (assistant > 0) parts.push(`助手 ${assistant}`)
  if (tool > 0) parts.push(`工具 ${tool}`)
  if (other > 0) parts.push(`其他 ${other}`)
  const first = list.length > 0 ? flatText(list[0], 20) : ''
  const last = list.length > 0 ? flatText(list[list.length - 1], 20) : ''
  const ends = [first ? `最早「${first}」` : '', last ? `最晚「${last}」` : ''].filter(Boolean).join(' ')
  // 不带日期文件名：同一段内容压两次，占位字节必须一致（2026-11-28 21:13 master 定）
  const file = fileName ? '；原文在归档（dropped-*.jsonl）' : ''
  return `[压缩摘要·不是用户原话] 已裁 ${list.length} 条：${parts.join(' / ')}${ends ? '，' + ends : ''}${file}`
}

/**
 * 被裁掉的工具输出不整条丢：留一行「工具名 → 前 80 字（共 N 字，原文在归档）」。
 * 不调模型。
 */
export function buildToolDigest(droppedMessages, limit = 20) {
  const list = Array.isArray(droppedMessages) ? droppedMessages : []
  const lines = []
  for (const message of list) {
    if (classify(message) !== 'tool') continue
    const name = (message.source && (message.source.toolName || message.source.tool)) || 'tool'
    const chars = messageChars(message)
    // save-token 压过的输出：摘要里留 id，归档后仍能 save_token_expand 取回原文
    const content = Array.isArray(message?.content) ? message.content : []
    const full = content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
    // 摘要行取「关键行」而不是前 80 字（2026-12-13）：前 80 字常是标题或分隔线，没信息
    const keyHead = full.length >= 600 ? pickKeyLines(full, { maxChars: 240, maxPick: 2 }).split('\n')[0] : ''
    const head = keyHead || flatText(message, 80)
    const notice = saveTokenNotices(full)[0] || ''
    const id = (notice.match(/^\[save-token #([^\s\]]+)/) || [])[1]
    const hint = id ? `，save_token_expand id="${id}" 可取回` : ''
    lines.push(`${name} → ${head ? '「' + head + '」' : '（无文本）'}（共 ${chars} 字，原文在归档${hint}）`)
    if (lines.length >= limit) break
  }
  return lines
}

/**
 * 算一遍裁剪方案。
 * @param {Array<object>} messages 派生消息（跟 model 看到的一样）
 * @param {object} options 覆盖 DEFAULTS 的配置
 * @returns {{total:number, keptCount:number, droppedCount:number, keep:boolean[], kinds:string[],
 *            reasons:string[], runs:Array<{start:number,end:number,count:number}>}}
 */
export function planTrim(messages, options = {}) {
  const cfg = { ...DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const n = list.length
  const kinds = list.map(classify)
  const keep = new Array(n).fill(false)
  const reasons = new Array(n).fill('')

  // mode=off / emergency 都不走「固定轮数+字数」这一套：
  //   off       —— 全留，一刀不裁
  //   emergency —— 由 planToolPrune 只压缩最老的工具输出，planTrim 一架不砍
  // 只有显式 mode='turns' 才启用老的固定预算逻辑。
  if (cfg.mode !== 'turns') {
    keep.fill(true)
    for (let i = 0; i < n; i++) reasons[i] = 'unlimited'
    let chars = 0
    for (let i = 0; i < n; i++) {
      if (kinds[i] !== 'system' && kinds[i] !== 'injected' && kinds[i] !== 'placeholder') chars += messageChars(list[i])
    }
    return {
      total: n,
      keptCount: n,
      droppedCount: 0,
      keep,
      kinds,
      reasons,
      runs: [],
      boundary: 0,
      lastUser: -1,
      hardFloor: 0,
      keptChars: chars,
      mode: cfg.mode,
    }
  }

  const keepIndex = (i, why) => {
    if (i < 0 || i >= n) return
    if (!keep[i]) reasons[i] = why
    keep[i] = true
  }

  // 规则 1：system / 注入块 / 上次插的占位
  if (cfg.keepSystem) {
    for (let i = 0; i < n; i++) {
      if (kinds[i] === 'system') keepIndex(i, 'system')
      else if (kinds[i] === 'injected') keepIndex(i, 'injected')
      else if (kinds[i] === 'placeholder') keepIndex(i, 'placeholder')
    }
  } else {
    // 关掉 keepSystem 也要保住占位，否则会把自己插的说明再裁一遍
    for (let i = 0; i < n; i++) if (kinds[i] === 'placeholder') keepIndex(i, 'placeholder')
  }

  // 规则 2：最近 K 轮。一轮的边界按「真·user 消息」算。
  // 这段是**硬保底**：后面任何规则（maxMessages / maxChars）都不许越过 boundary 往前砍。
  const userIdx = []
  for (let i = 0; i < n; i++) if (kinds[i] === 'user') userIdx.push(i)
  const K = Math.max(1, Number(cfg.recentTurns) || 1)
  let boundary = n
  const hardFloor = cfg.keepRecentTurns && userIdx.length > 0
    ? (userIdx.length > K ? userIdx[userIdx.length - K] : userIdx[0])
    : n
  if (hardFloor < n) {
    boundary = hardFloor
    for (let i = boundary; i < n; i++) keepIndex(i, 'recent-turns')
  }

  // 规则 3：最近一次工具调用 + 结果，成对保留
  const toolPair = new Set()
  if (cfg.keepLastTool) {
    let callIdx = -1
    for (let i = n - 1; i >= 0; i--) if (kinds[i] === 'assistant-tool') { callIdx = i; break }
    if (callIdx >= 0) {
      toolPair.add(callIdx)
      keepIndex(callIdx, 'last-tool')
      for (let j = callIdx + 1; j < n; j++) {
        if (kinds[j] !== 'tool') break
        toolPair.add(j)
        keepIndex(j, 'last-tool')
      }
    }
  }

  // 规则 4：当前这一轮（最后一条真 user 起到末尾整段）都别裁
  let lastUser = -1
  if (cfg.keepCurrentUser && userIdx.length > 0) {
    lastUser = userIdx[userIdx.length - 1]
    for (let i = lastUser; i < n; i++) keepIndex(i, 'current-turn')
  }

  // 规则 4b：有预算（maxChars / maxMessages）时，先把历史整段留上，
  // 再交给规则 5/6 从最老的轮往前砍——硬保底轮（最近 recentTurns 轮）永不让位。
  // 没有预算时才是老的「只留最近 K 轮」语义。
  const hasBudget = (Number(cfg.maxChars) || 0) > 0 || (Number(cfg.maxMessages) || 0) > 0
  if (hasBudget && userIdx.length > 0) {
    for (let i = userIdx[0]; i < n; i++) keepIndex(i, 'budget-candidate')
  }

  // 规则 5：可选硬上限 maxMessages（「只留最近 N 条」那种粗暴版，默认关）
  // 只数「可裁的」消息；system/注入/占位/当前轮/最近工具对/硬保底轮额外保留、不占额度
  const maxMessages = Number(cfg.maxMessages) || 0
  const inFloor = i => i >= hardFloor
  if (maxMessages > 0 && n > 0) {
    const always = i => kinds[i] === 'system' || kinds[i] === 'injected' || kinds[i] === 'placeholder'
    const pinned = i => toolPair.has(i) || (lastUser >= 0 && i >= lastUser) || inFloor(i)
    let keptDroppable = 0
    for (let i = 0; i < n; i++) if (keep[i] && !always(i)) keptDroppable++
    for (let i = 0; i < n && keptDroppable > maxMessages; i++) {
      if (!keep[i] || always(i) || pinned(i)) continue
      keep[i] = false
      reasons[i] = ''
      keptDroppable--
    }
  }

  // 规则 6：字数上限（跟轮数一起判；超了从最老的「整轮」往前砍，不砍当前轮/工具对/硬保底轮）
  const alwaysIdx = i => kinds[i] === 'system' || kinds[i] === 'injected' || kinds[i] === 'placeholder'
  const pinnedIdx = i => toolPair.has(i) || (lastUser >= 0 && i >= lastUser) || inFloor(i)
  const keptCharsOf = () => {
    let chars = 0
    for (let i = 0; i < n; i++) if (keep[i] && !alwaysIdx(i)) chars += messageChars(list[i])
    return chars
  }
  const maxChars = Number(cfg.maxChars) || 0
  if (maxChars > 0 && n > 0) {
    let guard = 0
    while (keptCharsOf() > maxChars && guard++ < n + 1) {
      let turnStart = -1
      for (let i = 0; i < n; i++) {
        if (kinds[i] !== 'user' || !keep[i]) continue
        let end = n - 1
        for (let j = i + 1; j < n; j++) if (kinds[j] === 'user') { end = j - 1; break }
        let blocked = false
        for (let k = i; k <= end; k++) if (keep[k] && pinnedIdx(k)) { blocked = true; break }
        if (blocked) continue
        turnStart = i
        break
      }
      if (turnStart < 0) break
      let end = n - 1
      for (let j = turnStart + 1; j < n; j++) if (kinds[j] === 'user') { end = j - 1; break }
      for (let k = turnStart; k <= end; k++) {
        if (keep[k] && !alwaysIdx(k)) {
          keep[k] = false
          reasons[k] = ''
        }
      }
    }
  }

  const runs = []
  let start = -1
  for (let i = 0; i <= n; i++) {
    const dropped = i < n && !keep[i]
    if (dropped && start < 0) start = i
    if (!dropped && start >= 0) {
      runs.push({ start, end: i - 1, count: i - start })
      start = -1
    }
  }

  let keptCount = 0
  for (let i = 0; i < n; i++) if (keep[i]) keptCount++

  return {
    total: n,
    keptCount,
    droppedCount: n - keptCount,
    keep,
    kinds,
    reasons,
    runs,
    boundary,
    lastUser,
    hardFloor,
    mode: cfg.mode,
    keptChars: (() => {
      let chars = 0
      for (let i = 0; i < n; i++) if (keep[i] && !alwaysIdx(i)) chars += messageChars(list[i])
      return chars
    })(),
  }
}

/* ==========================================================================
 * 兜底（emergency）：只压缩最老的工具输出，一条消息都不删
 *
 * 为什么不是「砍轮」：DSH 的上下文里一轮工具输出动辄几万字，砍轮会把真人对话一起带走，
 * 上下文一下子短到没法接着干（2026-11-28 事故就是这么来的）。所以兜底只做一件事：
 * 把最老的 tool/result 原地改小（留前 N 字 + 一行说明），角色/工具名/callId 全不变，
 * 不会出现「有 tool-call 没 tool-result」的孤儿，模型也能看懂这里被压过。
 * ======================================================================== */

export const PRUNE_MARKER = (droppedChars, keepChars) =>
  `\n…[已兜底压缩：这条工具输出原有 ${droppedChars + keepChars} 字，保留头 ${Math.floor(keepChars * 0.65)} 字 + 尾 ${keepChars - Math.floor(keepChars * 0.65)} 字；`
  + `原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]`

/**
 * 捞 save-token 插件挂在工具输出末尾的展开标记（`[save-token #id ...]`）。
 * 那条标记是「怎么把原文调回来」的唯一线索，兜底压缩只留前 N 字时会被切掉，
 * 所以单独取出来接在压缩说明后面（2026-11-29 master 定：两套压缩各管一层，别互相弄丢线索）。
 */
export function saveTokenNotices(text) {
  if (typeof text !== 'string' || text === '') return []
  const found = text.match(/\[save-token #[^\]\n]{0,400}\]/g)
  return Array.isArray(found) ? found : []
}

/** 把一条工具结果原地改小；不够大就不动（返回 null） */
/* ==== 分类无损压缩（2026-12-03 master 定）=================================
 * 背景：实测一轮上下文里工具结果占七成，其中回执/日志/报错三类合计六成，
 * 这三类有「留头留尾 / 只留错误行」的语义无损压法，比一刀切留 200 字多压一倍。
 * 分类顺序：回执 → 报错 → 源码 → 日志 → 通用（前四类走专用压法，压不动再退回老路）。
 * ========================================================================= */

const RECEIPT_RE = /(已保存|已写入|保存成功|组装完成|完成|跑完|成功|saved|written|exit code 0|exit 0|\bok\b|\bdone\b|success)/i
const ERROR_RE = /(error|exception|failed|failure|traceback|错误|异常|失败|报错|panic|fatal|ENOENT|EPERM)/i

/** 给工具输出分个类；认得出来才有专用压法，认不出走通用截断。 */
export function classifyToolOutput(text) {
  const s = typeof text === 'string' ? text : ''
  if (!s.trim()) return 'empty'
  const lines = s.split('\n')
  const hasErr = ERROR_RE.test(s)
  if (!hasErr && lines.length <= 10 && RECEIPT_RE.test(s)) return 'receipt'
  if (hasErr) return 'error'
  if (s.length >= 3000 && looksLikeSource(s)) return 'source'
  if (lines.length >= 10) return 'log'
  return 'plain'
}

/**
 * DSPC 粗粒度（2026-12-10 借 arXiv 2509.13723 的第一阶段：TF-IDF 句子过滤）：
 * 中段不整段扔，按「稀有词密度 × 长度」挑信息量最高的几行留下。
 * 报错行加权——它们通常才是真正要看的那几行。
 * 纯本地规则，不调模型、不花钱。
 */
function tokensOfLine(s) {
  const text = String(s).toLowerCase()
  const out = new Set()
  for (const w of text.match(/[a-z0-9_./-]{3,}/g) || []) out.add(w)
  const han = text.replace(/[^\u4e00-\u9fa5]+/g, '')
  for (let i = 0; i < han.length - 1; i++) out.add(han.slice(i, i + 2))
  return out
}

export function tfidfTopLines(lines, maxPick = 6, maxChars = 300) {
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line || !line.trim()) continue
    const toks = tokensOfLine(line)
    if (!toks.size) continue
    rows.push({ line, toks, at: i })
  }
  if (rows.length <= maxPick) return rows.map((r) => r.line)
  const df = new Map()
  for (const r of rows) for (const t of r.toks) df.set(t, (df.get(t) || 0) + 1)
  const N = rows.length
  const idf = (t) => Math.log(1 + N / (1 + (df.get(t) || 0)))
  for (const r of rows) {
    let sum = 0
    for (const t of r.toks) sum += idf(t)
    let score = (sum / r.toks.size) * Math.log(1 + r.line.length)
    if (ERROR_RE.test(r.line)) score *= 1.5
    r.score = score
  }
  rows.sort((a, b) => b.score - a.score)
  // 只留明显高于中位的行：普通 INFO 行信息量都差不多，留下纯属占字数
  const median = rows.length ? rows[Math.floor(rows.length / 2)].score : 0
  const floorScore = median * 1.2
  const picked = []
  let used = 0
  for (const r of rows) {
    if (picked.length >= maxPick) break
    if (r.score < floorScore) break
    if (used + r.line.length > maxChars) continue
    picked.push(r)
    used += r.line.length
  }
  // 按原顺序输出，读起来不乱
  picked.sort((a, b) => a.at - b.at)
  return picked.map((r) => r.line)
}

/* ==== 关键行摘要（2026-12-13 master 定）=================================
 * 缺口：receipt / error / log 已有专用压法，但「没归类的」（JSON、表格、长列表）
 * 仍走 prunePlainBlocks 的「头 65% + 尾 35%」原样切——切出来的不是摘要，是半截
 * 原文，模型看了也读不出结论。这里补一条：按行打分挑关键行（报错、路径、数字
 * 结论、首尾），按原顺序拼回去。纯本地规则、确定性（同一输入同一输出，保住前缀
 * 缓存）、不调模型、不花钱。
 * ======================================================================= */
const KEY_HINT_RE = /(错误|失败|异常|报错|超时|拒绝|找不到|警告|注意|不匹配|冲突|already exists|denied|cannot|unable|not found|timeout|refused|invalid)/i
const KEY_PATH_RE = /([A-Za-z]:\\|\/(?:[\w.-]+\/)+|\.(?:m?js|ts|json|md|ps1|py|log|png|zst)\b)/
const KEY_RESULT_RE = /(结论|结果|总计|合计|一共|完成|成功|剩余|从.*到|→|=>)/

/**
 * 把一段长文本压成「关键行」摘要。
 * @param {string} text 原文
 * @param {{maxChars?:number,maxPick?:number}} opts
 * @returns {string} 关键行 + 一行说明；原文太短或挑不出来时返回 ''
 */
export function pickKeyLines(text, opts = {}) {
  const s = typeof text === 'string' ? text : ''
  if (!s) return ''
  const maxChars = Math.max(200, Number(opts.maxChars) || 600)
  const maxPick = Math.max(3, Number(opts.maxPick) || 12)
  // 行太少但很长（压缩成一行的 JSON、单行长表格）：先按 }, { ; 。 切成段，再挑
  let raw = s.split('\n')
  if (raw.filter((l) => String(l || '').trim()).length < 6) {
    const segs = []
    for (const l of raw) for (const seg of String(l || '').split(/},{|\},|;|。/)) segs.push(seg)
    raw = segs
  }
  const rows = []
  for (let i = 0; i < raw.length; i++) {
    const t = String(raw[i] || '').trim()
    if (!t) continue
    if (/^[-=_*~#\s]{3,}$/.test(t)) continue // 分隔线
    if (t.length < 4) continue
    let score = 0
    if (ERROR_RE.test(t)) score += 3
    if (KEY_HINT_RE.test(t)) score += 2
    if (KEY_PATH_RE.test(t)) score += 1.5
    if (KEY_RESULT_RE.test(t)) score += 1.2
    if (/\d/.test(t)) score += 0.6
    if (i === 0) score += 1.5
    if (i === raw.length - 1) score += 1
    score += Math.min(1, t.length / 200)
    rows.push({ line: t, score, at: i })
  }
  if (!rows.length) return ''
  // 只有一行/两三行、又切不开（比如一整坨重复字符）：挑不出「关键行」，交回老路
  if (rows.length < 6) return ''
  rows.sort((a, b) => b.score - a.score || a.at - b.at)
  const picked = []
  const seen = new Set()
  let used = 0
  for (const r of rows) {
    if (picked.length >= maxPick) break
    const key = r.line.slice(0, 120)
    if (seen.has(key)) continue
    const add = Math.min(r.line.length, 160)
    if (used + add > maxChars) continue
    seen.add(key)
    picked.push(r)
    used += add
  }
  if (!picked.length) return ''
  picked.sort((a, b) => a.at - b.at)
  const body = picked.map((r) => (r.line.length > 160 ? r.line.slice(0, 160) + '…' : r.line)).join('\n')
  const note = `…[关键行摘要：原文 ${raw.length} 行 / ${s.length} 字，留 ${picked.length} 行；原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]`
  return body + '\n' + note
}

/** 按类压：回执只留头、报错只留错行、日志留头尾（中段按 TF-IDF 挑重点）。压不小就返回 null，交回老路。 */
export function pruneByKind(text, kind, keepChars = 200) {
  const s = typeof text === 'string' ? text : ''
  if (!s) return null
  const lines = s.split('\n')
  const total = s.length
  let kept = ''
  let note = ''
  if (kind === 'receipt') {
    // 回执是「几行短话」；一大坨单行数据（压缩过的 JSON）命中 RECEIPT_RE 也不算回执，
    // 交回去走关键行摘要，否则只留前 2 行等于把数据扔了（2026-12-13）
    if (lines.filter((l) => String(l || '').trim()).length <= 2 && total > 800) return null
    kept = lines.slice(0, 2).join('\n').slice(0, Math.max(120, keepChars))
    note = `…[回执已无损压缩：原文 ${total} 字，只留前 2 行；原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]`
  } else if (kind === 'error') {
    const head = lines.slice(0, 3)
    const tail = lines.slice(-2)
    const errLines = lines.filter((l) => ERROR_RE.test(l)).slice(0, 12)
    const picked = []
    const seen = new Set()
    for (const l of [...head, ...errLines, ...tail]) {
      const k = l.trim()
      if (!k || seen.has(k)) continue
      seen.add(k)
      picked.push(l)
    }
    kept = picked.join('\n').slice(0, Math.max(400, keepChars * 2))
    note = `…[报错已无损压缩：原文 ${lines.length} 行 / ${total} 字，只留头部 3 行 + 错误行 ${errLines.length} 条 + 尾部 2 行；原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]`
  } else if (kind === 'log') {
    const headN = Math.max(4, Math.min(10, Math.floor(keepChars / 50)))
    const tailN = headN
    const head = lines.slice(0, headN)
    const tail = lines.slice(-tailN)
    const mid = lines.slice(headN, Math.max(headN, lines.length - tailN))
    // DSPC 粗粒度：中段按 TF-IDF 挑重点，不是整段省略
    const picked = mid.length > 12 ? tfidfTopLines(mid, 6, Math.max(200, Math.min(keepChars, 300))) : []
    const midPart = picked.length
      ? `\n…[中段 ${mid.length} 行，按重要性留 ${picked.length} 行]…\n${picked.join('\n')}\n…[其余中段省略；原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]…\n`
      : `\n…[日志已无损压缩：原文 ${lines.length} 行 / ${total} 字，中间 ${mid.length} 行省略；原文在归档（要原话用 slim_search 搜 / slim_retrieve 取全文）]…\n`
    kept = head.join('\n') + midPart + tail.join('\n')
  } else {
    return null
  }
  const out = (kept + (note ? '\n' + note : '')).trim()
  if (!out || out.length >= total * 0.92) return null
  return out
}

// 2026-12-07 摘要缓存：同一段工具输出只压一次，按内容哈希命中，落盘 ~/.dsh/im/state/slim-digest-cache.json
const DIGEST_CACHE_FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'slim-digest-cache.json')
const DIGEST_CACHE_MAX = 3000
let digestCache = null
let digestDirty = false
let digestTimer = null
function loadDigestCache() {
  if (digestCache) return
  try { digestCache = JSON.parse(fs.readFileSync(DIGEST_CACHE_FILE, 'utf8')) } catch { digestCache = {} }
}
function saveDigestCacheSoon() {
  digestDirty = true
  if (digestTimer) return
  digestTimer = setTimeout(() => {
    digestTimer = null
    if (!digestDirty) return
    digestDirty = false
    try {
      const keys = Object.keys(digestCache)
      if (keys.length > DIGEST_CACHE_MAX) for (const k of keys.slice(0, keys.length - DIGEST_CACHE_MAX)) delete digestCache[k]
      fs.mkdirSync(path.dirname(DIGEST_CACHE_FILE), { recursive: true })
      fs.writeFileSync(DIGEST_CACHE_FILE, JSON.stringify(digestCache), 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/plan.mjs", e) }
  }, 20000)
  if (digestTimer.unref) digestTimer.unref()
}
export function pruneToolMessage(message, keepChars = 200, opts = {}) {
  try {
    const blocks0 = Array.isArray(message?.content) ? message.content : []
    const joined0 = blocks0.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
    if (joined0.length >= 400) {
      loadDigestCache()
      const key = crypto.createHash('sha1').update(joined0).digest('hex').slice(0, 20) + '|' + keepChars + '|' + (opts.classify === false ? 'p' : 'c')
      if (Object.prototype.hasOwnProperty.call(digestCache, key)) {
        const hit = digestCache[key]
        return hit ? JSON.parse(JSON.stringify(hit)) : null
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/plan.mjs", e) }
  const r = pruneToolMessageCore(message, keepChars, opts)
  try {
    const blocks0 = Array.isArray(message?.content) ? message.content : []
    const joined0 = blocks0.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
    if (joined0.length >= 400) {
      loadDigestCache()
      const key = crypto.createHash('sha1').update(joined0).digest('hex').slice(0, 20) + '|' + keepChars + '|' + (opts.classify === false ? 'p' : 'c')
      digestCache[key] = r || null
      saveDigestCacheSoon()
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/plan.mjs", e) }
  return r
}
function pruneToolMessageCore(message, keepChars = 200, opts = {}) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  let total = 0
  for (const b of blocks) if (b && typeof b.text === 'string') total += b.text.length
  if (total <= keepChars * 2) return null

  // 分类无损压缩（2026-12-03）：回执 / 报错 / 日志优先走专用压法，压不小就退回老路
  const joinedAll = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
  // 入口压缩标记过的条目不再二次压：再压一次会把「原文取回路径」冲掉，原文就找不回来了（2026-12-04）
  if (joinedAll.includes('原文已取回')) return null
  const kind = opts.classify === false ? 'plain' : classifyToolOutput(joinedAll)
  if (kind === 'receipt' || kind === 'error' || kind === 'log') {
    const byKind = pruneByKind(joinedAll, kind, keepChars)
    if (byKind) {
      const before = messageChars({ content: blocks })
      const after = messageChars({ content: [{ type: 'text', text: byKind }] })
      if (after > 0 && after < before) {
        return { content: [{ type: 'text', text: byKind }], charsBefore: before, charsAfter: after, kind }
      }
    }
  }

  // 没归类的（JSON / 表格 / 长列表）：按关键行挑，别原样切头尾（2026-12-13）
  if (opts.classify !== false && total >= 1200) {
    const key = pickKeyLines(joinedAll, { maxChars: Math.max(400, keepChars * 2), maxPick: 12 })
    if (key) {
      const before = messageChars({ content: blocks })
      const after = messageChars({ content: [{ type: 'text', text: key }] })
      if (after > 0 && after < before * 0.92) {
        return { content: [{ type: 'text', text: key }], charsBefore: before, charsAfter: after, kind: 'keylines' }
      }
    }
  }

  // 学 CCI 的 codeSkeleton（2026-12-02）：源码类结果先压成骨架再截头，
  // 同样留 200 字，留下的是 import/签名/报错行，而不是代码中段。
  if (total >= 3000) {
    const joined = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
    if (looksLikeSource(joined)) {
      const sk = skeletonize(joined)
      if (sk && sk.charsAfter < total * 0.85) {
        const replaced = [{ type: 'text', text: sk.text }]
        const cut = prunePlainBlocks(replaced, keepChars)
        if (cut) return { ...cut, skeleton: true, charsBefore: total, charsAfter: cut.charsAfter }
      }
    }
  }
  return prunePlainBlocks(blocks, keepChars)
}

/** 老的截头逻辑（原文照旧，抽出来复用；2026-12-03 改成「留头 + 留尾」） */
function prunePlainBlocks(blocks, keepChars = 200) {
  let total = 0
  for (const b of blocks) if (b && typeof b.text === 'string') total += b.text.length
  if (total <= keepChars * 2) return null

  const joined = blocks.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
  const notices = saveTokenNotices(joined)
  const noticeTail = notices.length > 0 ? '\n' + notices[notices.length - 1] : ''
  // 头 65% + 尾 35%：游戏 world_now / 命令输出这类，「今天做过」「最终结果」常在末尾，
  // 只留头会把关键一段切掉（2026-12-03 定）。
  const headBudget = Math.max(80, Math.floor(keepChars * 0.65))
  const tailBudget = Math.max(60, keepChars - headBudget)
  const head = joined.slice(0, headBudget)
  const tail = joined.slice(-tailBudget)
  const text = head + PRUNE_MARKER(total - keepChars, keepChars) + noticeTail + '\n…[尾部]\n' + tail
  const out = [{ type: 'text', text }]
  for (const b of blocks) if (b && typeof b.text !== 'string') out.push(b)
  const before = messageChars({ content: blocks })
  const after = messageChars({ content: out })
  if (after >= before) return null
  return { content: out, charsBefore: before, charsAfter: after }
}

/**
 * 兜底第一段：挑工具输出压小。优先级（2026-11-28 master 定）：
 *   1. 同一文件反复 read/grep 的重复输出：只留最新一份，老的先压（按 工具名+路径+前 80 字 去重，
 *      不相邻的重复也算同一组）；
 *   2. 单条超过 hugeToolChars（默认 2 万字）的超大工具输出：即使不在最老位置，也优先摘要化；
 *   3. 其余最老的工具输出，从老到新。
 * 永不触碰：注入块 / system / 真人 user / assistant 正文 / 当前轮 / 最近一次工具对。
 *
 * @param {Array<object>} messages
 * @param {object} options
 * @param {number} [options.needChars] 要腾出多少字；0 或不给 = 把所有够大的老工具输出都压
 * @returns {{prune:number[], savedChars:number, planned:number, keepChars:number,
 *            duplicateOld:number, huge:number}}
 */
export function planToolPrune(messages, options = {}) {
  const cfg = { ...DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const n = list.length
  const kinds = list.map(classify)
  const keepChars = Math.max(0, Number(cfg.digestChars) || 0)
  const needChars = Math.max(0, Number(cfg.needChars) || 0)
  const hugeChars = Math.max(1000, Number(cfg.hugeToolChars) || 20000)

  // 当前轮 + 最近一次工具对，不许动
  let lastUser = -1
  for (let i = n - 1; i >= 0; i--) if (kinds[i] === 'user') { lastUser = i; break }
  const pinned = new Set()
  if (cfg.keepLastTool) {
    let callIdx = -1
    for (let i = n - 1; i >= 0; i--) if (kinds[i] === 'assistant-tool') { callIdx = i; break }
    if (callIdx >= 0) {
      pinned.add(callIdx)
      for (let j = callIdx + 1; j < n; j++) {
        if (kinds[j] !== 'tool') break
        pinned.add(j)
      }
    }
  }
  // 2026-12-10 master 定：dsh-tool-cache 说「最近读过、还没变」的文件，工具结果别剪
  const protectedPaths = new Set(
    (Array.isArray(options?.protectedPaths) ? options.protectedPaths : []).map((x) => String(x).toLowerCase()),
  )
  const canPrune = (i) => {
    if (kinds[i] !== 'tool' || pinned.has(i)) return false
    if (lastUser >= 0 && i >= lastUser) return false
    if (protectedPaths.size > 0) {
      const p = callPath.get(String(list[i]?.toolCallId || '') || '')
      if (p && protectedPaths.has(String(p).toLowerCase())) return false
    }
    return true
  }

  // 从 assistant 的 tool-call 参数里拿路径（read/grep 的重复判断要用）
  const callPath = new Map()
  for (const msg of list) {
    if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.content)) continue
    for (const block of msg.content) {
      if (!block || (block.type !== 'tool-call' && block.type !== 'tool_call')) continue
      let args = block.arguments
      try { if (typeof args === 'string') args = JSON.parse(args) } catch { args = null }
      if (args && typeof args === 'object' && block.id) {
        const p = args.path ?? args.file_path ?? args.filePath ?? args.file ?? ''
        callPath.set(String(block.id), String(p || ''))
      }
    }
  }
  const signature = (i) => {
    const m = list[i]
    const name = (m?.source && (m.source.toolName || m.source.tool)) || 'tool'
    const p = callPath.get(String(m?.toolCallId || '')) || ''
    return `${name}|${p}|${flatText(m, 80)}`
  }

  // 全量分组：同一签名只留最新一份，老的都算重复（包括不相邻的）
  const groups = new Map()
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== 'tool') continue
    const sig = signature(i)
    if (!groups.has(sig)) groups.set(sig, [])
    groups.get(sig).push(i)
  }
  const duplicateOld = []
  const huge = []
  const regular = []
  for (let i = 0; i < n; i++) {
    if (!canPrune(i)) continue
    const group = groups.get(signature(i)) || []
    const newest = group.length ? group[group.length - 1] : i
    if (cfg.dedupeTools !== false && group.length > 1 && i !== newest) {
      duplicateOld.push(i)
      continue
    }
    if (messageChars(list[i]) > hugeChars) huge.push(i)
    else regular.push(i)
  }
  duplicateOld.sort((a, b) => a - b)
  huge.sort((a, b) => a - b)
  regular.sort((a, b) => a - b)
  const priority = [...duplicateOld, ...huge, ...regular]

  const prune = []
  let saved = 0
  for (const i of priority) {
    if (needChars > 0 && saved >= needChars) break
    const r = pruneToolMessage(list[i], keepChars, { classify: cfg.classifyPrune !== false })
    if (!r) continue
    prune.push(i)
    saved += r.charsBefore - r.charsAfter
  }

  return {
    prune,
    savedChars: saved,
    planned: prune.length,
    keepChars,
    hitTarget: needChars === 0 || saved >= needChars,
    duplicateOld: duplicateOld.length,
    huge: huge.length,
  }
}

/**
 * 兜底第二段：工具输出压完还不够目标时，才动最老的「整轮对话」。
 * 硬保底：最近 recentTurns（默认 8）轮真人对话永远不选；只从更老的轮里从最老往前挑，
 * 攒够 needChars 就停。system / 注入块 / 占位不在轮里，不会被选。
 *
 * @param {Array<object>} messages
 * @param {object} options
 * @param {number} options.needChars 还要腾多少字
 * @param {number} [options.recentTurns] 硬保底轮数（默认 8）
 * @returns {{runs:Array<{start:number,end:number,count:number}>, turns:number,
 *            droppedMessages:number, savedChars:number, hitTarget:boolean,
 *            floor:number, userTurns:number}}
 */
export function planTurnPrune(messages, options = {}) {
  const cfg = { ...DEFAULTS, ...(options || {}) }
  const list = Array.isArray(messages) ? messages : []
  const kinds = list.map(classify)
  const n = list.length
  const needChars = Math.max(0, Number(cfg.needChars) || 0)
  const K = Math.max(1, Number(cfg.recentTurns) || 8)

  const userIdx = []
  for (let i = 0; i < n; i++) if (kinds[i] === 'user') userIdx.push(i)
  // 最近 K 轮的起点；不足 K 轮就整段都算保底，一个轮也不动
  const floor = cfg.keepRecentTurns !== false && userIdx.length > 0
    ? (userIdx.length > K ? userIdx[userIdx.length - K] : userIdx[0])
    : n

  const turns = []
  for (let u = 0; u < userIdx.length; u++) {
    const start = userIdx[u]
    if (start >= floor) break
    const end = Math.min(u + 1 < userIdx.length ? userIdx[u + 1] - 1 : n - 1, floor - 1)
    if (end < start) continue
    let chars = 0
    for (let i = start; i <= end; i++) {
      const k = kinds[i]
      if (k === 'system' || k === 'injected' || k === 'placeholder') continue
      chars += messageChars(list[i])
    }
    turns.push({ start, end, count: end - start + 1, chars })
  }

  const picked = []
  let saved = 0
  if (needChars > 0) {
    for (const turn of turns) {
      if (saved >= needChars) break
      picked.push(turn)
      saved += turn.chars
    }
  }

  // 选中的轮是最老的连续几轮，合并成连续的 surface 替换区间
  const runs = []
  for (const turn of picked) {
    const last = runs[runs.length - 1]
    if (last && turn.start === last.end + 1) {
      last.end = turn.end
      last.count += turn.count
    } else {
      runs.push({ start: turn.start, end: turn.end, count: turn.count })
    }
  }

  return {
    runs,
    turns: picked.length,
    droppedMessages: picked.reduce((sum, turn) => sum + turn.count, 0),
    savedChars: saved,
    hitTarget: needChars === 0 || saved >= needChars,
    floor,
    userTurns: userIdx.length,
  }
}
