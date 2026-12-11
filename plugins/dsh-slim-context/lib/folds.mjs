// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · folds —— 折叠节点自动写入 + 只读检索
 *
 * 2026-11-29 加：
 *   1. appendFold()：交接写完（压缩时）同一次在 `shared/折叠.md` 追加一条节点：
 *        - [YYYY-MM-DD HH:MM] 会话 <id 前 8 位>｜压缩第 N 次
 *          摘要：<从交接里取一到两条要点拼一句>
 *          关键词：<3-6 个实词>
 *          原文：shared/交接/<会话id>.md；会话日志按关键词搜
 *      按「会话 id + 时间戳」去重；文件不在按现有表头新建；失败只记日志，不影响写交接。
 *   2. searchFolds()：只读检索 折叠.md + 交接/*.md + 历史/*.md，返回 [{file,line,text,score}]。
 *
 * 铁律：全包 try/catch、失败只记日志、配置有缺省值、不新增依赖、不写死绝对路径。
 */
import fs from 'node:fs'
import path from 'node:path'
import { workspacePaths, normalizeCwd, FALLBACK_WORKSPACE } from './workspace.mjs'

/** 折叠节点的配置缺省值（全部给默认，装配层不传也能跑）。 */
export const FOLD_DEFAULTS = {
  foldOnCompress: true,
  foldFile: '',
  foldHandoffDir: '',
  foldHistoryDir: '',
  foldLogFile: '',
  foldMaxSummaryChars: 140,
  foldMinKeywords: 3,
  foldMaxKeywords: 6,
  foldSearchLimit: 20,
  foldSearchMaxFileChars: 400000,
  foldSearchMaxFiles: 400,
}

/** 新文件按现有表头建（跟 shared/折叠.md 的排头一致）。 */
export const FOLD_HEADER = [
  '# 折叠节点（压缩节点索引，2026-11-29 建）',
  '',
  '> 用途：每次压缩/写交接，在这里留一条「节点」——摘要 + 原文在哪，事后照检索能捞回原文。',
  '> 规矩：节点只写「当时定了/做了啥」+ 指针，不抄原文；原文永远留在会话日志、`shared/历史/`、`shared/交接/` 里。',
  '',
  '## 节点记录',
  '',
  '',
].join('\n')

export function normalizeFold(config = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  const num = (value, fallback, min, max) => {
    const n = Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, Math.trunc(n)))
  }
  const str = (value) => (typeof value === 'string' ? value.trim() : '')
  return {
    ...FOLD_DEFAULTS,
    ...cfg,
    foldOnCompress: cfg.foldOnCompress === undefined ? FOLD_DEFAULTS.foldOnCompress : Boolean(cfg.foldOnCompress),
    foldFile: str(cfg.foldFile),
    foldHandoffDir: str(cfg.foldHandoffDir),
    foldHistoryDir: str(cfg.foldHistoryDir),
    foldLogFile: str(cfg.foldLogFile),
    foldMaxSummaryChars: num(cfg.foldMaxSummaryChars, FOLD_DEFAULTS.foldMaxSummaryChars, 20, 600),
    foldMinKeywords: num(cfg.foldMinKeywords, FOLD_DEFAULTS.foldMinKeywords, 0, 12),
    foldMaxKeywords: num(cfg.foldMaxKeywords, FOLD_DEFAULTS.foldMaxKeywords, 1, 12),
    foldSearchLimit: num(cfg.foldSearchLimit, FOLD_DEFAULTS.foldSearchLimit, 1, 200),
    foldSearchMaxFileChars: num(cfg.foldSearchMaxFileChars, FOLD_DEFAULTS.foldSearchMaxFileChars, 2000, 4000000),
    foldSearchMaxFiles: num(cfg.foldSearchMaxFiles, FOLD_DEFAULTS.foldSearchMaxFiles, 1, 5000),
  }
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** 本地时间 YYYY-MM-DD HH:MM（和折叠页现有写法一致）。 */
export function foldStamp(ms = Date.now()) {
  const d = new Date(Number.isFinite(Number(ms)) ? Number(ms) : Date.now())
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 会话 id → 前 8 位短号（节点头里用）。 */
export function shortSessionId(sessionId) {
  const raw = String(sessionId || '').trim().replace(/[^0-9A-Za-z._-]/g, '')
  return (raw || 'unknown').slice(0, 8)
}

/** 路径解析：配置显式给就用配置，否则跟 workspace 走（不写死任何绝对路径）。 */
export function resolveFoldPaths({ workspace = '', config = {} } = {}) {
  const cfg = normalizeFold(config)
  const ws = normalizeCwd(workspace) || normalizeCwd(config && config.workspace) || FALLBACK_WORKSPACE
  const base = workspacePaths(ws)
  return {
    workspace: base.workspace,
    foldFile: cfg.foldFile ? path.resolve(cfg.foldFile) : path.join(base.workspace, 'shared', '折叠.md'),
    handoffDir: cfg.foldHandoffDir ? path.resolve(cfg.foldHandoffDir) : base.handoffDir,
    historyDir: cfg.foldHistoryDir ? path.resolve(cfg.foldHistoryDir) : path.join(base.workspace, 'shared', '历史'),
    logFile: cfg.foldLogFile ? path.resolve(cfg.foldLogFile) : path.join(base.workspace, 'state', 'folds.log'),
  }
}

function appendFoldLog(logFile, text, log) {
  // 先给调用方传进来的 ctx.logger（可选，测试/宿主日志），再写自己的日志文件；两处都失败也不炸
  try { if (typeof log === 'function') log(text) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
  if (!logFile) return
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `${new Date().toISOString()} [folds] ${text}\n`, 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
}

const STOP_WORDS = new Set([
  '这个', '那个', '这些', '那些', '一起', '现在', '已经', '然后', '如果', '因为', '所以', '但是',
  '而且', '还有', '可以', '需要', '没有', '不是', '就是', '一个', '一下', '一样', '什么', '怎么',
  '自己', '我们', '你们', '他们', '这里', '那里', '时候', '东西', '事情', '问题', '方式', '地方',
  '同时', '目前', '之后', '之前', '以后', '以前', '仍然', '还是', '只是', '这样', '那样', '的话',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'have', 'been', 'will',
])

function clip(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`
}

/** 从交接正文里抽一句话摘要：优先「下一步 / 没完的活」的第一条，拼一到两条。 */
export function summarizeHandoff(text, maxChars = 140) {
  try {
    const src = String(text || '')
    if (!src.trim()) return '（交接内容为空）'
    const lines = src.split(/\r?\n/)
    const sections = new Map()
    let current = ''
    for (const rawLine of lines) {
      const line = String(rawLine || '')
      const head = /^#{1,6}\s*(.+?)\s*$/.exec(line)
      if (head) {
        current = head[1]
        if (!sections.has(current)) sections.set(current, [])
        continue
      }
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
      if (bullet && current) {
        const item = bullet[1].replace(/`/g, '').trim()
        if (item && !/^\s*$/.test(item)) sections.get(current).push(item)
        else sections.get(current).push('')
      }
    }
    const pick = (names) => {
      for (const name of names) {
        for (const [key, items] of sections) {
          if (key.includes(name)) {
            const first = items.find((it) => it && it.trim())
            if (first) return first
          }
        }
      }
      return ''
    }
    const next = pick(['下一步', '接着干', '接下来'])
    const open = pick(['没完的活', '没完', '待办'])
    const parts = []
    if (open) parts.push(`没完的：${open}`)
    if (next) parts.push(`下一步：${next}`)
    let summary = parts.join('；')
    if (!summary) {
      // 没小标题就取第一行有内容的（跳过标题 / 引用 / 代码围栏）
      const firstLine = lines
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#') && !l.startsWith('>') && !l.startsWith('```'))
      summary = firstLine || ''
    }
    summary = clip(summary.replace(/^[-*]\s*/, ''), maxChars)
    return summary || '（交接里没抽到要点）'
  } catch (e) {
    return `（摘要抽取失败：${String(e?.message || e)}）`
  }
}

/** 从交接正文抽 3-6 个实词（高频、非停用词、2 字以上）。 */
export function extractKeywords(text, { min = 3, max = 6 } = {}) {
  try {
    const src = String(text || '')
    const counts = new Map()
    const tokens = src.match(/[\u4e00-\u9fa5]{2,6}|[A-Za-z][A-Za-z0-9_.-]{2,20}/g) || []
    for (const token of tokens) {
      const word = token.trim()
      if (!word || STOP_WORDS.has(word.toLowerCase())) continue
      if (/^\d+$/.test(word)) continue
      counts.set(word, (counts.get(word) || 0) + 1)
    }
    const ranked = [...counts.entries()]
      .sort((a, b) => (b[1] - a[1]) || (b[0].length - a[0].length) || a[0].localeCompare(b[0]))
      .map(([word]) => word)
    return ranked.slice(0, max)
  } catch {
    return []
  }
}

/** 拼一条折叠节点（不含结尾换行），格式跟 shared/折叠.md 现有写法一致。 */
export function buildFoldNode({ sessionId = '', handoffText = '', at = Date.now(), seq = 1, sessionFile = '', config = {} } = {}) {
  const cfg = normalizeFold(config)
  const sid = shortSessionId(sessionId)
  const stamp = foldStamp(at)
  const summary = summarizeHandoff(handoffText, cfg.foldMaxSummaryChars)
  const keywords = extractKeywords(handoffText, { min: cfg.foldMinKeywords, max: cfg.foldMaxKeywords })
  const keywordText = keywords.length ? keywords.join(' ') : '（没抽到）'
  const origin = sessionFile
    ? String(sessionFile).replace(/\\/g, '/')
    : `shared/交接/${sid}.md`
  // 小补：把「定了什么」和「下一步」单独揪出来，检索时更好命中（2026-11-29 master 定）
  const pickLine = (re) => {
    for (const raw of String(handoffText || '').split(/\r?\n/)) {
      const line = raw.replace(/^[-*>\s]+/, '').trim()
      if (line && re.test(line)) return clip(line, 90)
    }
    return ''
  }
  const decided = pickLine(/^(决定|定了|确定|改成|实现|加了|做了|写进|补了)/)
  const nextStep = pickLine(/^(下一步|接着|接下来|待办|还剩|没完)/)
  return [
    `- [${stamp}] 会话 ${sid}｜压缩第 ${seq} 次`,
    `  摘要：${summary}`,
    `  关键词：${keywordText}`,
    ...(decided ? [`  定的事：${decided}`] : []),
    ...(nextStep ? [`  下一步：${nextStep}`] : []),
    `  原文：${origin}；会话日志按关键词搜`,
  ].join('\n')
}

function countFoldNodes(text) {
  const m = String(text || '').match(/^- \[[^\]]+\] 会话 [0-9A-Za-z._-]+｜压缩第/gm)
  return m ? m.length : 0
}

/** 同一会话已经写到第几次（取节点头里最大的 N）。 */
function maxFoldSeq(text, sid) {
  let max = 0
  try {
    const re = new RegExp(`会话 ${sid}｜压缩第 (\\d+) 次`, 'g')
    let m
    while ((m = re.exec(String(text || ''))) !== null) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > max) max = n
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
  return max
}

/**
 * 往折叠页追加一条节点。
 * 去重按「会话短号 + 分钟级时间戳」；失败只记日志，返回 { ok:false, reason }，不抛。
 */
export function appendFoldNode({
  workspace,
  sessionId,
  handoffText,
  at,
  sessionFile,
  config,
  logFile,
  log,
  retries = 1,
} = {}) {
  return appendFold({ workspace, sessionId, handoffText, at, sessionFile, config, logFile, log, retries })
}

export function appendFold({
  workspace = '', sessionId = '', handoffText = '', at = Date.now(),
  seq = 0, sessionFile = '', config = {}, logFile = '', log = null, nodeText = '',
} = {}) {
  let paths = null
  try {
    const cfg = normalizeFold(config)
    paths = resolveFoldPaths({ workspace, config })
    const logPath = logFile || paths.logFile
    if (!cfg.foldOnCompress) return { ok: true, appended: false, reason: 'foldOnCompress=false' }
    const sid = shortSessionId(sessionId)
    if (!String(handoffText || '').trim() && !String(nodeText || '').trim()) {
      return { ok: false, reason: '交接正文为空，不写节点', file: paths.foldFile }
    }
    const stamp = foldStamp(at)
    if (!stamp) return { ok: false, reason: '时间戳无效', file: paths.foldFile }

    fs.mkdirSync(path.dirname(paths.foldFile), { recursive: true })
    let existing = ''
    try {
      if (fs.existsSync(paths.foldFile)) existing = fs.readFileSync(paths.foldFile, 'utf8')
    } catch (e) {
      appendFoldLog(logPath, `读折叠页失败，按新建处理：${String(e?.message || e)}`, log)
    }

    const head = `- [${stamp}] 会话 ${sid}｜压缩第 `
    if (existing.includes(head)) {
      return { ok: true, appended: false, reason: '同一会话同一时间戳已写过', file: paths.foldFile }
    }

    const nextSeq = Number(seq) > 0 ? Number(seq) : maxFoldSeq(existing, sid) + 1
    // nodeText 给了就用（折叠轮次用「折叠第 N 次」的头 + 自定义正文），否则走交接摘要那套
    const node = String(nodeText || '').trim()
      ? `- [${stamp}] 会话 ${sid}｜折叠第 ${nextSeq} 次\n${String(nodeText).replace(/\s+$/, '')}`
      : buildFoldNode({ sessionId, handoffText, at, seq: nextSeq, sessionFile, config: cfg })

    if (!existing) {
      fs.writeFileSync(paths.foldFile, FOLD_HEADER.replace(/\n$/, '') + '\n', 'utf8')
      existing = FOLD_HEADER
    }
    const needsNl = existing.length > 0 && !existing.endsWith('\n')
    fs.appendFileSync(paths.foldFile, `${needsNl ? '\n' : ''}${node}\n`, 'utf8')
    appendFoldLog(logPath, `会话 ${sid} 追加折叠节点（第 ${nextSeq} 次，${node.length} 字，文件 ${paths.foldFile}）`, log)
    return { ok: true, appended: true, seq: nextSeq, file: paths.foldFile, node }
  } catch (e) {
    const reason = String(e?.message || e)
    appendFoldLog((paths && paths.logFile) || logFile, `追加折叠节点失败：${reason}`, log)
    return { ok: false, appended: false, reason, file: paths ? paths.foldFile : '' }
  }
}

function listMarkdown(dir, maxFiles) {
  const files = []
  try {
    if (!dir || !fs.existsSync(dir)) return files
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= maxFiles) break
      const full = path.join(dir, entry.name)
      if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(full)
      else if (entry.isDirectory() && files.length < maxFiles) {
        for (const sub of listMarkdown(full, maxFiles - files.length)) files.push(sub)
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
  return files
}

function queryTerms(query) {
  const text = String(query || '').trim()
  if (!text) return []
  const raw = text.split(/[\s,，、;；|｜/]+/).filter(Boolean)
  const terms = new Set()
  for (const part of raw) {
    terms.add(part)
    if (/^[\u4e00-\u9fa5]{4,}$/.test(part)) {
      for (let i = 0; i + 2 <= part.length; i++) terms.add(part.slice(i, i + 2))
    }
  }
  return [...terms].filter((t) => t.length >= 1).slice(0, 40)
}

function scoreLine(line, terms, fullQuery) {
  const hay = String(line || '')
  if (!hay) return 0
  let score = 0
  for (const term of terms) {
    let idx = 0
    let hits = 0
    while ((idx = hay.indexOf(term, idx)) !== -1 && hits < 8) {
      hits++
      idx += term.length
    }
    if (hits) score += hits * Math.min(6, term.length)
  }
  if (fullQuery && hay.includes(fullQuery)) score += fullQuery.length * 3
  return score
}

/**
 * 只读检索：折叠页 + 交接目录 + 历史目录，返回 [{file,line,text,score}]。
 * 不抛异常；出错返回空数组并写日志。
 */
export function searchFolds(query, opts = {}) {
  const out = []
  try {
    const cfg = normalizeFold(opts.config || {})
    const paths = resolveFoldPaths({ workspace: opts.workspace || '', config: opts.config || {} })
    const limit = Math.min(
      Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0 ? Math.trunc(Number(opts.limit)) : cfg.foldSearchLimit,
      200,
    )
    const terms = queryTerms(query)
    if (!terms.length) return out
    const fullQuery = String(query || '').trim()

    const files = []
    const push = (file) => {
      if (!file || files.length >= cfg.foldSearchMaxFiles) return
      try {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) files.push(file)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
    }
    push(paths.foldFile)
    for (const f of listMarkdown(paths.handoffDir, cfg.foldSearchMaxFiles - files.length)) push(f)
    for (const f of listMarkdown(paths.historyDir, cfg.foldSearchMaxFiles - files.length)) push(f)

    for (const file of files) {
      let text = ''
      try {
        text = fs.readFileSync(file, 'utf8')
      } catch {
        continue
      }
      if (text.length > cfg.foldSearchMaxFileChars) text = text.slice(-cfg.foldSearchMaxFileChars)
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const score = scoreLine(lines[i], terms, fullQuery)
        if (score > 0) {
          out.push({ file, line: i + 1, text: lines[i].trim().slice(0, 400), score })
        }
      }
    }
    out.sort((a, b) => (b.score - a.score) || a.file.localeCompare(b.file) || a.line - b.line)
    return opts.limitUnbounded ? out : out.slice(0, limit)
  } catch (e) {
    try {
      const paths = resolveFoldPaths({ workspace: opts.workspace || '', config: opts.config || {} })
      appendFoldLog(paths.logFile, `检索失败：${String(e?.message || e)}`)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/folds.mjs", e) }
    return []
  }
}

/**
 * 自检用：折叠节点最近写入时间 + 检索是否可用。
 * 纯本地只读，不抛异常。
 */
export function healthFold({ workspace = '', config = {}, now = Date.now() } = {}) {
  const result = {
    ok: false,
    foldFile: '',
    foldNodes: 0,
    lastFoldAt: '',
    lastWriteAt: '',
    searchable: false,
    files: 0,
    note: '',
  }
  try {
    const cfg = normalizeFold(config)
    const paths = resolveFoldPaths({ workspace, config })
    result.foldFile = paths.foldFile
    let text = ''
    let mtime = 0
    try {
      if (fs.existsSync(paths.foldFile)) {
        const stat = fs.statSync(paths.foldFile)
        mtime = stat.mtimeMs
        if (stat.size <= cfg.foldSearchMaxFileChars) text = fs.readFileSync(paths.foldFile, 'utf8')
        else {
          const fd = fs.openSync(paths.foldFile, 'r')
          try {
            const size = 262144
            const buf = Buffer.alloc(size)
            fs.readSync(fd, buf, 0, size, Math.max(0, stat.size - size))
            text = buf.toString('utf8')
          } finally {
            fs.closeSync(fd)
          }
        }
      }
    } catch (e) {
      result.note = `读折叠页失败：${String(e?.message || e)}`
    }
    result.foldNodes = countFoldNodes(text)
    const stamps = [...String(text).matchAll(/^- \[(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\]/gm)].map((m) => m[1])
    result.lastFoldAt = stamps.length ? stamps[stamps.length - 1] : ''
    result.lastWriteAt = mtime ? foldStamp(mtime) : (result.lastFoldAt || '')
    try {
      const probe = searchFolds('健康检查', { workspace, config, limit: 1 })
      result.searchable = Array.isArray(probe)
    } catch {
      result.searchable = false
    }
    const fileCount = [paths.foldFile, ...listMarkdown(paths.handoffDir, 50), ...listMarkdown(paths.historyDir, 50)]
      .filter((f) => { try { return fs.existsSync(f) } catch { return false } })
    result.files = fileCount.length
    result.ok = result.searchable && !result.note
    return result
  } catch (e) {
    result.note = String(e?.message || e)
    return result
  }
}

export const _internals = { countFoldNodes, maxFoldSeq, queryTerms, scoreLine, listMarkdown, FOLD_HEADER }
