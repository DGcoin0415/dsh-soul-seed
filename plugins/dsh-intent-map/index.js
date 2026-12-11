// dsh-intent-map（2026-11-30）：把 master 的日常说法映射到「他到底想干什么 / 该用哪个插件或工具」。
// 纯本地规则匹配，不调模型、不出网。主流程全兜底，失败只记日志。照 插件骨架/ 写。
import { makeRotatorDefinition } from './lib/rotator.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-intent-map'
export const inject = ['tools']

const HOME = os.homedir()
const WORKSPACE = process.env.DSH_INTENT_MAP_HOME || path.join(HOME, '.dsh', 'im')
const STATE_DIR = path.join(WORKSPACE, 'state')
const LOG = path.join(STATE_DIR, 'dsh-intent-map.log')
const CONFIG = path.join(WORKSPACE, '.intent-map-config.json')
const HEALTH = path.join(STATE_DIR, 'dsh-intent-map.health.json')
const DEFAULT_TABLE = path.join(WORKSPACE, 'shared', '数据', '意图表.json')

const DEFAULTS = {
  enabled: true,
  tablePath: '', // 空 = 用 DEFAULT_TABLE，或环境变量 DSH_INTENT_MAP_TABLE
  maxResults: 3,
}

function log(line) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    /* 日志本身失败就闭嘴 */
  }
}

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG, 'utf8').replace(/^\uFEFF/, '')
    return { ...DEFAULTS, ...JSON.parse(raw) }
  } catch (e) {
    if (e?.code !== 'ENOENT') log(`配置读不了，用默认值：${e?.message || e}`)
    return { ...DEFAULTS }
  }
}

export function tablePath(cfg = {}) {
  return String(cfg.tablePath || process.env.DSH_INTENT_MAP_TABLE || DEFAULT_TABLE)
}

function writeHealth(ok, checks) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.writeFileSync(HEALTH, JSON.stringify({ at: new Date().toISOString(), ok, checks }), 'utf8')
  } catch {
    /* 健康文件写不了也不致命 */
  }
}

// 读表：缺文件 / 坏 JSON / 没条目都返回明确原因，不抛
export function loadTable(file = tablePath()) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (e) {
    return { ok: false, entries: [], error: e?.code === 'ENOENT' ? 'table-missing' : `table-unreadable: ${e?.message || e}` }
  }
  let data
  try {
    data = JSON.parse(raw)
  } catch (e) {
    return { ok: false, entries: [], error: `table-bad-json: ${e?.message || e}` }
  }
  const entries = Array.isArray(data) ? data : Array.isArray(data?.entries) ? data.entries : []
  const clean = entries.filter((e) => e && Array.isArray(e.aliases) && e.aliases.length)
  if (!clean.length) return { ok: false, entries: [], error: 'table-empty' }
  return { ok: true, entries: clean, error: '' }
}

// 归一化：小写、去掉空白和标点，让「翻个身」「翻 个 身」都能对上
function normalize(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

// 「翻个身」对「翻身」：中间插了字也算，按顺序包含即可
function isSubsequence(needle, hay) {
  if (!needle) return false
  let i = 0
  for (const ch of hay) {
    if (ch === needle[i]) i++
    if (i === needle.length) return true
  }
  return false
}

function scoreEntry(entry, nq) {
  let best = 0
  let matched = ''
  for (const alias of entry.aliases) {
    const na = normalize(alias)
    if (!na) continue
    let s = 0
    if (na === nq) s = 1000
    else if (na.length >= 2 && nq.includes(na)) s = 500 + na.length * 2
    else if (na.length >= 2 && isSubsequence(na, nq)) s = Math.max(200, 400 - (nq.length - na.length) * 8)
    else if (nq.length >= 2 && na.includes(nq)) s = 300 + nq.length * 2
    else if (nq.length >= 2 && isSubsequence(nq, na)) s = Math.max(180, 280 - (na.length - nq.length) * 8)
    if (s > best) {
      best = s
      matched = alias
    }
  }
  for (const tag of entry.tags || []) {
    const nt = normalize(tag)
    if (!nt) continue
    if (nt === nq) best = Math.max(best, 200)
    else if (nt.length >= 2 && (nq.includes(nt) || nt.includes(nq))) best = Math.max(best, 120)
  }
  return { score: best, matched }
}

function formatHits(query, hits) {
  if (!hits.length) {
    return `表里没有「${query}」。别猜，要么问 master 是不是新说法，要么往意图表加一条。`
  }
  const lines = [`命中 ${hits.length} 条（按分数）：`]
  hits.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.aliases.join('、')}（分数 ${h.score}）`)
    lines.push(`   要什么：${h.intent}`)
    lines.push(`   怎么做：${h.action}`)
    if (h.tags?.length) lines.push(`   标签：${h.tags.join('、')}`)
  })
  return lines.join('\n')
}

export function lookup(query, opts = {}) {
  const q = String(query ?? '').trim()
  const limit = Math.min(3, Math.max(1, Number(opts.limit) || 3))
  if (!q) {
    return { ok: false, query: q, hits: [], message: '给个说法再查，空的查不了。' }
  }
  const cfg = opts.config || readConfig()
  const table = loadTable(opts.file || tablePath(cfg))
  if (!table.ok) {
    const why =
      table.error === 'table-missing'
        ? '意图表文件缺失'
        : table.error === 'table-empty'
          ? '意图表里没有条目'
          : '意图表读不了/格式坏了'
    return { ok: false, query: q, hits: [], error: table.error, message: `表里没有「${q}」（${why}）。别猜，先补表或确认路径。` }
  }
  const nq = normalize(q)
  const scored = []
  for (const entry of table.entries) {
    const { score, matched } = scoreEntry(entry, nq)
    if (score > 0) scored.push({ ...entry, score, matched })
  }
  scored.sort((a, b) => b.score - a.score || a.intent.length - b.intent.length)
  const hits = scored.slice(0, limit)
  return { ok: hits.length > 0, query: q, hits, message: formatHits(q, hits) }
}

function definition() {
  return {
    name: 'intent_lookup',
    description:
      '【intent-map·意图表】 查 master 的日常说法对应哪件事、该用哪个插件或工具：给一句话或一个词（如「翻个身」「压缩」「因果」），' +
      '返回命中的意图条目（说法 / 要什么 / 怎么做 / 标签），按分数排前 3。纯本地规则、不调模型；' +
      '查不到会明确回「表里没有」，不许编。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'master 的原话或关键词，一句话或一个词都行' },
        limit: { type: 'number', description: '最多返回几条，1-3，默认 3' },
      },
      required: ['query'],
      additionalProperties: false,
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
        const r = lookup(args?.query, { limit: args?.limit })
        return { ...r, message: r.message }
      } catch (e) {
        log(`intent_lookup 出错：${e?.stack || e}`)
        return { ok: false, hits: [], message: `查「${args?.query ?? ''}」时出错：${e?.message || e}。别猜。` }
      }
    },
  }
}

// 自检：只读、快、能重复跑
export function health() {
  const checks = []
  let cfg = { ...DEFAULTS }
  try {
    cfg = readConfig()
    checks.push({ name: 'config', ok: true })
  } catch (e) {
    checks.push({ name: 'config', ok: false, error: e?.message || String(e) })
  }
  const file = tablePath(cfg)
  const table = loadTable(file)
  checks.push({ name: 'table', ok: table.ok, error: table.ok ? undefined : table.error, path: file, entries: table.entries.length })
  try {
    const r = lookup('翻身', { file, config: cfg })
    checks.push({ name: 'lookup', ok: r.hits.length > 0, error: r.hits.length ? undefined : r.message })
  } catch (e) {
    checks.push({ name: 'lookup', ok: false, error: e?.message || String(e) })
  }
  const ok = checks.every((c) => c.ok)
  writeHealth(ok, checks)
  return { ok, checks }
}

export function apply(ctx) {
  const cfg = readConfig()
  if (cfg.enabled === false) {
    log('enabled=false，跳过')
    return
  }
  try {
    ctx.inject(['tools'], (c) => {
      const tools = c.get('tools')
      if (!tools || typeof tools.register !== 'function') return
      c.effect(() => tools.register(definition()), 'dsh-intent-map: intent_lookup')
      // 多供应商额度轮换工具（2026-12-07 并进来）
      try {
        ctx.inject(['tools', 'agentDefaultModel'], (rc) => {
          const rt = rc.get('tools')
          if (!rt || typeof rt.register !== 'function') return
          const svc = () => rc.get('agentDefaultModel')
          rc.effect(() => rt.register(makeRotatorDefinition(svc)), 'dsh-intent-map: model_rotator')
        })
      } catch (e) { log('rotator 工具没挂上：' + (e?.message || e)) }
    })
  } catch (e) {
    log(`工具没挂上：${e?.stack || e}`)
  }
  try {
    health()
  } catch (e) {
    log(`自检失败：${e?.message || e}`)
  }
}

export { health as selfCheck }
