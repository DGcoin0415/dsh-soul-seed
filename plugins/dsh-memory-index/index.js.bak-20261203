// dsh-memory-index — 给记忆加「标签 + 同义扩词 + 因果线 + 词团/相似层」的联想检索。
//
// 六个工具：
//   memory_search  { query, limit? }  按词表扩同义词，在 <workspace>/shared/ 的 .md 里做多词 OR 命中
//   memory_tag     { name, synonyms?, note? }  往词表加一组同义词（去重、大小写归一）
//   memory_edge    { cause, effect, tags?, source? }  追加一条因果边（因 → 果），tags 用同一张词表归一/扩词
//   memory_chain   { query, depth? }  按词表扩词命中边，再沿因/果向上下游展开 depth 层，按因果顺序串成一条线
//   memory_cluster { name, terms?, note?, link? }  追加/合并一个词团（同名合并、词取并集），可挂边 id 或标签
//   memory_related { query, limit? }  一次给全：命中的词团 + 因果线 + shared/ 里最像的句子（字符 bigram）+ 相似事件
//
// 兜底：六个工具和 apply 全包 try/catch，失败返回 { ok:false, error }，只记日志不抛；
// 词表/因果/词团文件缺失、损坏都不影响调用（词表回落到内置 10 组，坏行跳过）。
// 路径全部按调用时解析，可用环境变量覆盖：
//   DSH_WORKSPACE              工作区（缺省 ~/.dsh/im）
//   DSH_MEMORY_INDEX_TAGS       词表文件（缺省 ~/.dsh/memory-index/tags.json）
//   DSH_MEMORY_INDEX_CAUSAL     因果线文件（缺省 ~/.dsh/memory-index/causal.jsonl）
//   DSH_MEMORY_INDEX_CLUSTERS   词团文件（缺省 ~/.dsh/memory-index/clusters.jsonl）
//   DSH_MEMORY_INDEX_ROOT       检索根目录（缺省 <workspace>/shared）
//
// score 公式（memory_search）：本行命中词数 * 2 + 本文件命中行数 * 0.5（命中行数加权）。
// score 公式（相似句）：字符 bigram Jaccard，0–1，越大越像。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-memory-index'
export const inject = ['tools']

const HOME = os.homedir()

// 缺省内置 20 组常用词：前 10 组是老的（清理/重启/轨道/子代理/余额/密钥/鱼世界/压缩/交接/权限），
// 后 10 组是「master 日常说法 → 插件」的对照族（2026-11-30 定，与 shared/资料/叫法对照.md 同步）。
// 只放 2–6 字的口语词，不放整句。
export const DEFAULT_GROUPS = [
  ['清理', '清盘', '删文件', '腾空间'],
  ['翻身', '重启'],
  ['轨道', '固定流程', 'sop'],
  ['子代理', 'agent', '派生任务'],
  ['余额', '余额查询', '账户余额'],
  ['密钥', 'api key', 'apikey', 'api密钥'],
  ['鱼世界', 'yuyu', '钓鱼'],
  ['压缩', '折叠', '压缩上下文'],
  ['交接', '接班', 'handoff'],
  ['权限', '审批', 'approval'],
  // —— 日常叫法族 ——
  ['因果', '关联', '关系', '为什么', '因为', '导致', '前因后果', '来龙去脉', '因果链', '联想'],
  ['记忆', '记性', '记住', '想起', '以前那个', '别忘了'],
  ['查旧事', '找那句话', '翻旧会话', '搜索谁说过'],
  ['花了多少', '费用', '省钱', '开销'],
  ['上下文', '上下文满了', '腾地方', '折叠'],
  ['画个', '出张图', '生成图片', '来张图'],
  ['语音', '说一句', '发个声'],
  ['派活', '子代理', '分身'],
  ['翻身', '重启一下']
]

const DEFAULTS = {
  enabled: true,
  // 空 = 用 DSH_MEMORY_INDEX_TAGS 或 ~/.dsh/memory-index/tags.json
  tagsFile: '',
  // 空 = 用 DSH_MEMORY_INDEX_CAUSAL 或 ~/.dsh/memory-index/causal.jsonl
  causalFile: '',
  // 空 = 用 DSH_MEMORY_INDEX_CLUSTERS 或 ~/.dsh/memory-index/clusters.jsonl
  clustersFile: '',
  // 空 = 用 DSH_MEMORY_INDEX_CONTAINERS 或 ~/.dsh/memory-index/containers.jsonl
  containersFile: '',
  // 空 = 用 DSH_MEMORY_INDEX_ROOT 或 <workspace>/shared
  searchRoot: '',
  defaultLimit: 8,
  maxLimit: 100,
  maxFiles: 4000,
  maxFileBytes: 2 * 1024 * 1024,
  maxLineChars: 220,
  // 因果摘要文件；空 = 用 DSH_MEMORY_INDEX_DIGEST 或 ~/.dsh/memory-index/causal-digest.md
  digestFile: '',
  // memory_chain 每层展开后附几条 memory_search 旁证
  evidenceLimit: 5,
  // memory_chain 的 depth 上限（硬上限 4）
  maxChainDepth: 4
}

// 上次查询耗时（毫秒），health() 里报
let lastQueryMs = 0

// ---------- 基础工具 ----------

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function workspaceDir() {
  const env = String(process.env.DSH_WORKSPACE || '').trim()
  if (env) return path.resolve(env)
  return path.join(HOME, '.dsh', 'im')
}

function stateDir() {
  return path.join(workspaceDir(), 'state')
}

function pluginLogPath() {
  return path.join(stateDir(), 'dsh-memory-index.log')
}

// 插件日志：写不了就闭嘴，绝不因此抛错。
export function pluginLog(message) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    fs.appendFileSync(pluginLogPath(), `${stamp()} ${message}\n`, 'utf8')
  } catch { /* 日志本身失败就算了 */ }
}

function readConfig() {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8').replace(/^\uFEFF/, '')
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...DEFAULTS }
    return { ...DEFAULTS, ...obj }
  } catch {
    return { ...DEFAULTS }
  }
}

function configPath() {
  return path.join(workspaceDir(), '.dsh-memory-index-config.json')
}

function resolvePath(value) {
  const v = String(value || '').trim()
  if (!v) return ''
  return path.isAbsolute(v) ? path.normalize(v) : path.resolve(workspaceDir(), v)
}

function tagsPath() {
  const env = String(process.env.DSH_MEMORY_INDEX_TAGS || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.tagsFile) || path.join(HOME, '.dsh', 'memory-index', 'tags.json')
}

function searchRoot() {
  const env = String(process.env.DSH_MEMORY_INDEX_ROOT || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.searchRoot) || path.join(workspaceDir(), 'shared')
}

function causalPath() {
  const env = String(process.env.DSH_MEMORY_INDEX_CAUSAL || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.causalFile) || path.join(HOME, '.dsh', 'memory-index', 'causal.jsonl')
}

// 词团库：一团相关词（同义、近义、缩写、别称），挂在因果事件上。
function clustersPath() {
  const env = String(process.env.DSH_MEMORY_INDEX_CLUSTERS || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.clustersFile) || path.join(HOME, '.dsh', 'memory-index', 'clusters.jsonl')
}

// 容器索引：一行一个容器（id,name,kind,path,summary,children,updated），由 out/build-containers.mjs 生成。
function containersPath() {
  const env = String(process.env.DSH_MEMORY_INDEX_CONTAINERS || '').trim()
  if (env) return path.resolve(env)
  const cfg = readConfig()
  return resolvePath(cfg.containersFile) || path.join(HOME, '.dsh', 'memory-index', 'containers.jsonl')
}

function normalizeTerm(value) {
  return String(value == null ? '' : value)
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function normalizeGroup(list) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(list) ? list : []) {
    const term = normalizeTerm(item)
    if (!term || seen.has(term)) continue
    seen.add(term)
    out.push(term)
  }
  return out
}

function normalizeGroups(list) {
  const out = []
  for (const group of Array.isArray(list) ? list : []) {
    const g = normalizeGroup(group)
    if (g.length) out.push(g)
  }
  return out
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function clampLimit(value, cfg) {
  const n = Number(value)
  const fallback = Number(cfg.defaultLimit) > 0 ? Number(cfg.defaultLimit) : 8
  if (!Number.isFinite(n) || n <= 0) return fallback
  const max = Number(cfg.maxLimit) > 0 ? Number(cfg.maxLimit) : 100
  return Math.max(1, Math.min(max, Math.floor(n)))
}

function clip(text, n) {
  const s = String(text == null ? '' : text)
  return s.length > n ? `${s.slice(0, n)}…` : s
}

// 本地时区的 ISO 时间，带 +08:00 这样的偏移，给因果线记 ts。
function localIso(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const offMin = -d.getTimezoneOffset()
  const sign = offMin >= 0 ? '+' : '-'
  const abs = Math.abs(offMin)
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
}

// 逗号/顿号/分号/换行都能切；数组原样返回。
function splitList(value) {
  if (Array.isArray(value)) return value
  return String(value == null ? '' : value).split(/[,，、;；\n]/)
}

function clampDepth(value, cfg) {
  const n = Number(value)
  const maxCfg = Number(cfg && cfg.maxChainDepth)
  const max = Math.max(1, Math.min(4, Number.isFinite(maxCfg) && maxCfg > 0 ? Math.floor(maxCfg) : 4))
  if (!Number.isFinite(n) || n <= 0) return Math.min(2, max)
  return Math.max(1, Math.min(max, Math.floor(n)))
}

// 因果节点的身份：归一化后的文本。
function nodeKey(value) {
  return normalizeTerm(value)
}

// 只读加载词表。文件不存在/坏了都回落到内置默认，永不抛。
function loadTags() {
  const defaults = DEFAULT_GROUPS.map((g) => [...g])
  let raw
  try {
    raw = fs.readFileSync(tagsPath(), 'utf8').replace(/^\uFEFF/, '')
  } catch (err) {
    if (err?.code !== 'ENOENT') pluginLog(`词表读不了，用内置默认：${err?.message || err}`)
    return { ok: true, groups: defaults, notes: {}, source: 'defaults' }
  }
  try {
    const obj = JSON.parse(raw)
    const arr = Array.isArray(obj) ? obj : obj && obj['同义词组']
    if (!Array.isArray(arr)) throw new Error('缺少「同义词组」数组')
    const groups = normalizeGroups(arr)
    if (!groups.length) throw new Error('「同义词组」为空')
    const notes = obj && typeof obj['备注'] === 'object' && obj['备注'] ? obj['备注'] : {}
    return { ok: true, groups, notes, source: 'file' }
  } catch (err) {
    pluginLog(`词表坏了，用内置默认：${err?.message || err}`)
    return { ok: true, groups: defaults, notes: {}, source: 'defaults', error: String(err?.message || err) }
  }
}

// 写词表用：坏文件也尽量救回来（以内置默认打底再合并），不抛。
function loadTagsForWrite() {
  const loaded = loadTags()
  return { groups: loaded.groups.map((g) => [...g]), notes: { ...(loaded.notes || {}) }, source: loaded.source }
}

function atomicWriteFile(file, content) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, content, 'utf8')
    try { fs.fsyncSync(fd) } catch { /* 有的文件系统不支持，忽略 */ }
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmp, file)
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw err
  }
}

function writeTagsFile(groups, notes) {
  const body = { '同义词组': groups }
  const cleanNotes = {}
  for (const [k, v] of Object.entries(notes || {})) {
    const key = normalizeTerm(k)
    const val = String(v == null ? '' : v).trim()
    if (key && val) cleanNotes[key] = val
  }
  if (Object.keys(cleanNotes).length) body['备注'] = cleanNotes
  atomicWriteFile(tagsPath(), `${JSON.stringify(body, null, 2)}\n`)
}

// ---------- 扩词 ----------

// query → 词表扩展后的词集：命中的组整组展开；一组都没命中就退回 query 本身（含切词）。
export function expandQuery(query, groups) {
  const q = normalizeTerm(query)
  if (!q) return []
  const terms = new Set()
  for (const group of Array.isArray(groups) ? groups : []) {
    const g = normalizeGroup(group)
    if (!g.length) continue
    if (g.some((t) => q.includes(t))) {
      for (const t of g) terms.add(t)
    }
  }
  if (!terms.size) {
    terms.add(q)
    for (const token of q.split(/[\s,，。！？、；：!?;:()（）\[\]【】"'‘’“”\/\\|]+/)) {
      const t = normalizeTerm(token)
      if (t) terms.add(t)
    }
  }
  return [...terms]
}

// ---------- 检索 ----------

function walkMd(root, cfg) {
  const out = []
  const maxFiles = Number(cfg.maxFiles) > 0 ? Number(cfg.maxFiles) : 4000
  const walk = (dir) => {
    if (out.length >= maxFiles) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      pluginLog(`目录读不了，跳过：${dir}（${err?.message || err}）`)
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (out.length >= maxFiles) return
      if (entry.isSymbolicLink()) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        walk(full)
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        out.push(full)
      }
    }
  }
  walk(root)
  return out
}

function displayPath(file) {
  const rel = path.relative(workspaceDir(), file)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/')
  }
  return file
}

// 核心检索：只读。
export function memorySearch(args = {}) {
  const started = Date.now()
  try {
    const query = String(args.query == null ? '' : args.query).trim()
    if (!query) return { ok: false, error: 'query 不能为空' }

    const cfg = readConfig()
    const tags = loadTags()
    const terms = expandQuery(query, tags.groups)
    if (!terms.length) return { ok: false, error: '扩展不出检索词' }

    const root = searchRoot()
    if (!fs.existsSync(root)) return { ok: false, error: `检索目录不存在：${root}` }

    const files = walkMd(root, cfg)
    const maxFileBytes = Number(cfg.maxFileBytes) > 0 ? Number(cfg.maxFileBytes) : 2 * 1024 * 1024
    const maxLineChars = Number(cfg.maxLineChars) > 0 ? Number(cfg.maxLineChars) : 220
    const results = []

    for (const file of files) {
      try {
        const stat = fs.statSync(file)
        if (stat.size > maxFileBytes) {
          pluginLog(`文件太大跳过：${file}（${stat.size} 字节）`)
          continue
        }
        // 按 UTF-8 整文件读，再按行切；不按字节切。
        const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
        const lines = text.split(/\r?\n/)
        const lineHits = []
        for (let i = 0; i < lines.length; i++) {
          const raw = lines[i]
          if (!raw) continue
          const low = raw.toLowerCase()
          const hits = []
          for (const t of terms) {
            if (low.includes(t)) hits.push(t)
          }
          if (!hits.length) continue
          lineHits.push({ line: i + 1, text: clip(raw.trim(), maxLineChars), hits: hits.length })
          if (lineHits.length >= 200) break // 单文件命中行保护
        }
        if (!lineHits.length) continue
        const fileBonus = lineHits.length * 0.5
        const fileLabel = displayPath(file)
        for (const hit of lineHits) {
          results.push({
            file: fileLabel,
            line: hit.line,
            text: hit.text,
            score: round2(hit.hits * 2 + fileBonus)
          })
        }
      } catch (err) {
        pluginLog(`读文件失败，跳过：${file}（${err?.message || err}）`)
      }
    }

    results.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
    lastQueryMs = Date.now() - started
    const limit = clampLimit(args.limit, cfg)

    return {
      ok: true,
      query,
      expanded: terms.slice(0, 40),
      terms: terms.length,
      files: files.length,
      count: results.length,
      tookMs: lastQueryMs,
      results: results.slice(0, limit)
    }
  } catch (err) {
    lastQueryMs = Date.now() - started
    pluginLog(`memory_search 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// ---------- 入库 ----------

export function memoryTag(args = {}) {
  try {
    const name = normalizeTerm(args.name)
    if (!name) return { ok: false, error: 'name 不能为空' }

    const rawSynonyms = String(args.synonyms == null ? '' : args.synonyms)
    const synonyms = rawSynonyms
      .split(/[,，、;；\n]/)
      .map((s) => normalizeTerm(s))
      .filter(Boolean)

    const incoming = normalizeGroup([name, ...synonyms])
    if (!incoming.length) return { ok: false, error: '没有可加的词' }

    const loaded = loadTagsForWrite()
    const notes = loaded.notes
    const groups = loaded.groups.map((g) => [...g])
    const beforeTerms = new Set(groups.flat())

    // 合并所有与 incoming 有交集的组（反复合并到稳定，避免漏掉链式重叠）。
    let merged = [...incoming]
    const rest = []
    for (const group of groups) {
      if (group.some((t) => merged.includes(t))) {
        for (const t of group) {
          if (!merged.includes(t)) merged.push(t)
        }
      } else {
        rest.push(group)
      }
    }
    // 第二轮：rest 里可能因为上一轮扩了 merged 才产生交集。
    let stable = false
    while (!stable) {
      stable = true
      for (let i = rest.length - 1; i >= 0; i--) {
        if (rest[i].some((t) => merged.includes(t))) {
          for (const t of rest[i]) {
            if (!merged.includes(t)) merged.push(t)
          }
          rest.splice(i, 1)
          stable = false
        }
      }
    }

    const finalGroups = [...rest, merged]
    const note = String(args.note == null ? '' : args.note).trim()
    if (note) notes[name] = note
    writeTagsFile(finalGroups, notes)
    pluginLog(`memory_tag 加了一组（${merged.join('/')}），现有 ${finalGroups.length} 组`)

    return {
      ok: true,
      groups: finalGroups.length,
      group: merged,
      added: merged.filter((t) => !beforeTerms.has(t)).length,
      note: note || undefined
    }
  } catch (err) {
    pluginLog(`memory_tag 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// ---------- 因果线 ----------

const CAUSAL_MAX_TAGS = 20

// 只读加载因果边。文件不存在返回空；坏行/残缺行（缺 cause 或 effect）跳过，永不抛。
function loadEdges() {
  const file = causalPath()
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (err) {
    if (err?.code !== 'ENOENT') pluginLog(`因果文件读不了，当作空：${err?.message || err}`)
    return { ok: true, file, edges: [], bad: 0 }
  }
  const edges = []
  const seen = new Set()
  let bad = 0
  const lines = raw.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      bad++
      continue
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { bad++; continue }
    const cause = String(obj.cause == null ? '' : obj.cause).trim()
    const effect = String(obj.effect == null ? '' : obj.effect).trim()
    if (!cause || !effect) { bad++; continue }
    const id = String(obj.id == null ? '' : obj.id).trim() || `line-${i + 1}`
    if (seen.has(id)) continue
    seen.add(id)
    edges.push({
      id,
      ts: String(obj.ts == null ? '' : obj.ts).trim(),
      cause: decodeEdgeText(cause),
      effect: decodeEdgeText(effect),
      tags: normalizeGroup(splitList(obj.tags)),
      source: String(obj.source == null ? '' : obj.source).trim(),
      // 互动三层（2026-12-02 master 定）：谁 · 对什么 · 在哪
      who: String(obj.who == null ? '' : obj.who).trim(),
      what: String(obj.what == null ? '' : obj.what).trim(),
      place: String(obj.place == null ? '' : obj.place).trim()
    })
  }
  if (bad) pluginLog(`因果文件有 ${bad} 条坏行，已跳过：${file}`)
  return { ok: true, file, edges, bad }
}

// 编码替换的反向：边里如果存过 T01/C02 这类码，读出来先换回原名（2026-12-02 master 定）。
// 认不出的码原样保留；codes.json 读不到就整段原样返回，绝不让查询失败。
let _codeCache = { at: 0, map: null }
function codesForDecode() {
  try {
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const file = path.join(home, '.dsh', 'memory-index', 'codes.json')
    const st = fs.statSync(file)
    if (_codeCache.map && _codeCache.at === st.mtimeMs) return _codeCache.map
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    const map = {}
    for (const book of Object.values(j)) {
      if (!book || typeof book !== 'object' || Array.isArray(book)) continue
      for (const [code, name] of Object.entries(book)) if (code && name) map[code] = String(name)
    }
    _codeCache = { at: st.mtimeMs, map }
    return map
  } catch {
    return {}
  }
}
function decodeEdgeText(s) {
  const src = String(s == null ? '' : s)
  if (!src) return src
  const map = codesForDecode()
  const codes = Object.keys(map).sort((a, b) => b.length - a.length)
  if (!codes.length) return src
  let out = src
  for (const code of codes) {
    const re = new RegExp(`(^|[^A-Za-z0-9])${code}(?![0-9A-Za-z])`, 'g')
    out = out.replace(re, (m, p1) => p1 + map[code])
  }
  return out
}

// tags 归一 + 用同一张词表扩词（「压缩」顺带带上「折叠」「压缩上下文」）。
function expandTags(input, groups) {
  const out = []
  const seen = new Set()
  const push = (t) => {
    const n = normalizeTerm(t)
    if (!n || seen.has(n)) return
    seen.add(n)
    out.push(n)
  }
  for (const rawInput of splitList(input)) {
    const term = normalizeTerm(rawInput)
    if (!term) continue
    push(term)
    for (const t of expandQuery(term, groups)) push(t)
  }
  return out.slice(0, CAUSAL_MAX_TAGS)
}

// 把选中的边按因果顺序排：A→B 排在 B→C 前面；同一层按时间、再按原顺序。
// 有环时把剩下的按时间兜底，不抛。
function orderCausal(list) {
  const n = list.length
  if (n <= 1) return list
  const byCause = new Map()
  for (let i = 0; i < n; i++) {
    const k = nodeKey(list[i].cause)
    if (!byCause.has(k)) byCause.set(k, [])
    byCause.get(k).push(i)
  }
  const indeg = new Array(n).fill(0)
  const nexts = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i++) {
    const downstream = byCause.get(nodeKey(list[i].effect)) || []
    for (const j of downstream) {
      if (j === i) continue
      nexts[i].push(j)
      indeg[j]++
    }
  }
  const cmp = (a, b) => String(list[a].ts || '').localeCompare(String(list[b].ts || '')) || a - b
  const ready = []
  for (let i = 0; i < n; i++) if (!indeg[i]) ready.push(i)
  ready.sort(cmp)
  const out = []
  while (ready.length) {
    const i = ready.shift()
    out.push(list[i])
    for (const j of nexts[i]) {
      indeg[j]--
      if (!indeg[j]) {
        ready.push(j)
        ready.sort(cmp)
      }
    }
  }
  if (out.length < n) {
    const picked = new Set(out)
    const rest = list.filter((e) => !picked.has(e))
    rest.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')))
    return [...out, ...rest]
  }
  return out
}

// 加边前的环检测：加 from→to 后，从 to 出发能否回到 from；能则返回路径（有向无环图的保证）。
function findCyclePath(edges, from, to) {
  const adj = new Map()
  const label = new Map()
  for (const e of edges) {
    const a = nodeKey(e.cause)
    const b = nodeKey(e.effect)
    if (!adj.has(a)) adj.set(a, [])
    adj.get(a).push(b)
    if (!label.has(a)) label.set(a, e.cause)
    if (!label.has(b)) label.set(b, e.effect)
  }
  const stack = [{ node: to, path: [to] }]
  const seen = new Set([to])
  while (stack.length) {
    const item = stack.pop()
    if (item.node === from) return item.path.map((k) => label.get(k) || k)
    for (const next of adj.get(item.node) || []) {
      if (seen.has(next)) continue
      seen.add(next)
      stack.push({ node: next, path: [...item.path, next] })
    }
  }
  return null
}

// 追加一条因果边（因 → 果）。原子写：先写临时文件再替换，坏行原样保留。
// 必须「有因有果」且不进环：自环、空因空果、会成环的写入一律拒绝。
export function memoryEdge(args = {}) {
  try {
    const cause = String(args.cause == null ? '' : args.cause).trim()
    const effect = String(args.effect == null ? '' : args.effect).trim()
    if (!cause) return { ok: false, error: 'cause 不能为空' }
    if (!effect) return { ok: false, error: 'effect 不能为空' }
    if (!nodeKey(cause) || !nodeKey(effect)) return { ok: false, error: 'cause/effect 归一后为空' }
    if (nodeKey(cause) === nodeKey(effect)) {
      return { ok: false, error: '自环不许写：cause 和 effect 是同一个东西' }
    }

    const tags = loadTags()
    const tagList = expandTags(args.tags, tags.groups)
    const loaded = loadEdges()

    // 同一「因 → 果」不重复记，直接报已有那条。
    const dup = loaded.edges.find(
      (e) => nodeKey(e.cause) === nodeKey(cause) && nodeKey(e.effect) === nodeKey(effect)
    )
    if (dup) {
      return { ok: true, duplicated: true, edges: loaded.edges.length, id: dup.id, edge: dup }
    }

    // 有向无环图保证：加这条边会不会绕回起点？会就拒。
    const cycle = findCyclePath(loaded.edges, nodeKey(cause), nodeKey(effect))
    if (cycle) {
      return { ok: false, error: '会成环，拒绝写入', path: cycle }
    }

    const file = loaded.file
    const who = String(args.who == null ? '' : args.who).trim()
    const what = String(args.what == null ? '' : args.what).trim()
    const place = String(args.place == null ? '' : args.place).trim()
    // 人 / 物 / 地自动进标签（2026-12-02 master 定）：联想的词表就能按人、按物扩词
    const autoTags = [...tagList]
    if (who && !autoTags.includes(who)) autoTags.push(who)
    if (what && !autoTags.includes(what)) autoTags.push(what)
    if (place && !autoTags.includes(place)) autoTags.push(place)
    if ((who || what) && !autoTags.includes('互动')) autoTags.push('互动')

    const record = {
      id: `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ts: localIso(),
      cause,
      effect,
      tags: autoTags,
      source: String(args.source == null ? '' : args.source).trim(),
      who,
      what,
      place
    }

    // 读旧内容（含坏行）原样接着写，再原子替换整份文件。
    let prev = ''
    try {
      prev = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
    if (prev && !prev.endsWith('\n')) prev += '\n'
    atomicWriteFile(file, `${prev}${JSON.stringify(record)}\n`)
    pluginLog(`memory_edge 加了一条（${cause} → ${effect}），现有 ${loaded.edges.length + 1} 条`)

    return {
      ok: true,
      edges: loaded.edges.length + 1,
      id: record.id,
      edge: record,
      bad: loaded.bad,
      file: displayPath(file)
    }
  } catch (err) {
    pluginLog(`memory_edge 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// 因果线检索：扩词命中边 → 沿因/果上下游展开 depth 层 → 按因果顺序串起来 → 附 shared/ 旁证。
export function memoryChain(args = {}) {
  const started = Date.now()
  try {
    const query = String(args.query == null ? '' : args.query).trim()
    if (!query) return { ok: false, error: 'query 不能为空' }

    const cfg = readConfig()
    const tags = loadTags()
    const expanded = expandQuery(query, tags.groups)
    if (!expanded.length) return { ok: false, error: '扩展不出检索词' }

    const depth = clampDepth(args.depth, cfg)
    const loaded = loadEdges()
    const edges = loaded.edges
    const terms = expanded.map(normalizeTerm).filter(Boolean)

    // ① 命中：tags / cause / effect 任一含扩展词即算种子。
    // 例外：「因果 / 关联 / 为什么…」这一族问的就是“因果线本身”，不靠边上的词去筛，
    // 直接把整张因果图当种子再按因果顺序串起来，否则这些词永远命中 0 条。
    const CAUSAL_UMBRELLA = new Set([
      '因果', '因果链', '联想', '关联', '关系',
      '为什么', '因为', '导致', '前因后果', '来龙去脉',
    ])
    const wholeGraph = terms.some((t) => CAUSAL_UMBRELLA.has(t))
    const chosen = new Set()
    const frontier = new Set()
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]
      if (!wholeGraph) {
        const hay = `${nodeKey(e.cause)} ${nodeKey(e.effect)} ${(e.tags || []).map(nodeKey).join(' ')}`
        if (!terms.some((t) => hay.includes(t))) continue
      }
      chosen.add(i)
      frontier.add(nodeKey(e.cause))
      frontier.add(nodeKey(e.effect))
    }

    // ② 沿 cause/effect 向上下游展开 depth 层。
    for (let step = 0; step < depth && frontier.size; step++) {
      const next = new Set()
      for (let i = 0; i < edges.length; i++) {
        if (chosen.has(i)) continue
        const a = nodeKey(edges[i].cause)
        const b = nodeKey(edges[i].effect)
        if (!frontier.has(a) && !frontier.has(b)) continue
        chosen.add(i)
        next.add(a)
        next.add(b)
      }
      frontier.clear()
      for (const k of next) frontier.add(k)
    }

    const picked = [...chosen].sort((a, b) => a - b).map((i) => edges[i])
    const ordered = orderCausal(picked)
    const chain = ordered.map((e) => ({
      cause: e.cause,
      effect: e.effect,
      tags: e.tags || [],
      source: e.source,
      at: e.ts,
      id: e.id
    }))

    // ③ 节点视图：一个因可连多个果、一个果可挂多个因（多个因标「共同导致」）。
    // 顶层给出根因（没有上游）和末端果（没有下游），保证有因有果。
    const labelOf = new Map()
    const parents = new Map()
    const children = new Map()
    const touch = (key, label) => {
      if (!labelOf.has(key)) labelOf.set(key, label)
      if (!parents.has(key)) parents.set(key, [])
      if (!children.has(key)) children.set(key, [])
    }
    for (const e of picked) {
      const a = nodeKey(e.cause)
      const b = nodeKey(e.effect)
      touch(a, e.cause)
      touch(b, e.effect)
      if (!parents.get(b).includes(a)) parents.get(b).push(a)
      if (!children.get(a).includes(b)) children.get(a).push(b)
    }
    const nodes = [...labelOf.keys()].map((k) => {
      const up = parents.get(k)
      return {
        node: labelOf.get(k),
        causes: up.map((x) => labelOf.get(x)),
        effects: children.get(k).map((x) => labelOf.get(x)),
        kind: up.length > 1 ? '共同导致' : up.length === 1 ? '直接导致' : '根因'
      }
    })
    const roots = nodes.filter((n) => !n.causes.length).map((n) => n.node)
    const leaves = nodes.filter((n) => !n.effects.length).map((n) => n.node)

    // ③ 旁证：memory_search 在 shared/ 里命中的句子，失败不影响因果线。
    let evidence = []
    try {
      const found = memorySearch({ query, limit: clampLimit(cfg.evidenceLimit, cfg) })
      if (found && found.ok && Array.isArray(found.results)) {
        evidence = found.results.map((r) => ({
          file: r.file,
          line: r.line,
          text: r.text,
          score: r.score
        }))
      }
    } catch (err) {
      pluginLog(`memory_chain 取旁证失败：${err?.message || err}`)
    }

    lastQueryMs = Date.now() - started
    return {
      ok: true,
      query,
      expanded: expanded.slice(0, 40),
      depth,
      count: chain.length,
      chain,
      nodes,
      roots,
      leaves,
      evidence,
      edges: edges.length,
      bad: loaded.bad,
      tookMs: lastQueryMs
    }
  } catch (err) {
    lastQueryMs = Date.now() - started
    pluginLog(`memory_chain 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// ---------- 词团库 + 相似层 ----------

function loadClusters() {
  const file = clustersPath()
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (err) {
    if (err?.code !== 'ENOENT') pluginLog(`词团读不了：${err?.message || err}`)
    return { clusters: [], bad: 0, file, missing: err?.code === 'ENOENT' }
  }
  const clusters = []
  let bad = 0
  let n = 0
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    n++
    try {
      const o = JSON.parse(t)
      const name = String(o?.name == null ? '' : o.name).trim()
      if (!name) { bad++; continue }
      clusters.push({
        id: String(o.id || '').trim() || `c-load-${n}`,
        name,
        terms: normalizeGroup(o.terms),
        note: String(o.note || '').trim(),
        linkedEdges: Array.isArray(o.linkedEdges) ? o.linkedEdges.map((x) => String(x)) : [],
        createdAt: String(o.createdAt || o.ts || '')
      })
    } catch { bad++ }
  }
  return { clusters, bad, file, missing: false }
}

function saveClusters(clusters) {
  const body = clusters.map((c) => JSON.stringify(c)).join('\n')
  atomicWriteFile(clustersPath(), body ? `${body}\n` : '')
}

// 词表里的同义组 → 词团（只补缺，不覆盖已有同名团的 terms/note）。
function seedClustersFromTags(clusters, groups) {
  const seen = new Set(clusters.map((c) => normalizeTerm(c.name)))
  let added = 0
  for (const group of groups || []) {
    const g = normalizeGroup(group)
    if (!g.length) continue
    const key = normalizeTerm(g[0])
    if (seen.has(key)) continue
    seen.add(key)
    clusters.push({
      id: `c-${Date.now().toString(36)}-${added}`,
      name: g[0],
      terms: g,
      note: '',
      linkedEdges: [],
      createdAt: localIso()
    })
    added++
  }
  return added
}

// 追加/合并一个词团：同名合并（terms 取并集、link 取并集、note 只在给了新值时覆盖）。
export function memoryCluster(args = {}) {
  try {
    const name = String(args.name == null ? '' : args.name).trim()
    if (!name) return { ok: false, error: 'name 不能为空' }
    const terms = normalizeGroup(splitList(args.terms))
    const note = String(args.note == null ? '' : args.note).trim()
    const links = splitList(args.link).map((x) => String(x).trim()).filter(Boolean)

    const loaded = loadClusters()
    const clusters = loaded.clusters
    let seeded = 0
    if (loaded.missing) seeded = seedClustersFromTags(clusters, loadTags().groups)

    const key = normalizeTerm(name)
    let cluster = clusters.find((c) => normalizeTerm(c.name) === key)
    let created = false
    if (!cluster) {
      cluster = {
        id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        terms: [],
        note: '',
        linkedEdges: [],
        createdAt: localIso()
      }
      clusters.push(cluster)
      created = true
    }
    for (const t of terms) if (!cluster.terms.includes(t)) cluster.terms.push(t)
    if (note) cluster.note = note
    for (const l of links) if (!cluster.linkedEdges.includes(l)) cluster.linkedEdges.push(l)

    saveClusters(clusters)
    pluginLog(`memory_cluster ${created ? '建' : '并'}了「${cluster.name}」（${cluster.terms.length} 个词）`)
    return {
      ok: true,
      created,
      clusters: clusters.length,
      seeded,
      bad: loaded.bad,
      cluster
    }
  } catch (err) {
    pluginLog(`memory_cluster 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// 字符 bigram 集合：中文按两字切，去空白/标点。
function bigramSet(text) {
  const s = String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
  const out = new Set()
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  return out
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}

// 在 shared/ 的 .md 里找最像的句子（字符 bigram Jaccard，本地算，不调模型）。
function similarSentences(query, limit, cfg) {
  const qgrams = bigramSet(query)
  if (!qgrams.size) return []
  const files = walkMd(searchRoot(), cfg)
  const maxChars = Number(cfg.maxLineChars) > 0 ? Number(cfg.maxLineChars) : 220
  const out = []
  for (const file of files) {
    let raw = ''
    try {
      raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    } catch { continue }
    const rel = path.relative(workspaceDir(), file).split(path.sep).join('/')
    const lines = raw.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].trim()
      if (text.length < 4 || text.length > maxChars) continue
      const score = jaccard(qgrams, bigramSet(text))
      if (score < 0.12) continue
      out.push({ file: rel, line: i + 1, text: clip(text, maxChars), score: round2(score) })
    }
  }
  out.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
  return out.slice(0, limit)
}

// 一次给全：命中的词团 + 因果线 + 相似句 + 相似事件。
export function memoryRelated(args = {}) {
  const started = Date.now()
  try {
    const query = String(args.query == null ? '' : args.query).trim()
    if (!query) return { ok: false, error: 'query 不能为空' }
    const cfg = readConfig()
    const tags = loadTags()
    const expanded = expandQuery(query, tags.groups)
    const q = normalizeTerm(query)

    let loaded = loadClusters()
    const clusters = loaded.clusters
    if (loaded.missing) {
      const seeded = seedClustersFromTags(clusters, tags.groups)
      if (seeded) saveClusters(clusters)
    }

    // 词团命中：名字/词表项命中扩展词。
    const expandedKeys = new Set(expanded.map(normalizeTerm))
    const hitClusters = []
    for (const c of clusters) {
      const keys = [c.name, ...c.terms].map(normalizeTerm)
      const hit = keys.some((t) => t && (expandedKeys.has(t) || q.includes(t)))
      if (!hit) continue
      hitClusters.push({
        id: c.id,
        name: c.name,
        terms: c.terms,
        note: c.note,
        linkedEdges: c.linkedEdges
      })
    }

    // 因果线 + 相似事件。
    let chain = []
    let nodes = []
    let roots = []
    let leaves = []
    try {
      const res = memoryChain({ query, depth: 2 })
      if (res && res.ok) {
        chain = res.chain || []
        nodes = res.nodes || []
        roots = res.roots || []
        leaves = res.leaves || []
      }
    } catch (err) {
      pluginLog(`memory_related 取因果线失败：${err?.message || err}`)
    }

    // 词团链接到的事件：link 里既可能是边 id，也可能是标签。
    const byId = new Map()
    for (const e of chain) byId.set(e.id, e)
    for (const c of hitClusters) {
      const linkKeys = c.linkedEdges.map(normalizeTerm)
      c.events = chain.filter((e) => {
        if (byId.has(e.id) && c.linkedEdges.includes(e.id)) return true
        const etags = (e.tags || []).map(normalizeTerm)
        return etags.some((t) => linkKeys.includes(t))
      })
    }

    let similar = []
    try {
      similar = similarSentences(query, clampLimit(args.limit, cfg), cfg)
    } catch (err) {
      pluginLog(`memory_related 找相似句失败：${err?.message || err}`)
    }

    lastQueryMs = Date.now() - started
    return {
      ok: true,
      query,
      expanded: expanded.slice(0, 20),
      clusters: hitClusters,
      chain,
      nodes,
      roots,
      leaves,
      similarSentences: similar,
      similarEvents: chain,
      tookMs: lastQueryMs
    }
  } catch (err) {
    lastQueryMs = Date.now() - started
    pluginLog(`memory_related 出错：${err?.stack || err}`)
    return { ok: false, error: String(err?.message || err) }
  }
}

// ---------- 自检 ----------

function writeHealth(ok, checks) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    fs.writeFileSync(
      path.join(stateDir(), 'dsh-memory-index.health.json'),
      JSON.stringify({ at: new Date().toISOString(), ok, checks }, null, 2),
      'utf8'
    )
  } catch { /* 健康文件写不了不致命 */ }
}

// ---------- 容器索引：外面不看内容也能说出里面有什么 ----------

// 读 containers.jsonl，一行一个容器；文件不存在/坏了返回 []，不抛错。
export function loadContainers() {
  const file = containersPath()
  let text = ''
  try {
    if (!fs.existsSync(file)) return []
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    try {
      const obj = JSON.parse(line.replace(/^\uFEFF/, ''))
      if (!obj || typeof obj !== 'object') continue
      if (!obj.name && !obj.id) continue
      out.push(obj)
    } catch { /* 坏行跳过 */ }
  }
  return out
}

function containerMatchScore(item, name, qpath) {
  const nm = normalizeTerm(item.name)
  const id = normalizeTerm(item.id)
  if (qpath) {
    const p = normalizeTerm(item.path)
    if (p && (p === qpath || p.endsWith(qpath) || qpath.endsWith(p))) return 3
    if (p && (p.includes(qpath) || qpath.includes(p))) return 2
    return 0
  }
  if (!name) return 0
  if (nm === name || id === name) return 3
  if (nm.includes(name) || id.includes(name)) return 2
  if (name.includes(nm) || name.includes(id)) return 1
  return 0
}

// 按名字或路径查一个容器：返回 summary + children。
export function memoryContainer(args = {}) {
  const name = normalizeTerm(args.name)
  const qpath = normalizeTerm(args.path).replace(/\\/g, '/').replace(/\/+$/, '')
  if (!name && !qpath) return { found: false, error: '给 name 或 path 其中一个' }
  let items = []
  try { items = loadContainers() } catch { items = [] }
  if (!items.length) return { found: false, reason: 'containers.jsonl 还没生成或为空', name: args.name || '', path: args.path || '' }
  let best = null
  let bestScore = 0
  for (const item of items) {
    const score = containerMatchScore(item, name, qpath)
    if (score > bestScore) { best = item; bestScore = score }
  }
  if (!best) return { found: false, name: args.name || '', path: args.path || '', hint: '没这个容器；试试 memory_containers 列全部' }
  const children = Array.isArray(best.children) ? best.children : []
  return {
    found: true,
    id: best.id || '',
    name: best.name || '',
    kind: best.kind || '',
    path: best.path || '',
    summary: best.summary || '',
    children,
    childCount: children.length,
    updated: best.updated || ''
  }
}

// 列全部容器（只给 name + summary 一行），可按 kind 过滤。
export function memoryContainers(args = {}) {
  const kind = normalizeTerm(args.kind)
  let items = []
  try { items = loadContainers() } catch { items = [] }
  if (kind) items = items.filter((x) => normalizeTerm(x.kind) === kind)
  const list = items.map((x) => ({
    name: x.name || x.id || '',
    kind: x.kind || '',
    summary: x.summary || '',
    path: x.path || ''
  }))
  return { total: list.length, kind: args.kind || '', items: list }
}

export function health() {
  const checks = []
  let groups = 0
  try {
    const tags = loadTags()
    groups = tags.groups.length
    checks.push({ name: 'tags', ok: groups > 0, groups, source: tags.source })
  } catch (err) {
    checks.push({ name: 'tags', ok: false, error: String(err?.message || err) })
  }

  let searchAvailable = false
  try {
    const tags = loadTags()
    const expanded = expandQuery('清理', tags.groups)
    searchAvailable = fs.existsSync(searchRoot()) && expanded.length > 1
    checks.push({ name: 'search', ok: searchAvailable })
  } catch (err) {
    checks.push({ name: 'search', ok: false, error: String(err?.message || err) })
  }

  const ok = checks.every((c) => c.ok)
  writeHealth(ok, checks)
  return { ok, groups, searchAvailable, lastQueryMs, at: new Date().toISOString(), checks }
}

export const selfCheck = health

// ---------- 挂到宿主 ----------

export function apply(ctx) {
  try {
    ctx.inject(['tools'], (toolCtx) => {
      try {
        toolCtx.tools.register({
          name: 'memory_search',
          description:
            '记忆联想检索：按词表把 query 扩成同义词组，在 <workspace>/shared/ 下所有 .md 里做多词 OR 命中，' +
            '返回 [{file,line,text,score}]。只读；绕个说法（如「清盘」）也能找到写「清理」的内容。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '要查的事，随便说；会按词表自动扩同义词' },
              limit: { type: 'integer', description: `返回几条，缺省 8（最多 100）` }
            },
            required: ['query']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memorySearch(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_search 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_tag',
          description:
            '给记忆词表加一组同义词（去重、大小写归一），加完立刻能被 memory_search 用上。' +
            'name 是主词，synonyms 逗号分隔可空，note 是一句话备注。',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '主词，比如「午休」' },
              synonyms: { type: 'string', description: '同义词，逗号分隔，可空' },
              note: { type: 'string', description: '一句话备注，可空' }
            },
            required: ['name']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryTag(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_tag 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_edge',
          description:
            '往因果线里追加一条边（因 → 果），原子写 <causal.jsonl>；tags 用与 memory_search 同一张词表归一/扩词，' +
            '记完 memory_chain 就能顺着这条线把前因后果拎出来。source 可写出处（如「任务.md#L37」）。',
          parameters: {
            type: 'object',
            properties: {
              cause: { type: 'string', description: '因，谁来引起，比如「上下文满了」' },
              effect: { type: 'string', description: '果，导致什么，比如「先写交接」' },
              tags: { type: 'string', description: '标签，逗号分隔，可空；按词表自动扩同义' },
              source: { type: 'string', description: '出处，可空，比如「任务.md#L37」' }
            },
            required: ['cause', 'effect']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryEdge(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_edge 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_chain',
          description:
            '因果线联想：先用词表扩 query 的同义词，命中 tags/cause/effect，再沿因/果向上下游展开 depth 层，' +
            '按因果顺序串成一条线（因 → 果），附 shared/ 里 memory_search 命中的句子作旁证。任主题都行（省钱、翻身、出图…）。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '想理清的主题，随便说；会按词表自动扩同义词' },
              depth: { type: 'integer', description: '上下游展开几层，缺省 2，上限 4' }
            },
            required: ['query']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryChain(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_chain 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_cluster',
          description:
            '往词团库里追加/合并一个词团：把同义、近义、缩写、别称归成一组，可挂因果边 id 或标签。' +
            '同名自动合并（词取并集），首次使用会用词表里现成的同义组自动建团。',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '词团名，比如「省钱」' },
              terms: { type: 'string', description: '团里的词，逗号分隔，比如「省钱,压缩,归档」' },
              note: { type: 'string', description: '一句话备注，可空' },
              link: { type: 'string', description: '挂到哪些事件上：边 id 或标签，逗号分隔，可空' }
            },
            required: ['name']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryCluster(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_cluster 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_holdings',
          description:
            '查人物状态与互动：谁现在拿着什么、以前拿过什么、跟谁做过什么（买/给/借/偷/用/帮…）。' +
            '按人查传 who，按物查传 what，按类别查传 kind；带 since/until 可按时间筛（ISO 日期）。' +
            '数据读 holdings.json 与 interactions.jsonl。',
          parameters: {
            type: 'object',
            properties: {
              who: { type: 'string', description: '人名（可空）' },
              what: { type: 'string', description: '物品或事件名（可空）' },
              kind: { type: 'string', description: 'person / item / event / place（可空）' },
              since: { type: 'string', description: '起始时间，ISO 日期或 yyyy-mm-dd（可空）' },
              until: { type: 'string', description: '结束时间（可空）' },
              limit: { type: 'integer', description: '互动最多几条，缺省 20' }
            },
            required: []
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            const a = args || {}
            const fs = await import('node:fs')
            const dir = path.join(HOME, '.dsh', 'memory-index')
            const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch { return d } }
            const readLines = (f) => {
              try {
                return fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
              } catch { return [] }
            }
            const inTime = (iso) => {
              if (!iso) return true
              const t = String(iso).slice(0, 10)
              if (a.since && t < String(a.since).slice(0, 10)) return false
              if (a.until && t > String(a.until).slice(0, 10)) return false
              return true
            }
            const state = readJson('holdings.json', { people: {} })
            const people = Object.entries(state.people || {})
              .filter(([, p]) => !a.who || p.name === a.who)
              .map(([code, p]) => ({ code, name: p.name, current: p.current || [], past: p.past || [] }))
            const interactions = readLines('interactions.jsonl')
              .filter((r) => (!a.who || r.who === a.who) && (!a.what || String(r.what || '').includes(a.what)) && (!a.kind || r.kind === a.kind) && inTime(r.at))
              .slice(-(Number(a.limit) || 20))
              .reverse()
            {
              const codes = readJson('codes.json', {})
              const flat = Object.entries(codes).flatMap(([t, b]) => Object.entries(b || {}).map(([code, name]) => ({ t, code, name })))
              const wc = a.who ? (flat.find((x) => x.name === a.who)?.code || '') : ''
              const edges = readLines('causal.jsonl')
                .filter((e) => {
                  if (a.who && e.who !== wc && e.who !== a.who && !(e.tags || []).includes(wc)) return false
                  if (a.what && !String(e.what || '').includes(a.what) && !String(e.cause || '').includes(a.what)) return false
                  return inTime(e.ts)
                })
                .slice(-(Number(a.limit) || 20))
                .reverse()
              return { ok: true, people, interactions, edges, counts: { people: people.length, interactions: interactions.length, edges: edges.length } }
            }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_holdings 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_related',
          description:
            '联想总入口：一次返回命中的词团、因果线（含根因/末端果）、shared/ 里最像的句子（字符重叠，本地算）、相似事件。' +
            '问「省钱方案」「翻身怎么做」这类事用它，同一个主题的前因后果和相近说法一起拎出来。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '想联想的事，随便说' },
              limit: { type: 'integer', description: '相似句返回几条，缺省 8（最多 100）' }
            },
            required: ['query']
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryRelated(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_related 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_container',
          description:
            '查一个容器（目录、插件、表格、记忆枝、关键文件）里面有什么：按 name 或 path 找，返回一句话 summary 和 children 清单。' +
            '数据读 <containers.jsonl>，文件不存在时返回 found:false，不报错。',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '容器名，比如「shared/资料」或 dsh-misa-soul' },
              path: { type: 'string', description: '容器路径（可选，与 name 二选一或同给）' }
            }
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryContainer(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_container 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_containers',
          description:
            '列全部容器索引（name + summary 一行），可按 kind 过滤（目录/插件/表格/记忆枝/文件…）。只读，数据来自 <containers.jsonl>。',
          parameters: {
            type: 'object',
            properties: {
              kind: { type: 'string', description: '只看某一类，比如 目录 / 插件 / 表格 / 记忆枝 / 文件；可空' }
            }
          },
          output: {
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            return memoryContainers(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_containers 失败：${err?.stack || err}`)
      }
    })
  } catch (err) {
    pluginLog(`apply 挂工具失败：${err?.stack || err}`)
  }

  try { health() } catch (err) { pluginLog(`启动自检失败：${err?.message || err}`) }
}
