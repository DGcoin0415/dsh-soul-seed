// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'
// 2026-12-11 边权（借 dsh-forget-me-not 的强化思路）：因果边被查到一次就加固一次，
// 长期没人用的自然变淡。状态存在 misa-soul 的 mem-state.json，跟记忆片段共用一套。
import { keyOf as memKeyOf, strengthOf as memStrength, trustOf as memTrust, reinforce as memReinforce } from '../dsh-misa-soul/lib/mem-state.mjs'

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
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'
import { assocFromLines } from './lib/assoc.mjs'
import { buildVectorIndex, searchVector, vectorIndexStatus } from './lib/vector-index.mjs'
import { bm25Rank, rrfFuse, textKey, stitchContext, pruneFused } from './lib/hybrid.mjs'
import { sleepConsolidate, readSleepReport } from './lib/sleep-consolidate.mjs'
import { runNightJob, nightJobDoneToday } from './lib/night-job.mjs'
import { loadTune } from './lib/eval-tune.mjs'
import { listEdges, edgeStats } from './lib/edges.mjs'
import { droppedRecall } from './lib/dropped-recall.mjs'
import { recordHit } from './lib/recall-hits.mjs'
import { runSelfAudit } from './lib/self-audit.mjs'
import { sessionRecall } from './lib/session-recall.mjs'
import { currentFacts, allFacts, factStats, annotateHits, upsertFact } from './lib/fact-slots.mjs'
import { upsertObject, locateObject, noteObjectEvent, objectsInText, listObjects, objectStats } from './lib/objects.mjs'
import { deriveAll } from './lib/derive.mjs'
import { findConflicts, applyInvalidation } from './lib/supersede.mjs'
import { buildAliasIndex, peopleInText, attachWhoIds } from './lib/people-link.mjs'
import { graphStats, findPath } from './lib/normalize.mjs'
import { rerank, denyGuard } from './lib/rerank.mjs'
import { matchCausalSeedTerms, scoreCandidates, causalExpand, autoLinkRecords } from './lib/funnel.mjs'
import { embedText, embedBatch, cosine } from './lib/embed.mjs'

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
export function expandQuery(query, groups, opts = {}) {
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
    // 2026-12-04：中文没有空格，整句当一个词去 substring 匹配等于查不到
    // （实测「汤团今天走路晃悠悠的 是不是太胖了」只出 3 个词、命中 0 行）。
    // 这里补 2 字滑窗，跟评测脚本 v8 的口径一致，只走「词表一组都没命中」这条退路。
    const cjk = q.replace(/[^\u4e00-\u9fff]/g, '')
    for (let i = 0; i + 2 <= cjk.length; i++) terms.add(cjk.slice(i, i + 2))
  }
  // 2026-12-04：时间感知扩词（LongMemEval 的 time-aware query expansion 那套）。
  // 问句里有「后天/下周/月底」这类相对时间时，按题目给自己的 now 换算成具体日期，
  // 日期串也进检索词——历史里写的是「9月7日」，不是「后天」。
  for (const t of timeTerms(query, opts?.now)) terms.add(t)
  // 2026-12-04 master 定：别名归一——同一人/物的不同叫法都进检索词（团子→汤团、朵儿→米朵）
  try {
    const alias = loadAliases()
    for (const [aliasName, canon] of Object.entries(alias)) {
      if (q.includes(aliasName) || q.includes(canon)) {
        terms.add(aliasName)
        terms.add(canon)
      }
    }
  } catch (err) {
    pluginLog(`expandQuery 别名归一失败：${err?.message || err}`)
  }
  return [...terms]
}
export function timeTerms(query, nowISO) {
  const out = new Set()
  const raw = String(query || '')
  if (!nowISO) return out
  const s = String(nowISO)
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!ymd) return out
  const base = new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T00:00:00Z`)
  if (Number.isNaN(base.getTime())) return out
  const push = (d) => {
    const y = d.getUTCFullYear()
    const m = d.getUTCMonth() + 1
    const day = d.getUTCDate()
    out.add(`${m}月${day}日`)
    out.add(`${m}月${day}号`)
    out.add(`${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
    out.add(`${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
  }
  const shift = (n) => push(new Date(base.getTime() + n * 86400e3))
  if (/大后天/.test(raw)) shift(3)
  else if (/后天/.test(raw)) shift(2)
  else if (/明天|明日/.test(raw)) shift(1)
  else if (/今天|今日|今晚/.test(raw)) shift(0)
  else if (/大前天/.test(raw)) shift(-3)
  else if (/前天/.test(raw)) shift(-2)
  else if (/昨天|昨日/.test(raw)) shift(-1)
  // 周X / 下周X：本周从今天算起，下周 +7
  const wk = raw.match(/(下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])/)
  if (wk) {
    const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }
    const target = map[wk[2]]
    let delta = (target - base.getUTCDay() + 7) % 7
    if (wk[1] === '下') delta += 7
    shift(delta)
  }
  if (/月底/.test(raw)) push(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)))
  if (/下个?月/.test(raw)) push(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 1)))
  // 问句里本来就写死的「9月7日」「9月7号」
  for (const m of raw.matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g)) {
    const mm = Number(m[1])
    const dd = Number(m[2])
    const y = base.getUTCFullYear()
    out.add(`${mm}月${dd}日`)
    out.add(`${mm}月${dd}号`)
    out.add(`${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)
    out.add(`${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`)
  }
  return out
}

// ---------- 检索 ----------

// 压缩过的记忆页（.md.enc.zst）在检索时透明解码，调用方不用手工解压（2026-12-07）
export function readSharedText(file) {
  if (/\.enc\.md$/i.test(file)) { try { const raw=fs.readFileSync(file,'utf8'); const ls=raw.split('\n'); if(ls[0]!=='#ENC-READABLE v1') return ''; const dict=[]; let i=2; for(;i<ls.length;i++){ if(ls[i]==='#BODY'){i++;break} const m=/^(\d+)\t(.*)$/.exec(ls[i]); if(m) dict[Number(m[1])-1]=m[2] } const re=new RegExp('\u0001(\\d+)\u0001','g'); return ls.slice(i).join('\n').replace(re,(_,n)=>dict[Number(n)-1]??'') } catch { return '' } }
  if (/\.enc\.zst$/i.test(file)) {
    try {
      const obj = JSON.parse(zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8'))
      const re = new RegExp('\u0001(\\d+)\u0001', 'g')
      return (obj.lines || [])
        .map((l) => (typeof l === 'string' ? l.replace(re, (_, n) => (obj.dict && obj.dict[Number(n) - 1]) ?? '') : l))
        .join('\n')
        .replace(/^\uFEFF/, '')
    } catch (err) {
      pluginLog(`压缩页解不开，跳过：${file}（${err?.message || err}）`)
      return ''
    }
  }
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
}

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
      } else if (entry.isFile() && /(\.md|\.enc\.zst|\.enc\.md)$/i.test(entry.name)) {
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
// ---------- 状态过滤 + 召回账（2026-12-04 并自抽屉） ----------
// 卡片状态由 dsh-misa-soul 的 status.mjs 写：shared/记忆/卡片状态.json
// 召回账写 state/recall.jsonl（只记摘要，不记原文，3MB 轮转）

function statusMap() {
  try {
    const file = path.join(workspaceDir(), 'shared', '记忆', '卡片状态.json')
    return JSON.parse(fs.readFileSync(file, 'utf8')) || {}
  } catch {
    return {}
  }
}

function statusOfFile(fileLabel, map) {
  const label = String(fileLabel || '').replace(/\\/g, '/').replace(/^shared\//, '')
  for (const [key, val] of Object.entries(map)) {
    const k = String(key).replace(/\\/g, '/').replace(/^shared\//, '')
    if (k === label || label.endsWith(`/${k}`) || k.endsWith(`/${label}`)) return val?.status || 'active'
  }
  return 'active'
}

function writeRecall(rec) {
  try {
    const dir = path.join(workspaceDir(), 'state')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'recall.jsonl')
    try {
      const st = fs.statSync(file)
      if (st.size > 3 * 1024 * 1024) fs.renameSync(file, `${file}.1`)
    } catch { /* 还没有账本 */ }
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...rec })}\n`, 'utf8')
  } catch { /* 账本写不进去不影响检索 */ }
}

/** 分层：按来源判 goal/fact/code（学 CognitiveCanvas 的 HSFG 三分，2026-12-05 master 定）。 */
export function tierOf(file = '') {
  const p = String(file).replace(/\\/g, '/').toLowerCase()
  if (/任务\.md|接续\.md|现在\.md|计划|todo|待办/.test(p)) return 'goal'
  if (/插件|代码|编程|工程|\.mjs$|\.js$|骨架/.test(p)) return 'code'
  return 'fact'
}

export function memorySearch(args = {}) {
  const started = Date.now()
  try {
    const query = String(args.query == null ? '' : args.query).trim()
    if (!query) return { ok: false, error: 'query 不能为空' }

    const cfg = readConfig()
    const tags = loadTags()
    const terms = expandQuery(query, tags.groups, { now: args.now })
    // 2026-12-16 沙漏粗筛：允许调用方把因果 tags 扩出来的词并进来
    if (Array.isArray(args.extraTerms)) {
      for (const extra of args.extraTerms) {
        const n = normalizeTerm(extra)
        if (n && !terms.includes(n)) terms.push(n)
      }
    }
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
        const text = readSharedText(file)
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
            score: round2(hit.hits * 2 + fileBonus),
            tier: tierOf(file)
          })
        }
      } catch (err) {
        pluginLog(`读文件失败，跳过：${file}（${err?.message || err}）`)
      }
    }

    results.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line)
    lastQueryMs = Date.now() - started
    const limit = clampLimit(args.limit, cfg)

    // 被取代的不出、待确认的只在问到时出
    const smap = statusMap()
    const kept = []
    const dropped = []
    for (const r of results) {
      const st = statusOfFile(r.file, smap)
      if (st === 'superseded') { dropped.push({ file: r.file, status: st }); continue }
      if (st === 'pending' && !/待确认|pending/i.test(query)) { dropped.push({ file: r.file, status: st }); continue }
      kept.push(r)
    }

    const wantTier = String(args.tier || '').trim()
    const byTier = wantTier ? kept.filter((r) => r.tier === wantTier) : kept
    const top = byTier.slice(0, limit)
    writeRecall({
      query,
      terms: terms.slice(0, 12),
      count: kept.length,
      dropped: dropped.slice(0, 10),
      hits: top.map((r) => ({ file: r.file, line: r.line, score: r.score })),
      files: files.length,
      ms: lastQueryMs,
    })

    // 2026-12-05 master 定：主库结果不够时补搜「被裁归档」（slim-context 的 dropped），
    // 让检索一条路——裁掉的内容不用另开 memory_sessions 才能找。
    let droppedHits = []
    try {
      if (top.length < limit) {
        const d = droppedRecall({ query, limit: limit - top.length })
        // 统一字段：跟主库结果一样有 file/line/text/score，调用方不用分两套
        droppedHits = (d.results || []).map((r, i) => ({
          file: String(r.file || 'dropped'),
          line: Number(r.line) || 0,
          text: String(r.snippet || r.text || ''),
          score: Number(r.score) || 1,
          source: 'dropped'
        }))
      }
    } catch {
      // dropped 搜索失败不影响主库结果
    }
    return {
      ok: true,
      query,
      expanded: terms.slice(0, 40),
      terms: terms.length,
      files: files.length,
      count: kept.length,
      droppedByStatus: dropped.length,
      droppedHits: droppedHits.length,
      tookMs: lastQueryMs,
      results: [...top, ...droppedHits]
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
      // 时间有效性（2026-12-04）：旧边没这两个字段，读时按「记录时间即生效、永不失效」兼容
      validAt: String(obj.validAt == null ? (obj.ts == null ? '' : obj.ts) : obj.validAt).trim(),
      invalidAt: String(obj.invalidAt == null ? '' : obj.invalidAt).trim(),
      cause: decodeEdgeText(cause),
      effect: decodeEdgeText(effect),
      tags: normalizeGroup(splitList(obj.tags)),
      source: String(obj.source == null ? '' : obj.source).trim(),
      // 互动三层（2026-12-02 master 定）：谁 · 对什么 · 在哪
      who: String(obj.who == null ? '' : obj.who).trim(),
      what: String(obj.what == null ? '' : obj.what).trim(),
      place: String(obj.place == null ? '' : obj.place).trim(),
      // 2026-12-08：推理要用的字段也得读出来，否则库里存了也白存——
      // whoId 就因为这处白名单漏了，memory_net 里 withWho 一直是 0（实测）。
      whoId: String(obj.whoId == null ? '' : obj.whoId).trim(),
      rel: String(obj.rel == null ? '' : obj.rel).trim(),
      connective: String(obj.connective == null ? '' : obj.connective).trim(),
      quote: String(obj.quote == null ? '' : obj.quote).trim(),
      objs: Array.isArray(obj.objs) ? obj.objs : [],
      derived: obj.derived === true,
      auto: obj.auto === true,
      rule: String(obj.rule == null ? '' : obj.rule).trim(),
      via: Array.isArray(obj.via) ? obj.via : [],
      confidence: typeof obj.confidence === 'number' ? obj.confidence : null,
      invalidReason: String(obj.invalidReason == null ? '' : obj.invalidReason).trim(),
      supersededBy: String(obj.supersededBy == null ? '' : obj.supersededBy).trim()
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
    // 标失效（2026-12-04，学 graphiti）：retire=边 id，只把那条的 invalidAt 写上，不删行。
    // 用法：memory_edge {retire:"e-xxx"} 或 {retire:"e-xxx", reason:"搬新家后旧地址作废"}
    if (args.retire) {
      const wantId = String(args.retire).trim()
      const loaded = loadEdges()
      const target = loaded.edges.find((e) => e.id === wantId)
      if (!target) return { ok: false, error: `没找到边 ${wantId}` }
      if (target.invalidAt) return { ok: true, already: true, id: wantId, invalidAt: target.invalidAt }
      const when = localIso()
      const reason = String(args.reason == null ? '' : args.reason).trim()
      let text = ''
      try { text = fs.readFileSync(loaded.file, 'utf8') } catch { return { ok: false, error: '读不到因果文件' } }
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const t = lines[i].trim()
        if (!t) continue
        try {
          const obj = JSON.parse(t)
          if (obj && obj.id === wantId) {
            obj.invalidAt = when
            if (reason) obj.invalidReason = reason
            lines[i] = JSON.stringify(obj)
          }
        } catch { /* 坏行原样留着 */ }
      }
      atomicWriteFile(loaded.file, lines.join('\n'))
      pluginLog(`memory_edge 标失效：${wantId}（${reason || '无原因'}）`)
      return { ok: true, id: wantId, invalidAt: when, reason }
    }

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

    const nowIso = localIso()
    // 2026-12-08：rel/quote/connective 是「判据」，从抽取时就带着，一起落盘。
    // 没有它们，以后想重判类别只能靠边片段猜——1201 条 sequence 里 961 条就是这么废掉的。
    const rel = String(args.rel == null ? '' : args.rel).trim()
    const quote = String(args.quote == null ? '' : args.quote).trim()
    const connective = String(args.connective == null ? '' : args.connective).trim()
    const record = {
      id: `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ts: nowIso,
      // 时间有效性（2026-12-04 学 graphiti，master 定）：validAt=这条边何时起为真，
      // invalidAt=何时失效（null=还成立）。冲突不删边，只标失效，旧事能追溯。
      validAt: nowIso,
      invalidAt: null,
      cause,
      effect,
      tags: autoTags,
      source: String(args.source == null ? '' : args.source).trim(),
      who,
      what,
      place,
      ...(rel ? { rel } : {}),
      ...(connective ? { connective } : {}),
      ...(quote ? { quote: quote.slice(0, 400) } : {})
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
    // 只数人工/抽取的因果边；auto-link 自动挂的关联边不占这个计数（保持原返回语义）
    const userEdgeCount = loaded.edges.filter((e) => !e.auto).length + 1
    pluginLog(`memory_edge 加了一条（${cause} → ${effect}），现有 ${userEdgeCount} 条`)

    // 2026-12-16 沙漏·A-MEM 写入自动挂边：新边跟旧边匹配词表/字面相似度，自动补关联边
    // （derived:true / auto:true / rel:'auto-assoc'，避免重复；失败不影响原写入）
    let autoLinked = 0
    try {
      const autoRecs = autoLinkRecords({
        text: cause,
        matchText: `${cause} ${effect} ${autoTags.join(' ')}`,
        tags: autoTags,
        edges: loaded.edges,
      })
      if (autoRecs.length) {
        let prev2 = ''
        try { prev2 = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') } catch (e2) { if (e2?.code !== 'ENOENT') throw e2 }
        if (prev2 && !prev2.endsWith('\n')) prev2 += '\n'
        atomicWriteFile(file, `${prev2}${autoRecs.map((r) => JSON.stringify(r)).join('\n')}\n`)
        autoLinked = autoRecs.length
        pluginLog(`写入自动挂边 ${autoLinked} 条（${cause}）`)
      }
    } catch (err) {
      pluginLog(`写入自动挂边失败（不影响写入）：${err?.message || err}`)
    }

    return {
      ok: true,
      edges: userEdgeCount,
      id: record.id,
      edge: record,
      autoLinked,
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
    // 失效边默认不进联想链（2026-12-04）：带了 includeRetired:true 才一起看
    const edges = args.includeRetired ? loaded.edges : loaded.edges.filter((e) => !e.invalidAt)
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
    // 2026-12-11 边权：每条边带 strength / trust（跟记忆片段同一套状态），
    // 被查到的边后面会 reinforce，长期不用的自然变淡——但永远不删，只降权。
    const chain = ordered.map((e) => {
      const k = memKeyOf('causal.jsonl', `${e.cause}→${e.effect}`)
      return {
        cause: e.cause,
        effect: e.effect,
        tags: e.tags || [],
        source: e.source,
        at: e.ts,
        id: e.id,
        strength: Number(memStrength(k).toFixed(3)),
        trust: memTrust(k),
      }
    })
    // 被这次查询用到的前 5 条，算一次「复习」；有争议/已作废的不强化
    try {
      for (const c of chain.slice(0, 5)) {
        if (c.trust === 'disputed' || c.trust === 'superseded') continue
        memReinforce(memKeyOf('causal.jsonl', `${c.cause}→${c.effect}`))
      }
    } catch {
      /* 强化失败不影响返回 */
    }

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
      raw = readSharedText(file)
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
// ---------- 事实块（2026-12-04 master 定）：版本链 / 谁说的 / 日期 / 缺口 ----------
// 只做机械抽取，不下结论；结论留给模型。行格式约定：`- <ISO时间> 用户：…` / `- <ISO时间> 助手：…`
const MONEY_RE = /(\d+(?:\.\d+)?)\s*(元|块|贝)/g
const WEIGHT_RE = /(\d+(?:\.\d+)?)\s*(斤|两|公斤)/g
// 中文数字（一百二 / 八斤半 / 两百）—— 只说数字的对话里全是这种写法，不认就抽不到
const CN_NUM = '[零一二三四五六七八九十百千万两]{1,6}(?:点[零一二三四五六七八九]{1,3})?半?'
const CN_MONEY_RE = new RegExp(`(${CN_NUM})\\s*(元|块|贝)`, 'g')
const CN_WEIGHT_RE = new RegExp(`(${CN_NUM})\\s*(斤|两|公斤)`, 'g')
const TIME_HEAD_RE = /^-\s*(\d{4}-\d{2}-\d{2}T[\d:+.-]+)/

function lineTime(line) {
  const m = String(line || '').match(TIME_HEAD_RE)
  return m ? m[1] : ''
}
function lineSpeaker(line) {
  const s = String(line || '')
  if (/用户：/.test(s)) return 'user'
  if (/助手：/.test(s)) return 'assistant'
  return 'other'
}
function lineNature(line) {
  const s = String(line || '')
  if (/说好|约好|打算|计划|准备|回头|明天再|要不要/.test(s)) return 'plan'
  if (/猜|可能|大概|估计|说不定|也许/.test(s)) return 'guess'
  if (/(听|跟|和|对)[^。；]{0,6}(说|讲)|转述|告诉我/.test(s)) return 'relay'
  if (/已经|还了|结了|退了|换成|改成|撤了|取消了/.test(s)) return 'fact'
  return 'fact'
}

/** 从命中行里抽事实块；抽不到就返回空结构，绝不抛 */
import { resolveRelative, normalizeUnit, extractEvents, resolveKinship, findKinship, loadAliases } from './lib/tables.mjs'

const PRONOUN_STOP = /^(今天|昨天|明天|现在|然后|就是|这个|那个|我们|你们|他们|她们|什么|怎么|因为|所以|但是|时候|已经|可以|一个|没有|这样|那样|自己)$/
/** 指代补全（2026-12-04 master 定）：问句里有「她/他/它/这事」，从命中行里捞出最近出现的人名补进检索 */
export function resolvePronouns(query, lines) {
  const q = String(query || '')
  if (!/[她他它这那]/.test(q)) return []
  const arr = (Array.isArray(lines) ? lines : []).map((l) => String(l || ''))
  const count = new Map()
  for (const t of arr.slice(0, 40)) {
    const seen = new Set()
    for (const m of t.matchAll(/([\u4e00-\u9fa5]{2,3})(?=说|问|借|还|去|来|买|搬|上班|家|给|让)/g)) {
      const n = m[1]
      if (PRONOUN_STOP.test(n) || seen.has(n)) continue
      if (/[月日天时前后带说借还给让去来买搬]/.test(n)) continue
      seen.add(n)
      count.set(n, (count.get(n) || 0) + 1)
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 3)
}

/** 聚合计数（2026-12-04 master 定）：问「一共/几次/多少次」时，按关键名词数命中去重，不只给 top-20 */
export function aggregateCount(query, lines) {
  const q = String(query || '')
  if (!/(一共|总共|几次|多少次|几回|合计|加起来|攒了|多少件|多少个)/.test(q)) return null
  const arr = (Array.isArray(lines) ? lines : []).map((l) => String(l || '')).filter(Boolean)
  const clean = q.replace(/(一共|总共|几次了|几次|多少次|几回|合计|加起来|多少件|多少个|多少|还记得|记不记得|是不是|有没有|咱|你|我)/g, ' ')
  const keys = [...new Set(clean.match(/[\u4e00-\u9fa5]{2,3}/g) || [])]
    .filter((k) => !PRONOUN_STOP.test(k) && !/^(几次|多少|合计|一共)$/.test(k))
    .slice(0, 3)
  const out = []
  for (const k of keys) {
    const hitRows = arr.filter((t) => t.includes(k))
    if (!hitRows.length) continue
    const dates = new Set()
    for (const t of hitRows) {
      const d = t.match(/\d{4}-\d{2}-\d{2}/)
      if (d) dates.add(d[0])
    }
    out.push({ term: k, hits: hitRows.length, days: dates.size, sample: hitRows.slice(0, 4).map((t) => clip(t, 50)) })
  }
  return out.length ? out : null
}

export function factBlocks(lines, nowISO) {
  const out = { versions: [], claims: [], dates: [], gates: { hasEnough: true, missing: [] }, relative: [], units: [], events: [], kinship: [], twins: [] }
  try {
    const arr = (Array.isArray(lines) ? lines : []).filter(Boolean)
    // 1) 版本链：金额/重量 各成一组，按行时间排
    const groups = new Map()
    for (const line of arr) {
      const t = lineTime(line)
      const push = (attr, value) => {
        if (!groups.has(attr)) groups.set(attr, [])
        groups.get(attr).push({ value, time: t, text: clip(String(line).trim(), 90) })
      }
      const CN = '[零一二三四五六七八九十百千万两]{1,6}'
      for (const m of line.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?|${CN})\\s*(元|块|贝)`, 'g'))) push('amount', `${m[1]}${m[2]}`)
      for (const m of line.matchAll(new RegExp(`(?:借|给|还|垫|转|收|欠|塞|付|交|花|赚|卖|补|退|多塞|多给)[了]?(${CN})`, 'g'))) push('amount', m[1])
      for (const m of line.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?|${CN})\\s*(斤|两|公斤)(半)?`, 'g'))) push('weight', `${m[1]}${m[2]}${m[3] || ''}`)
    }
    for (const [attr, vals] of groups) {
      const sorted = vals.slice().sort((a, b) => String(a.time).localeCompare(String(b.time)))
      const latest = sorted[sorted.length - 1]
      const previous = sorted.length > 1 ? sorted[sorted.length - 2] : null
      out.versions.push({ attr, values: sorted.slice(-4), latest, previous })
    }
    // 孪生对照（2026-12-04 master 定）：同一属性出现两版以上，旧/新都留，别只挑一个
    out.twins = out.versions
      .filter((v) => (v.values || []).length >= 2)
      .map((v) => ({
        attr: v.attr,
        previous: v.previous?.value || null,
        prevTime: v.previous?.time || null,
        latest: v.latest?.value || null,
        latestTime: v.latest?.time || null,
      }))
    // 2) 谁说的 + 性质
    for (const line of arr.slice(0, 40)) {
      out.claims.push({ speaker: lineSpeaker(line), nature: lineNature(line), time: lineTime(line), text: clip(String(line).trim(), 80) })
    }
    // 3) 相对时间换算（问句里的）
    const tt = timeTerms('', nowISO)
    for (const d of tt) out.dates.push({ abs: d })
    // 4) 缺口：问句要金额却没有、要日期却没有日期行
    const hasMoney = out.versions.some((v) => v.attr === 'amount')
    const hasDate = arr.some((l) => /\d{4}-\d{2}-\d{2}/.test(l))
    if (!arr.length) { out.gates.hasEnough = false; out.gates.missing.push('没有命中任何记录') }
    else {
      if (!hasMoney) out.gates.missing.push('金额')
      if (!hasDate) out.gates.missing.push('日期')
      if (out.gates.missing.length) out.gates.hasEnough = false
    }
    // 5) 表格接线（2026-12-04 master 定）：相对时间换算、单位折算、事件、族谱
    const seenRel = new Set()
    for (const line of arr) {
      const text = String(line || '')
      if (/(昨天|前天|大前天|明天|后天|大后天|下周|下下周|上周|上上周|月底|月初|季末|上个月|下个月)/.test(text)) {
        const r = resolveRelative(text, nowISO)
        if (r && r.date && !seenRel.has(r.date)) {
          seenRel.add(r.date)
          out.relative.push({ text: clip(text, 60), date: r.date, note: r.note })
        }
      }
      for (const m of text.matchAll(/(\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(斤|公斤|千克|克|两|元|块|角|毛|天|周|个月|小时|分钟)(半)?/g)) {
        const n = normalizeUnit(m[1] + (m[3] ? '半' : ''), m[2])
        if (n) out.units.push({ raw: n.raw, dim: n.dim, base: n.base, value: Math.round(n.value * 1000) / 1000 })
      }
      if (/(爸爸|妈妈|爷爷|奶奶|外公|外婆|老婆|老公|儿子|女儿|舅舅|姑姑|叔叔|兄弟|姐妹)/.test(text)) {
        for (const rk of findKinship(text)) {
          if (!out.kinship.some((x) => x.code === rk.code)) out.kinship.push(rk)
        }
      }
      if (out.events.length < 10) {
        for (const e of extractEvents(text).slice(0, 3)) out.events.push({ ...e, time: lineTime(line), text: clip(String(e.text || ''), 50) })
      }
    }
    out.units = out.units.slice(0, 12)
    out.kinship = out.kinship.slice(0, 6)
    out.events = out.events.slice(0, 10)
  } catch (err) {
    pluginLog(`factBlocks 出错：${err?.message || err}`)
  }
  return out
}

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
    // 联想补强（2026-12-03 从评测搬入）：查询分类 / 状态取代链 / 到期时间槽 / 相对日期 / 实体 / 新旧冲突
    // SOUL_ASSOC=0 可关；失败只记日志，不影响原返回值。
    let assoc = null
    if (process.env.SOUL_ASSOC !== '0') {
      try {
        assoc = assocFromLines(similar.map((s) => s.text), query)
      } catch (err) {
        pluginLog(`memory_related 联想补强失败：${err?.message || err}`)
      }
    }
    // 事实块（2026-12-04 master 定）：拿命中行抽版本链/谁说的/日期/缺口，跟联想一起回
    let facts = { versions: [], claims: [], dates: [], gates: { hasEnough: true, missing: [] } }
    try {
      const hit = memorySearch({ query, limit: clampLimit(40, cfg), now: args.now })
      const lines = (hit?.results || []).map((r) => r.text).concat(similar.map((s) => s.text))
      facts = factBlocks(lines, args.now)
      // 指代补全 + 聚合计数（2026-12-04 master 定）
      facts.pronouns = resolvePronouns(query, lines)
      facts.aggregate = aggregateCount(query, lines)
    } catch (err) {
      pluginLog(`memory_related 抽事实块失败：${err?.message || err}`)
    }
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
      assoc,
      ...facts,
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

// ---------- 沙漏检索（2026-12-16） ----------
// 参考 HippoRAG 2 / A-MEM / Memory in the Age of AI Agents：
//   A 粗筛：词表/关键词/向量先圈候选（因果 tags 命中的词扩词，作为加权因子）
//   B 精排：候选集合里算向量相似度 + 因果命中/邻接加分 - 失效/被取代降权
//   C 扩展：精排前几名作种子，沿 causal.jsonl 多跳（depth 1-2、衰减、PPR 式）补因/果
// 无因果边时走原混合检索路径（优雅退化）。
export async function memoryLookup(args = {}) {
  const q = String(args?.query || '').trim()
  if (!q) return { ok: false, error: 'query 不能为空' }
  const k = Math.min(20, Math.max(1, Number(args?.limit) || 6))
  const strict = loadTune().semanticStrict
  const tags = loadTags()
  const expanded = expandQuery(q, tags.groups)
  let edges = []
  try { edges = loadEdges().edges || [] } catch (e) { pluginLog(`memory_lookup 读因果边失败：${e?.message || e}`) }
  const hasCausal = edges.length > 0
  // A 粗筛：因果 tags 命中词扩词，喂给关键词路
  const seed = hasCausal ? matchCausalSeedTerms(edges, expanded) : { matched: [], extraTerms: [] }
  const [vec, kw] = await Promise.all([
    searchVector(q, Math.max(k * 2, 12)).catch((e) => ({ ok: false, error: String(e?.message || e) })),
    Promise.resolve(memorySearch({ query: q, limit: Math.max(k * 2, 12), extraTerms: seed.extraTerms })),
  ])
  const semHits = vec && vec.ok ? vec.hits : []
  const kwHits = (kw && (kw.results || kw.hits)) || []
  const semList = semHits.map((h) => ({ key: textKey(h.text), text: h.text, meta: { ...h, source: '语义' } }))
  const kwList = kwHits.map((h) => ({ key: textKey(h.text), text: h.text, meta: { ...h, source: '关键词' } }))
  const fused = rrfFuse([{ source: '语义', hits: semList }, { source: '关键词', hits: kwList }])
  if (!fused.length) {
    return {
      ok: true,
      mode: '无命中',
      query: q,
      hits: [],
      note: '混合两层（语义+关键词）都没命中；长文可试 soul rag-recall，原会话可试 memory_sessions',
    }
  }
  // 轻量重排：BM25 和 RRF 分混合（本地、不调模型）
  const bm = bm25Rank(q, fused.map((f) => f.text))
  const maxBm = bm.length ? bm[0].score : 1
  for (const b of bm) fused[b.index].rerank = b.score / maxBm
  fused.sort((a, b) => (b.rrf + 0.3 * (b.rerank || 0)) - (a.rrf + 0.3 * (a.rerank || 0)))
  // 多轮拼接：前 3 条关键词命中补相邻行上下文
  for (const f of fused.slice(0, 3)) {
    if (f.meta && f.meta.file && f.meta.line) Object.assign(f, stitchContext(f, { base: searchRoot() }))
  }
  let picked = pruneFused(fused, { limit: k })
  let expansions = []
  let funnelNote = ''
  if (!hasCausal) {
    // 无因果边：退回原行为（rerank → 打标 → 弃答判断）
    try {
      const reranked = await rerank(q, picked.map((f) => ({ text: f.text, meta: f.meta, rrf: f.rrf, sources: f.sources, key: f.key })))
      if (reranked.length) picked = reranked
    } catch { /* 精排失败用原序 */ }
    try { picked = annotateHits(picked) } catch { /* 打标失败不影响结果 */ }
    funnelNote = '无因果边，沙漏退化为原混合检索'
  } else {
    // B 精排：向量相似度（语义路给分，缺的用 bge-m3 补）+ 因果命中/邻接 + 失效/被取代降权
    const semByKey = new Map(semHits.map((h) => [textKey(h.text), Number(h.score) || 0]))
    for (const f of picked) {
      const key = f.key || textKey(f.text)
      let vs = semByKey.get(key)
      if (vs == null) {
        for (const [sk, sv] of semByKey) {
          if (sk && (sk.includes(key) || key.includes(sk))) { vs = sv; break }
        }
      }
      if (Number.isFinite(vs)) f.vecScore = vs
    }
    const missing = picked.filter((f) => !Number.isFinite(f.vecScore)).slice(0, 8)
    if (missing.length) {
      try {
        const qv = await embedText(q)
        if (qv) {
          const vecs = await embedBatch(missing.map((f) => f.text))
          if (vecs) missing.forEach((f, i) => { f.vecScore = cosine(qv, vecs[i]) })
        }
      } catch { /* 嵌入不通：vecScore 留空，其余几路照常排序 */ }
    }
    try { picked = annotateHits(picked) } catch { /* 打标失败不影响 */ }
    picked = scoreCandidates(picked, { edges, expanded })
    // C 扩展：精排前 3 名作种子，沿因果边多跳补因/果（PPR 式衰减）
    const seedHits = picked.slice(0, Math.min(3, picked.length)).map((f) => ({
      text: f.text,
      score: Math.max(0.05, Number.isFinite(f.funnelScore) ? f.funnelScore : (Number(f.rrf) || 0.1)),
    }))
    expansions = causalExpand({ seeds: seedHits, edges, depth: 2, decay: 0.5, limit: Math.max(2, Math.min(5, k)) })
    const seen = new Set(picked.map((f) => String(f.text || '').toLowerCase().replace(/[\s，。；：、！？,.;:!?（）()【】\[\]"'“”‘’…—\-_/\\]+/g, '')))
    expansions = expansions.filter((e) => !seen.has(String(e.text || '').toLowerCase().replace(/[\s，。；：、！？,.;:!?（）()【】\[\]"'“”‘’…—\-_/\\]+/g, '')))
    funnelNote = `沙漏：粗筛（因果命中 ${seed.matched.length} 条边、扩词 ${seed.extraTerms.length} 个）→ 精排（向量+因果加权）→ 因果多跳扩展 ${expansions.length} 条`
  }
  const guard = denyGuard(picked)
  const strongSem = semHits.filter((h) => h.score >= strict).length
  const hits = picked.map((f) => ({
    ...f.meta,
    score: round2((Number.isFinite(f.funnelScore) ? f.funnelScore : f.rrf + 0.3 * (f.rerank || 0)) * 100),
    sources: [...(f.sources || [])],
    ...(f.context ? { context: f.context } : {}),
    ...(f.status ? { status: f.status, currentValue: f.currentValue || '', slotNote: f.slotNote || '' } : {}),
    ...(Number.isFinite(f.rerank) ? { rerank: round2(f.rerank * 100) / 100, rerankSource: f.rerankSource || '' } : {}),
    ...(Number.isFinite(f.vecScore) ? { vecScore: round2(f.vecScore) } : {}),
    ...(Number.isFinite(f.causalBoost) ? { causalBoost: f.causalBoost, scoreParts: f.scoreParts } : {}),
  }))
  for (const e of expansions) {
    hits.push({
      text: e.text,
      via: 'causal-hop',
      hop: e.hop,
      direction: e.direction,
      edgeId: e.edgeId,
      fromSeed: e.fromSeed,
      score: round2(e.score * 100),
      sources: ['因果跳'],
    })
  }
  return {
    ok: true,
    mode: hasCausal ? '沙漏' : '混合（无因果边退化）',
    query: q,
    hits,
    note: `RRF 融合：语义 ${semHits.length} 条（强命中 ${strongSem}）、关键词 ${kwHits.length} 条；已做旧状态降权、去重、精排与旧值打标` + (funnelNote ? `；${funnelNote}` : ''),
    answerable: guard.answerable,
    ...(guard.answerable ? {} : { guardNote: `证据偏弱：${guard.reason}。宁可说没把握，也别拿一句「没记清」盖过去` }),
    funnel: {
      stage: hasCausal ? 'sandglass' : 'degenerate',
      causalEdges: edges.length,
      seedEdges: seed.matched.length,
      extraTerms: seed.extraTerms,
      expansions: expansions.length,
    },
  }
}

// ---------- 挂到宿主 ----------

export function apply(ctx) {
  try {
    ctx.inject(['tools'], (toolCtx) => {
      try {
        toolCtx.tools.register({
          name: 'memory_search',
          description:
            '【memory-index·联想检索】 记忆联想检索：按词表把 query 扩成同义词组，在 <workspace>/shared/ 下所有 .md 里做多词 OR 命中，' +
            '返回 [{file,line,text,score}]。只读；绕个说法（如「清盘」）也能找到写「清理」的内容。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '要查的事，随便说；会按词表自动扩同义词' },
              limit: { type: 'integer', description: `返回几条，缺省 8（最多 100）` },
              tier: {
                type: 'string',
                enum: ['goal', 'fact', 'code'],
                description: '只查某一层：goal 任务/计划、fact 事实/资料、code 代码/插件（2026-12-05 加，学 HSFG 三分）'
              }
            },
            required: ['query']
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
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
          name: 'memory_sessions',
          description:
            '【memory-index·会话复查】 直接翻 DSH 的原始会话文件（sessions/*/session.v4.jsonl.zstd）搜关键词，' +
            '绕开挂掉的 session_search；返回命中会话的时间、ID、行号和片段。只读，不动会话文件。' +
            'ws 只搜路径里带这个词的工作区（如 "im"），raw 传 true 返回原始行不截断。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '要翻的词，比如「马桶」「五子棋」' },
              limit: { type: 'integer', description: '每个会话最多报几条，缺省 5（最多 50）' },
              ws: { type: 'string', description: '工作区过滤，路径里带这个词才搜（如 "im"），可空' },
              source: {
                type: 'string',
                enum: ['session', 'dropped', 'both'],
                description: 'session 搜原始会话（默认）；dropped 搜被裁掉的归档（裁剪当场就能查）；both 一起搜（2026-12-05 加）'
              },
              raw: { type: 'boolean', description: 'true 返回原始行不截断' }
            },
            required: ['query']
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            // 2026-12-05：source=session 搜原始会话（默认）；dropped 搜被裁归档（当场能查）；both 都搜
            // 命中的片段记进 recall-hits（给 slim-context 裁剪参考：搜到过的留着）
            const source = String(args?.source || 'session')
            if (source === 'dropped') {
              const r = droppedRecall(args || {})
              for (const h of r.results || []) recordHit({ q: args?.query, src: 'dropped', text: h.snippet || h.text || '' })
              return r
            }
            if (source === 'both') {
              const a = sessionRecall(args || {})
              for (const h of a.results || []) recordHit({ q: args?.query, src: 'session', text: h.snippet || h.text || '' })
              const b = droppedRecall(args || {})
              for (const h of b.results || []) recordHit({ q: args?.query, src: 'dropped', text: h.snippet || h.text || '' })
              return { query: args?.query, session: a, dropped: b }
            }
            const a = sessionRecall(args || {})
            for (const h of a.results || []) recordHit({ q: args?.query, src: 'session', text: h.snippet || h.text || '' })
            return a
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_sessions 失败：${err?.stack || err}`)
      }

      // 语义检索（2026-12-04，master 定：接本地 bge-m3，补关键词漏掉的同义/近义）
      try {
        toolCtx.tools.register({
          name: 'memory_semantic',
          description:
            '【memory-index·语义检索】 按意思找，不按字面找：把 query 转向量，在摘要索引里算相似度（本地 bge-m3，不出网、不花钱）。' +
            '关键词搜不到、或想找「换个说法」的旧事时用它；返回命中条目和相似度。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '想找的事，随便描述' },
              k: { type: 'integer', description: '返回几条，缺省 5（最多 20）' }
            },
            required: ['query']
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            const q = String(args?.query == null ? '' : args.query).trim()
            if (!q) return { ok: false, error: 'query 不能为空' }
            const k = Math.min(20, Math.max(1, Number(args?.k) || 5))
            const r = await searchVector(q, k)
            if (!r.ok) return r
            // 2026-12-05 分层（master 定）：强命中给确定；中低只当线索；都不够就说没有，不硬凑
            // 阈值读 tune.json（夜间评测自动迭代会微调，范围 0.55–0.75）
            // 2026-12-07：命中回写（wasRecalled 之前没人记，检索命中率没底）
            try {
              for (const h of [...strong, ...weak].slice(0, 3)) recordHit({ q, src: 'semantic', text: h.text })
            } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/index.js", e) }

            const tune = loadTune()
            const strongLine = tune.semanticStrict
            const strong = r.hits.filter((h) => h.score >= strongLine)
            const weak = r.hits.filter((h) => h.score >= strongLine - 0.2 && h.score < strongLine)
            if (strong.length) {
              return { ok: true, mode: '确定', count: strong.length, hits: strong, model: r.model, total: r.total }
            }
            if (weak.length) {
              return {
                ok: true,
                mode: '联想（未核实）',
                note: '相似度中低，只当线索，别当事实',
                count: weak.length,
                hits: weak.slice(0, 2),
                model: r.model,
                total: r.total
              }
            }
            return { ok: true, mode: '无命中', count: 0, hits: [], note: '没有足够相似的条目，别硬凑', model: r.model, total: r.total }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_semantic 失败：${err?.stack || err}`)
      }

      // 向量索引维护（建索引 / 看状态）
      try {
        toolCtx.tools.register({
          name: 'memory_vector',
          description:
            '【memory-index·语义索引】 维护摘要索引的向量库：action=build 增量建（Ollama/bge-m3），action=status 看条目数和模型。' +
            '换嵌入模型会自动整份重建。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['build', 'status'], description: 'build 建索引；status 看状态' }
            },
            required: []
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            if (String(args?.action || 'status') === 'build') return buildVectorIndex({})
            return vectorIndexStatus()
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_vector 失败：${err?.stack || err}`)
      }

      // 睡醒整理（2026-12-05，学海马体「睡眠重放」：优先回炉弱的记忆，只出建议不动手）
      try {
        toolCtx.tools.register({
          name: 'memory_sleep',
          description:
            '【memory-index·睡醒整理】 抽样最新条目和全量比相似度，分出「重复候选（可并入）/ 孤岛（可沉底）/ 正常」，写一份建议报告到 memory-index/sleep-report.json。' +
            '只出建议，不删不改任何记忆；跑一次约几十秒（纯本地算余弦，不调模型）。',
          parameters: {
            type: 'object',
            properties: {
              sample: { type: 'integer', description: '抽样最近的几条，缺省 300（10–1000）' },
              dup: { type: 'number', description: '判重复的相似度线，缺省 0.78' },
              orphan: { type: 'number', description: '判孤岛的相似度线，缺省 0.5' },
              action: { type: 'string', enum: ['run', 'report'], description: 'run 跑一轮（默认）；report 看上次报告' }
            },
            required: []
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            if (String(args?.action || 'run') === 'report') {
              const r = readSleepReport()
              return r ? { ok: true, report: r } : { ok: false, error: '还没有报告，先跑一次 action=run' }
            }
            return await sleepConsolidate({ sample: args?.sample, dup: args?.dup, orphan: args?.orphan })
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_sleep 失败：${err?.stack || err}`)
      }

      // 边库查询（2026-12-05 master 定：因果 + 关联读层合并，存储照旧分两个文件）
      try {
        toolCtx.tools.register({
          name: 'memory_edges',
          description:
            '【memory-index·边库】 一次查两种边：因果（谁导致谁，有方向）+ 关联（谁跟谁像，无方向）。' +
            'action=list 按词过滤（q）或按 kind=causal/assoc 只看一种；action=stats 看两边条数。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['list', 'stats'], description: 'list 查边；stats 看统计' },
              q: { type: 'string', description: 'list 用：按词过滤 from/to/tags' },
              direction: { type: 'string', enum: ['up', 'down', 'both'], description: 'list 用：up 反查因（to 命中）；down 正查果（from 命中）；缺省 both' },
              kind: { type: 'string', enum: ['causal', 'assoc'], description: 'list 用：只看某一类边' },
              tag: { type: 'string', description: 'list 用：只要带这个标签的边（如 cause-effect）' },
              excludeTag: { type: 'string', description: 'list 用：排掉带这个标签的边（逆推时填 sequence 可去掉「先A后B」的假因果）' },
              obj: { type: 'string', description: 'list 用：只看跟这个东西有关的边（认物名和别名，物表见 memory_objects）' },
              limit: { type: 'integer', description: 'list 用：返回几条，缺省 20' }
            },
            required: []
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            if (String(args?.action || 'list') === 'stats') return edgeStats()
            return listEdges({ q: args?.q, kind: args?.kind, limit: args?.limit, direction: args?.direction, tag: args?.tag, excludeTag: args?.excludeTag, obj: args?.obj })
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_edges 失败：${err?.stack || err}`)
      }

      // 物表（2026-12-08）：给每个东西一个稳定 id，因果边/实体/事实槽位都挂它，
      // 这样「这物什么时间、谁的、干什么用」三路能交汇。
      try {
        toolCtx.tools.register({
          name: 'memory_objects',
          description:
            '【memory-index·物表】 一个东西：谁的、什么时候到手、干什么用、出现在哪些事上。' +
            'add 登记/合并（同别名自动并一起）；locate 三路交汇（归属+用途+时间线）；' +
            'event 记一次「它出现在某事上」；find 从一段话里认出提到了哪些物；stats 看规模。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['add', 'locate', 'event', 'find', 'list', 'stats'], description: '要做什么' },
              name: { type: 'string', description: 'add 用：东西的名字' },
              aliases: { type: 'array', items: { type: 'string' }, description: 'add 用：别名（车/小电驴）' },
              owner: { type: 'string', description: 'add 用：谁的' },
              since: { type: 'string', description: 'add 用：什么时候到手' },
              usedFor: { type: 'array', items: { type: 'string' }, description: 'add 用：干什么用的' },
              props: { type: 'array', items: { type: 'string' }, description: 'add 用：独有属性（只有它有：「车筐」只有电动车）——判定靠这个，光登记名字等于没登记' },
              neverWith: { type: 'array', items: { type: 'string' }, description: 'add 用：绝不可能有的（「班次」电动车绝不会有）——用来排除误判' },
              note: { type: 'string', description: 'add 用：备注' },
              idOrName: { type: 'string', description: 'locate/event 用：id 或名字或别名' },
              t: { type: 'string', description: 'event 用：时间（YYYY-MM-DD 或原话里的时间）' },
              what: { type: 'string', description: 'event 用：这件事' },
              text: { type: 'string', description: 'find 用：要认物的那段话' },
              q: { type: 'string', description: 'list 用：关键词' },
              limit: { type: 'integer', description: 'list 用：返回几条' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          async execute(args) {
            const action = String(args?.action || 'list')
            if (action === 'stats') return objectStats()
            if (action === 'add') {
              return upsertObject({
                name: args?.name,
                aliases: Array.isArray(args?.aliases) ? args.aliases : [],
                owner: args?.owner,
                since: args?.since,
                usedFor: Array.isArray(args?.usedFor) ? args.usedFor : [],
                props: Array.isArray(args?.props) ? args.props : [],
                neverWith: Array.isArray(args?.neverWith) ? args.neverWith : [],
                note: args?.note,
                src: 'tool'
              })
            }
            if (action === 'locate') return locateObject(args?.idOrName)
            if (action === 'event') return noteObjectEvent(args?.idOrName, { t: args?.t, what: args?.what })
            if (action === 'find') return { ok: true, hits: objectsInText(args?.text) }
            return { ok: true, objects: listObjects({ q: args?.q, limit: Number(args?.limit) || 50 }) }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_objects 失败：${err?.stack || err}`)
      }

      // 推断边（2026-12-08）：A 给 B、B 给 C ⇒ 东西在 C 手上。推出来的边带 derived/via，能回查。
      try {
        toolCtx.tools.register({
          name: 'memory_derive',
          description:
            '【memory-index·推断边】 跑一遍推断，看能推出什么新边：物转移链、承诺没兑现、两跳因果传递。' +
            '推断边带 derived=true 和 via（依据哪几条边），能回查是怎么推的。默认只预览，write=true 才写盘。',
          parameters: {
            type: 'object',
            properties: {
              write: { type: 'boolean', description: 'true 才写进库（默认只预览）' },
              max: { type: 'integer', description: '两跳传递最多推几条（默认 200）' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          execute(args) {
            // loadEdges 给的是 cause/effect，下游模块（derive/normalize）要 from/to，这里统一一下
            const causal = loadEdges()
              .edges.filter((e) => e && !e.invalidAt)
              .map((e) => ({ ...e, from: e.cause, to: e.effect }))
            const r = deriveAll(causal, { max: Number(args?.max) || 200 })
            const summary = { ...r, all: r.all.slice(0, 20) }
            if (args?.write === true && r.all.length) {
              const when = localIso()
              const rows = r.all.map((x) => ({
                id: `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                ts: when,
                validAt: when,
                invalidAt: null,
                ...x
              }))
              const file = loadEdges().file
              let prev = ''
              try {
                prev = fs.readFileSync(file, 'utf8')
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/index.js", e) }
              if (prev && !prev.endsWith('\n')) prev += '\n'
              atomicWriteFile(file, prev + rows.map((r2) => JSON.stringify(r2)).join('\n') + '\n')
              return { ok: true, counts: r.counts, written: rows.length, preview: r.all.slice(0, 10) }
            }
            return { ok: true, counts: r.counts, preview: r.all.slice(0, 10), hint: '加 write:true 才写盘' }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_derive 失败：${err?.stack || err}`)
      }

      // 边的有效期（2026-12-08）：同一件事前后矛盾时，旧边标失效不删
      try {
        toolCtx.tools.register({
          name: 'memory_supersede',
          description:
            '【memory-index·有效期】 扫一遍边库，找出「同一件事前后矛盾」的记录（住址变了、状态相反），' +
            '把旧的标 invalidAt 不删除。默认只预览，write=true 才写。',
          parameters: {
            type: 'object',
            properties: {
              write: { type: 'boolean', description: 'true 才真标失效（默认只预览）' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          execute(args) {
            const loaded = loadEdges()
            const rows = loaded.edges
            const conflicts = findConflicts(rows)
            if (!conflicts.length) return { ok: true, conflicts: 0, note: '没有冲突，不动' }
            if (args?.write !== true) {
              return {
                ok: true,
                conflicts: conflicts.length,
                preview: conflicts.slice(0, 10).map((c) => ({ old: String(c.old.effect || c.old.cause).slice(0, 40), reason: c.reason })),
                hint: '加 write:true 才真标'
              }
            }
            // 真要写：按原文件重读、逐个改（保持其他行不变）
            const want = new Set(conflicts.map((c) => c.old.id))
            const reasonMap = new Map(conflicts.map((c) => [c.old.id, c]))
            const when = localIso()
            const lines = fs.readFileSync(loaded.file, 'utf8').split('\n')
            let n = 0
            for (let i = 0; i < lines.length; i += 1) {
              const t = lines[i].trim()
              if (!t) continue
              try {
                const obj = JSON.parse(t)
                if (obj && want.has(obj.id) && !obj.invalidAt) {
                  obj.invalidAt = when
                  const c = reasonMap.get(obj.id)
                  if (c?.reason) obj.invalidReason = c.reason
                  if (c?.newer?.id) obj.supersededBy = c.newer.id
                  lines[i] = JSON.stringify(obj)
                  n += 1
                }
              } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/index.js", e) }
            }
            atomicWriteFile(loaded.file, lines.join('\n'))
            return { ok: true, conflicts: conflicts.length, invalidated: n }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_supersede 失败：${err?.stack || err}`)
      }

      // 人接边（2026-12-08）：把 who 文本解析成 people.json 的账号
      try {
        toolCtx.tools.register({
          name: 'memory_people',
          description:
            '【memory-index·人】 把边里的「谁」接成账号：who 文本（master/米萨/老王）→ people.json 的 key。' +
            'action=index 看叫法表；who 看一个人的所有边；link 给边补 whoId（write 才写盘）。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['index', 'who', 'link', 'find'], description: '要做什么' },
              name: { type: 'string', description: 'who 用：人名或账号' },
              text: { type: 'string', description: 'find 用：一段话认人' },
              write: { type: 'boolean', description: 'link 用：true 才写盘' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          execute(args) {
            const action = String(args?.action || 'index')
            const idx = buildAliasIndex()
            if (action === 'index') {
              return { ok: true, count: idx.size, alias: [...idx.entries()].map(([a, v]) => ({ alias: a, key: v.key, name: v.name })) }
            }
            if (action === 'find') return { ok: true, hits: peopleInText(args?.text, idx) }
            if (action === 'who') {
              const q = String(args?.name || '').trim()
              const rows = loadEdges().edges.filter((e) => e && (e.who === q || e.whoId === q || (e.who || '').includes(q)))
              return { ok: true, count: rows.length, edges: rows.slice(0, 20).map((e) => ({ from: String(e.cause || '').slice(0, 40), to: String(e.effect || '').slice(0, 40), who: e.who, whoId: e.whoId })) }
            }
            // link
            const loaded2 = loadEdges()
            const rows = loaded2.edges
            const r = attachWhoIds(rows, idx)
            if (args?.write === true) {
              atomicWriteFile(loaded2.file, rows.map((e) => JSON.stringify(e)).join('\n') + '\n')
              return { ok: true, ...r, written: true }
            }
            return { ok: true, ...r, hint: '加 write:true 才写盘' }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_people 失败：${err?.stack || err}`)
      }

      // 因果网体检 + 多跳路径（2026-12-08）
      try {
        toolCtx.tools.register({
          name: 'memory_net',
          description:
            '【memory-index·因果网】 看网有多大连多密（节点/连通块/最大块）；给 from 和 to 就查两点怎么连上的（多跳，走归一图）。',
          parameters: {
            type: 'object',
            properties: {
              from: { type: 'string', description: '查路径用：起点' },
              to: { type: 'string', description: '查路径用：终点' },
              maxHops: { type: 'integer', description: '最多几跳（默认 6）' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          execute(args) {
            const rows = loadEdges().edges
            // 统一字段：loadEdges 用 cause/effect，normalize 用 from/to
            const causal = rows
              .filter((e) => e && !e.invalidAt && !(e.tags || []).includes('sequence'))
              .map((e) => ({ ...e, from: e.cause, to: e.effect }))
            const stats = graphStats(causal)
            const extra = {
              total: rows.length,
              causal: causal.length,
              derived: rows.filter((e) => e.derived).length,
              withWho: rows.filter((e) => e.whoId).length,
              withObj: rows.filter((e) => (e.objs || []).length).length
            }
            const from = String(args?.from || '').trim()
            const to = String(args?.to || '').trim()
            if (!from || !to) return { ok: true, ...stats, ...extra }
            const r = findPath(causal, from, to, { maxHops: Number(args?.maxHops) || 6 })
            return { ok: true, ...stats, ...extra, path: r }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_net 失败：${err?.stack || err}`)
      }

      // 事实槽位（2026-12-08 新，借鉴棱镜 P2）：同一事实多次更新时只回当前值，旧值可追溯
      try {
        toolCtx.tools.register({
          name: 'memory_facts',
          description:
            '【memory-index·事实槽位】 查/记「会变的事实」：住址、手机、模型、端口、称呼、偏好…' +
            '同一槽位新值写入时旧值自动标 superseded（保留 validTo/supersededBy 可追溯），current 只回当前值。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['current', 'history', 'stats', 'set'], description: 'current 当前值；history 含已被取代的；stats 统计；set 写一条' },
              slot: { type: 'string', description: 'current/history/set 用：槽位名，如 住址 / 手机号 / 模型' },
              who: { type: 'string', description: 'set 用：谁的（缺省空 = 通用）' },
              value: { type: 'string', description: 'set 用：新值' },
              q: { type: 'string', description: 'current 用：按关键词过滤' },
              limit: { type: 'integer', description: '返回几条，缺省 50' }
            },
            required: []
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          async execute(args) {
            const action = String(args?.action || 'current')
            if (action === 'stats') return factStats()
            if (action === 'set') {
              const r = upsertFact({ who: args?.who, slot: args?.slot, value: args?.value, source: 'tool' })
              return r
            }
            if (action === 'history') return { ok: true, facts: allFacts({ slot: args?.slot, who: args?.who, limit: Number(args?.limit) || 100 }) }
            return { ok: true, facts: currentFacts({ slot: args?.slot, who: args?.who, q: args?.q, limit: Number(args?.limit) || 50 }) }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_facts 失败：${err?.stack || err}`)
      }
      // 记忆统一检索（2026-12-05 master 定）：先摘要向量，没强命中再摘要关键词；两层都空就明说，并给下一步
      try {
        toolCtx.tools.register({
          name: 'memory_lookup',
          description:
            '【memory-index·统一检索】 沙漏检索：A 粗筛（词表/关键词/向量 + 因果 tags 扩词加权）→ B 精排（向量相似度 + 因果命中/邻接加分 - 失效/被取代降权）' +
            '→ C 因果多跳扩展（沿 causal.jsonl 补因/果，标 via:causal-hop）；无因果边时退化为原混合检索。' +
            '两层都没命中就明说，并提示下一步（长文语义用 soul rag-recall、原始会话用 memory_sessions）。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '要查的事，随便描述' },
              limit: { type: 'integer', description: '返回几条，缺省 6' }
            },
            required: ['query']
          },
          output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
          async execute(args) {
            return memoryLookup(args || {})
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_lookup 失败：${err?.stack || err}`)
      }

      // 整体自检（2026-12-05 master 定：说「自检一下自己」就跑这个，跟文件自检/加载自检分开）
      try {
        toolCtx.tools.register({
          name: 'self_audit',
          description:
            '【memory-index·整体自检】 master 说「自检一下自己」时跑这个：查整套系统本身——插件盘子、工具名重复、' +
            '规则重复、任务积压，出优化/合并/维修建议。跟 selfcheck（查文件环境）和 check-loaded（查重载）分开。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute() {
            return runSelfAudit()
          }
        })
      } catch (err) {
        pluginLog(`注册 self_audit 失败：${err?.stack || err}`)
      }

      // 写前查重（2026-12-05 master 定：新记忆写进去之前先算向量相似度，别攒重复）
      try {
        toolCtx.tools.register({
          name: 'memory_dup',
          description:
            '【memory-index·写前查重】 给一段要写的新记忆，算它跟摘要索引的向量相似度：≥阈值就说明已经有了，别再写新的，改成给旧条目加引用。' +
            '写记忆（soul note / interact / 追加索引）之前先跑它。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '要写的新记忆原文' },
              threshold: { type: 'number', description: '判重复的相似度线，缺省 0.65（bge-m3 中文短句实测：相关 0.65–0.72，无关 0.45–0.52）' },
              k: { type: 'integer', description: '返回几条相近的，缺省 3（最多 10）' }
            },
            required: ['text']
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
          },
          async execute(args) {
            const text = String(args?.text == null ? '' : args.text).trim()
            if (!text) return { ok: false, error: 'text 不能为空' }
            const thr = Number(args?.threshold) || loadTune().dupThreshold
            const k = Math.min(10, Math.max(1, Number(args?.k) || 3))
            const r = await searchVector(text, k)
            if (!r.ok) return r
            const similar = r.hits.filter((h) => h.score >= thr)
            return { ok: true, duplicate: similar.length > 0, threshold: thr, count: similar.length, similar: similar.slice(0, k) }
          }
        })
      } catch (err) {
        pluginLog(`注册 memory_dup 失败：${err?.stack || err}`)
      }

      try {
        toolCtx.tools.register({
          name: 'memory_tag',
          description:
            '【memory-index·联想检索】 给记忆词表加一组同义词（去重、大小写归一），加完立刻能被 memory_search 用上。' +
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
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 往因果线里追加一条边（因 → 果），原子写 <causal.jsonl>；tags 用与 memory_search 同一张词表归一/扩词，' +
            '记完 memory_chain 就能顺着这条线把前因后果拎出来。source 可写出处（如「任务.md#L37」）。',
          parameters: {
            type: 'object',
            properties: {
              cause: { type: 'string', description: '因，谁来引起，比如「上下文满了」' },
              effect: { type: 'string', description: '果，导致什么，比如「先写交接」' },
              tags: { type: 'string', description: '标签，逗号分隔，可空；按词表自动扩同义' },
              source: { type: 'string', description: '出处，可空，比如「任务.md#L37」' },
              retire: { type: 'string', description: '要标失效的边 id（只标 invalidAt 不删；带了就不写新边）' },
              reason: { type: 'string', description: '为什么失效，配合 retire 用，可空' }
            },
            required: []
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 因果线联想：先用词表扩 query 的同义词，命中 tags/cause/effect，再沿因/果向上下游展开 depth 层，' +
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
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 往词团库里追加/合并一个词团：把同义、近义、缩写、别称归成一组，可挂因果边 id 或标签。' +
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
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 查人物状态与互动：谁现在拿着什么、以前拿过什么、跟谁做过什么（买/给/借/偷/用/帮…）。' +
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
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 联想总入口：一次返回命中的词团、因果线（含根因/末端果）、shared/ 里最像的句子（字符重叠，本地算）、相似事件。' +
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
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 查一个容器（目录、插件、表格、记忆枝、关键文件）里面有什么：按 name 或 path 找，返回一句话 summary 和 children 清单。' +
            '数据读 <containers.jsonl>，文件不存在时返回 found:false，不报错。',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '容器名，比如「shared/资料」或 dsh-misa-soul' },
              path: { type: 'string', description: '容器路径（可选，与 name 二选一或同给）' }
            }
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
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
            '【memory-index·联想检索】 列全部容器索引（name + summary 一行），可按 kind 过滤（目录/插件/表格/记忆枝/文件…）。只读，数据来自 <containers.jsonl>。',
          parameters: {
            type: 'object',
            properties: {
              kind: { type: 'string', description: '只看某一类，比如 目录 / 插件 / 表格 / 记忆枝 / 文件；可空' }
            }
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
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

  // 词团每周同步（2026-12-03 master 定）：词表里新加的组种进 clusters，防止聚类停在旧数据
  try {
    let syncing = false
    const syncClusters = () => {
      if (syncing) return
      syncing = true
      try {
        const loaded = loadClusters()
        const clusters = loaded.clusters
        const tags = loadTags().groups || []
        const before = clusters.length
        const added = seedClustersFromTags(clusters, tags)
        if (added > 0) saveClusters(clusters)
        pluginLog(`词团同步：词表 ${tags.length} 组，新建 ${added} 个团，共 ${clusters.length} 团（启动时 ${before}）`)
      } catch (e) {
        pluginLog(`词团同步失败：${e?.message || e}`)
      } finally {
        syncing = false
      }
    }
    // 开机补一次（5 秒后），之后每周日 04:30 跑
    const boot = setTimeout(() => syncClusters(), 5000)
    if (boot && typeof boot.unref === 'function') boot.unref()
    const timer = setInterval(() => {
      const now = new Date()
      // 夜间管道（2026-12-05 master 定）：时效性不重要的活全放半夜，统一 03:00 排队跑
      //   1. 睡醒整理（含关联边、时间漂移）  2. 因果抽取（本地 1.5b）
      // 当天跑过就不重复（nightJobDoneToday 按日期判）。词团同步也排在这轮末尾（周日）。
      if (now.getHours() === 3 && now.getMinutes() === 0) {
        try {
          if (!nightJobDoneToday(now)) {
            void runNightJob({ sample: 300, causalLimit: 20 })
              .then(() => {
                if (now.getDay() === 0) {
                  try { syncClusters() } catch (e) { pluginLog(`词团同步失败：${e?.message || e}`) }
                }
              })
              .catch((e) => pluginLog(`夜间管道失败：${e?.message || e}`))
          }
        } catch (e) {
          pluginLog(`夜间管道失败：${e?.message || e}`)
        }
      }
    }, 60_000)
    // 摘要索引每 6 小时重建一次（2026-12-07 master 定）：白天写的归档页不用等次日 4:10 才能搜
    // 状态写 index-rebuild.json；错过时段下次 tick 补跑（按「距上次 > 6 小时」判，不依赖整点）
    const REBUILD_GAP = 6 * 3600_000
    const idxDir = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
    const rebuildStateFile = path.join(idxDir, 'index-rebuild.json')
    const readRebuildAt = () => { try { return Number(JSON.parse(fs.readFileSync(rebuildStateFile, 'utf8')).at) || 0 } catch { return 0 } }
    let rebuilding = false
    const rebuildIndex = () => {
      if (rebuilding) return
      const at = readRebuildAt()
      if (Date.now() - at < REBUILD_GAP) return
      rebuilding = true
      const script = path.join(os.homedir(), '.dsh', 'im', 'memory-index.mjs')
      const nodeBin = process.execPath
      pluginLog(`摘要索引：开始重建（上次 ${at ? new Date(at).toLocaleString('zh-CN') : '没记过'}）`)
      try {
        execFile(nodeBin, [script], { cwd: path.dirname(script), timeout: 20 * 60_000, windowsHide: true }, (err, stdout) => {
          rebuilding = false
          if (err) { pluginLog(`摘要索引重建失败：${String(err.message || err).split('\n')[0]}`); return }
          const line = String(stdout || '').trim().split('\n').pop() || ''
          try { fs.writeFileSync(rebuildStateFile, JSON.stringify({ at: Date.now(), note: line }), 'utf8') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/index.js", e) }
          pluginLog(`摘要索引：重建完成 ${line}`)
        })
      } catch (e) {
        rebuilding = false
        pluginLog(`摘要索引重建起不来：${e?.message || e}`)
      }
    }
    const rebuildTimer = setInterval(rebuildIndex, 10 * 60_000)
    if (rebuildTimer && typeof rebuildTimer.unref === 'function') rebuildTimer.unref()
    const rebuildBoot = setTimeout(rebuildIndex, 90_000)
    if (rebuildBoot && typeof rebuildBoot.unref === 'function') rebuildBoot.unref()
    if (timer && typeof timer.unref === 'function') timer.unref()
  } catch (e) {
    pluginLog(`词团同步定时器挂不上：${e?.message || e}`)
  }

  try { health() } catch (err) { pluginLog(`启动自检失败：${err?.message || err}`) }
}
