// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context — 会话面板宿主半边
 *
 * 三个数，全部读本地文件，不调模型：
 *   ① 已省 token：slim-context.log 里所有「腾出约 N 字」累加 ÷ 1.6
 *   ② 缓存命中率：最新会话 session.v4.jsonl.zstd 里最后 5 条 assistant/message
 *      的 usage.cacheReadTokens / usage.totalTokens
 *   ③ 恢复次数：<archiveDir>/panel-counts.json 的 retrieves
 *
 * 另外挂：
 *   · GET /api/slim-panel/stats        （客户端滑条读它）
 *   · 工具 slim_retrieve               （按 sessionId + seq 从 dropped-*.jsonl 捞原文，调用就 +1）
 *
 * 每条路都单独 try/catch：任何一路失败只让那个数是 null，不影响别的。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decodeZstdFrames } from './meter.mjs'
import { calibration } from './accuracy.mjs'
import { searchDropped } from './archive-search.mjs'
import { buildContextMap } from './context-map.mjs'

export const PANEL_DEFAULTS = {
  charsPerToken: 1.6,
  cacheSamples: 5,
  maxRetrieveChars: 20000,
}

const SAVE_RE = /腾出\s*约?\s*(\d+)\s*字/g

/** 日志里「腾出约 N 字」的 N 全部加起来（字，不是 token）。 */
export function parseSavedChars(logText) {
  const text = String(logText || '')
  let sum = 0
  const re = new RegExp(SAVE_RE.source, 'g')
  let m
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > 0) sum += n
  }
  return sum
}

/** 字数折算 token，四舍五入。 */
export function savedTokensFromChars(chars, cfg = {}) {
  const ratio = Number(cfg.charsPerToken || PANEL_DEFAULTS.charsPerToken) || PANEL_DEFAULTS.charsPerToken
  const n = Number(chars || 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n / ratio)
}

/**
 * 只算「当前会话」那几刀的字数（2026-12-04 master 定：面板别拿全历史累计冒充）。
 * 日志行尾巴带「· 会话 <8 位短 id>」；按短 id 过滤，对不上就不算。
 */
export function parseSavedCharsBySession(logText, sessionSuffix) {
  const suffix = String(sessionSuffix || '').toLowerCase()
  if (!suffix) return 0
  let sum = 0
  for (const line of String(logText || '').split(/\r?\n/)) {
    if (!line || !line.includes('腾出')) continue
    const m = line.match(/腾出\s*约?\s*(\d+)\s*字/)
    if (!m) continue
    const sm = line.match(/会话\s+([0-9a-f]{6,40})\b/i)
    if (!sm) continue
    if (!sm[1].toLowerCase().endsWith(suffix)) continue
    sum += Number(m[1]) || 0
  }
  return sum
}

/**
 * 命中率：取最后 N 条有 usage 的记录，cacheReadTokens / (inputTokens + cacheReadTokens)。
 * 注：totalTokens 本身已含 cacheReadTokens，拿它当分母永远接近 100%，不能用（2026-12-02 修）。
 * 返回 0-100 的整数；没有可用样本返回 null。
 */
export function parseHitRate(usages, cfg = {}) {
  const limit = Number(cfg.cacheSamples || PANEL_DEFAULTS.cacheSamples) || 5
  const list = (Array.isArray(usages) ? usages : []).filter((u) => {
    if (!u || typeof u !== 'object') return false
    const denom = Number(u.inputTokens || 0) + Number(u.cacheReadTokens || 0)
    return Number.isFinite(denom) && denom > 0
  })
  const last = list.slice(-limit)
  if (last.length === 0) return null
  let cache = 0
  let total = 0
  for (const u of last) {
    cache += Number(u.cacheReadTokens || 0) || 0
    total += (Number(u.inputTokens || 0) || 0) + (Number(u.cacheReadTokens || 0) || 0)
  }
  if (!(total > 0)) return null
  return Math.round((cache * 100) / total)
}

/** panel-counts.json 里的 retrieves；不存在/坏文件都算 0。 */
export function parseRetrieves(text) {
  try {
    const o = JSON.parse(String(text || ''))
    const n = Number(o && o.retrieves)
    if (!Number.isFinite(n) || n <= 0) return 0
    return Math.floor(n)
  } catch {
    return 0
  }
}

export function readRetrieves(file) {
  try {
    return parseRetrieves(fs.readFileSync(file, 'utf8'))
  } catch {
    return 0
  }
}

/** retrieves + 1 并落盘；写失败也不抛，返回能确定的值。 */
export function bumpRetrieves(file) {
  const prev = readRetrieves(file)
  const next = prev + 1
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ retrieves: next }) + '\n', 'utf8')
    return next
  } catch {
    return prev
  }
}

/** 在 sessions 根下按 8 位短 id 找会话文件（目录名含该短号即可）。 */
export function findSessionFileBySuffix(sessionsRoot, suffix) {
  const root = String(sessionsRoot || '')
  const want = String(suffix || '').toLowerCase()
  if (!root || !want) return ''
  let groups = []
  try {
    groups = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return ''
  }
  for (const g of groups) {
    if (!g.isDirectory()) continue
    const gdir = path.join(root, g.name)
    let subs = []
    try {
      subs = fs.readdirSync(gdir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const s of subs) {
      if (!s.isDirectory()) continue
      if (!s.name.toLowerCase().includes(want)) continue
      const file = path.join(gdir, s.name, 'session.v4.jsonl.zstd')
      try {
        if (fs.statSync(file).isFile()) return file
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
    }
  }
  return ''
}

/** 从解压后的 jsonl 文本里取 assistant/message 的 usage 列表（按出现顺序）。 */
export function extractUsages(jsonlText) {
  const out = []
  for (const line of String(jsonlText || '').split(/\r?\n/)) {
    if (!line || !line.includes('"type":"assistant/message"')) continue
    try {
      const o = JSON.parse(line)
      if (o && o.type === 'assistant/message' && o.data && o.data.usage) out.push(o.data.usage)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
  }
  return out
}

/** 在 sessions 根下找修改时间最新的 session.v4.jsonl.zstd（两层目录）。 */
export function latestSessionFile(sessionsRoot) {
  const root = String(sessionsRoot || '')
  if (!root) return ''
  let best = null
  let bestMtime = -1
  let groups = []
  try {
    groups = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return ''
  }
  for (const g of groups) {
    if (!g.isDirectory()) continue
    const gdir = path.join(root, g.name)
    let subs = []
    try {
      subs = fs.readdirSync(gdir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const s of subs) {
      if (!s.isDirectory()) continue
      const file = path.join(gdir, s.name, 'session.v4.jsonl.zstd')
      try {
        const st = fs.statSync(file)
        if (st.isFile() && st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs
          best = file
        }
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
    }
  }
  return best || ''
}

/** 读会话文件 → usage 列表。带 mtime+size 缓存，客户端每 5 秒轮询也不重读。 */
const usageCache = new Map()

export function readUsagesFromSession(file) {
  if (!file) return []
  try {
    const st = fs.statSync(file)
    const key = `${file}|${st.mtimeMs}|${st.size}`
    const hit = usageCache.get(file)
    if (hit && hit.key === key) return hit.usages
    const text = decodeZstdFrames(fs.readFileSync(file))
    const usages = extractUsages(text)
    usageCache.set(file, { key, usages })
    return usages
  } catch {
    return []
  }
}

/**
 * 在 dropped-*.jsonl 里按 sessionId + seq 找原文。
 * sessionId 允许带/不带 "session-" 前缀；seq 必须对上。
 */
export function retrieveFromDropped(archiveDir, sessionId, seq) {
  const wantedSeq = Number(seq)
  if (!Number.isFinite(wantedSeq)) return { error: 'seq 不是数字' }
  const want = String(sessionId || '').trim()
  if (!want) return { error: 'sessionId 为空' }
  const norm = (v) => String(v || '').replace(/^session-/, '')
  const wantNorm = norm(want)
  let files = []
  try {
    files = fs.readdirSync(archiveDir)
      .filter((n) => /^dropped-.*\.jsonl$/i.test(n))
      .map((n) => path.join(archiveDir, n))
      .sort()
  } catch {
    return { error: '找不到归档目录' }
  }
  // 从新到旧扫，命中就停
  for (let fi = files.length - 1; fi >= 0; fi -= 1) {
    let text = ''
    try {
      const st = fs.statSync(files[fi])
      if (st.size > 64 * 1024 * 1024) continue
      text = fs.readFileSync(files[fi], 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    for (let li = lines.length - 1; li >= 0; li -= 1) {
      const line = lines[li]
      if (!line || !line.includes('"seq"')) continue
      let o
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      if (!o || Number(o.seq) !== wantedSeq) continue
      const sid = norm(o.sessionId)
      if (sid !== wantNorm && !sid.endsWith(wantNorm) && !wantNorm.endsWith(sid)) continue
      const msg = o.message
      let out = ''
      if (msg && Array.isArray(msg.content)) {
        out = msg.content
          .map((c) => (c && typeof c.text === 'string' ? c.text : ''))
          .filter(Boolean)
          .join('\n')
      } else if (msg && typeof msg.content === 'string') {
        out = msg.content
      } else {
        out = JSON.stringify(msg ?? o, null, 2)
      }
      const cap = PANEL_DEFAULTS.maxRetrieveChars
      const truncated = out.length > cap
      return {
        sessionId: o.sessionId,
        seq: o.seq,
        file: path.basename(files[fi]),
        reason: o.reason || '',
        truncated,
        text: truncated ? out.slice(0, cap) + '\n…（已截断，原文更长）' : out,
      }
    }
  }
  return { error: `没找到 session=${want} seq=${wantedSeq} 的原文` }
}

/** 汇总三个数，每一项单独兜底。wantSession 优先（前端带 ?session= 时按它算）。 */
export function collectStats(cfg = {}, wantSession = '') {
  const archiveDir = cfg.archiveDir || ''
  // 面板只报「当前会话」：前端传了会话 id 就用它；没传才退回「最近改过的会话文件」。
  const root = cfg.sessionsRoot || path.join(os.homedir(), '.dsh', 'sessions')
  // 2026-12-13 修：日志里写的是 session.id 的后 8 位（trim.mjs slice(-8)），
  // 这里原来取的是前 8 位，跟日志永远对不上 → 面板「已省」恒为 0。改成后 8 位。
  const want = String(wantSession || '').trim().toLowerCase().replace(/^session-/, '').slice(-8)
  const latestFile = (() => {
    try {
      if (want) {
        const hit = findSessionFileBySuffix(root, want)
        if (hit) return hit
      }
      return latestSessionFile(root)
    } catch {
      return ''
    }
  })()
  const sessionSuffix = (() => {
    if (want) return want
    if (!latestFile) return ''
    const name = path.basename(path.dirname(latestFile)).replace(/^session-/, '')
    return name.slice(-8).toLowerCase()
  })()
  const savedTokens = (() => {
    try {
      const log = fs.readFileSync(path.join(archiveDir, 'slim-context.log'), 'utf8')
      const chars = parseSavedCharsBySession(log, sessionSuffix)
      return savedTokensFromChars(chars, cfg)
    } catch {
      return null
    }
  })()
  const accuracy = (() => {
    try {
      return calibration(archiveDir, sessionSuffix)
    } catch {
      return null
    }
  })()
  const hitRate = (() => {
    try {
      const usages = readUsagesFromSession(latestFile)
      return parseHitRate(usages, cfg)
    } catch {
      return null
    }
  })()
  const retrieves = (() => {
    try {
      return readRetrieves(path.join(archiveDir, 'panel-counts.json'))
    } catch {
      return null
    }
  })()
  // 轮数/步数：从宿主会话投影缓存里读（DSH 自己记的 sessionStats），只读一份，不改它。
  const counts = (() => {
    try {
      if (!sessionSuffix) return null
      const dir = cfg.projcacheDir || path.join(os.homedir(), '.dsh', 'storages', 'session_projcache', 'sessions')
      const name = fs.readdirSync(dir).find((n) => n.toLowerCase().includes(sessionSuffix))
      if (!name) return null
      const o = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      const v = o && o.record && o.record.rows && o.record.rows.sessionStats && o.record.rows.sessionStats.val
      if (!v) return null
      const turns = Number(v.turns)
      const steps = Number(v.steps)
      if (!Number.isFinite(turns) || !Number.isFinite(steps)) return null
      return { turns, steps }
    } catch {
      return null
    }
  })()
  return { savedTokens, sessionSuffix, accuracy, hitRate, retrieves, counts }
}

function sendJson(res, status, payload) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(payload))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
}

/**
 * 把 API 和工具挂进宿主。ctx 上没有 webServer / tools 服务时安静跳过。
 * @returns {{stats:Function, toolName:string, route:string}}
 */
export function installPanel(ctx, cfg = {}) {
  const panel = {
    stats: () => collectStats(cfg),
    toolName: 'slim_retrieve',
    route: '/api/slim-panel/stats',
  }
  const handler = async (req, res) => {
    try {
      if (String(req.method || 'GET').toUpperCase() !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'GET only' })
        return
      }
      let want = ''
      try {
        const u = new URL(String((req && req.url) || '/'), 'http://127.0.0.1')
        want = u.searchParams.get('session') || ''
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
      sendJson(res, 200, collectStats(cfg, want))
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
    }
  }
  // 只读状态端点
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (webCtx) => {
        try {
          const web = webCtx.webServer || (typeof webCtx.get === 'function' ? webCtx.get('webServer') : null)
          if (!web || typeof web.register !== 'function') return
          const reg = () => web.register({ kind: 'exact', path: panel.route, handler })
          if (typeof webCtx.effect === 'function') webCtx.effect(reg, 'slim-context: panel stats')
          else reg()
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
      })
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
  // 原文恢复工具
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (c) => {
        try {
          const tools = typeof c.get === 'function' ? c.get('tools') : null
          if (!tools || typeof tools.register !== 'function') return
          const definition = {
            name: 'slim_retrieve',
            description: '按会话 id + 消息序号，从 slim-context 归档（dropped-*.jsonl）里取回被裁掉的原文。每调用一次，面板上的「恢复次数」加 1。',
            parameters: {
              type: 'object',
              properties: {
                sessionId: { type: 'string', description: '会话 id，可带 session- 前缀，也可只写短 id' },
                seq: { type: 'number', description: '被裁掉那条消息的 seq（见裁剪占位符）' },
                toFile: { type: 'boolean', description: 'true = 原文写到文件里、只回路径和字数（不占上下文，学自 billion-context 的 decompress-to-file）' },
              },
              required: ['sessionId', 'seq'],
              additionalProperties: false,
            },
            output: {
              schema: { type: 'object', additionalProperties: true },
              render: (_args, value) => [{
                type: 'text',
                text: String((value && (value.text || value.error)) || ''),
              }],
            },
            execute: async (args) => {
              const countsFile = path.join(cfg.archiveDir || '', 'panel-counts.json')
              let result
              try {
                result = retrieveFromDropped(cfg.archiveDir || '', args && args.sessionId, args && args.seq)
              } catch (error) {
                result = { error: String(error && error.message ? error.message : error) }
              }
              // 每调用一次 +1（不管找没找到）
              if (args && args.toFile && result && typeof result.text === 'string' && result.text) {
                try {
                  const dir = path.join(cfg.archiveDir || '', 'retrieved')
                  fs.mkdirSync(dir, { recursive: true })
                  const safe = String(args.sessionId || 'session').replace(/^session-/, '').slice(0, 12)
                  const f = path.join(dir, `${safe}-${Number(args.seq) || 0}.txt`)
                  fs.writeFileSync(f, result.text, 'utf8')
                  result = { ...result, toFile: f, text: `原文已写到文件（${result.text.length} 字）：${f}` }
                } catch (e) { result = { error: '写文件失败：' + String(e && e.message || e) } }
              }
              bumpRetrieves(countsFile)
              return result
            },
          }
          c.effect(() => tools.register(definition), 'slim-context: slim_retrieve tool')

          // 全文回查（2026-12-05 master 定）：按关键词在归档里找，不用先知道 seq
          const searchDef = {
            name: 'slim_search',
            description: '按关键词在 slim-context 归档（dropped-*.jsonl / .zst）里全文检索被裁掉的原文，返回命中片段、seq 和文件名；找到后再用 slim_retrieve 取全文。',
            parameters: {
              type: 'object',
              properties: {
                query: { type: 'string', description: '要找的关键词（大小写不敏感）' },
                limit: { type: 'number', description: '最多返回几条，默认 5，最多 20' },
              },
              required: ['query'],
              additionalProperties: false,
            },
            output: {
              schema: { type: 'object', additionalProperties: true },
              render: (_args, value) => [{
                type: 'text',
                text: String((value && (value.text || value.error)) || ''),
              }],
            },
            execute: async (args) => {
              const q = String((args && args.query) || '').trim()
              if (!q) return { ok: false, error: 'query 不能为空', text: 'query 不能为空' }
              try {
                const r = searchDropped({ dir: cfg.archiveDir || '', query: q, limit: Number(args && args.limit) || 5 })
                if (!r.hits.length) return { ok: true, text: `没找到「${q}」：扫了 ${r.scanned} 条归档。`, hits: [] }
                const lines = r.hits.map((h, i) => {
                  // 带上 sessionId + seq，直接就能拿这两个去 slim_retrieve 捞全文
                  const where = h.sessionId ? `会话 ${h.sessionId} seq ${h.seq}` : `${h.file} seq ${h.seq}`
                  return `${i + 1}. [${where}${Number.isFinite(h.score) ? ` 分 ${h.score}` : ''}] ${h.snippet}`
                })
                return { ok: true, hits: r.hits, text: `找到 ${r.hits.length} 条（扫了 ${r.scanned} 条归档）：\n${lines.join('\n')}` }
              } catch (error) {
                return { ok: false, error: String(error && error.message ? error.message : error), text: '检索出错：' + String(error && error.message ? error.message : error) }
              }
            },
          }
          c.effect(() => tools.register(searchDef), 'slim-context: slim_search tool')

          // context_map（2026-12-14 从 ebbing-context 借来的「只读地图」思路）：只看归档有多少、按天怎么排、怎么捞
          const mapDef = {
            name: 'context_map',
            description: '看当前 slim-context 归档的地图：有多少条被裁内容、按天怎么排、已回捞几次、怎么取回原文。只读，不改任何东西。',
            parameters: { type: 'object', properties: {}, additionalProperties: false },
            output: {
              schema: { type: 'object', additionalProperties: true },
              render: (_args, value) => [{ type: 'text', text: String((value && (value.text || value.error)) || '') }],
            },
            execute: async () => ({ ok: true, text: buildContextMap(cfg.archiveDir || '') }),
          }
          c.effect(() => tools.register(mapDef), 'slim-context: context_map tool')
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
      })
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/panel.mjs", e) }
  return panel
}

export default { parseSavedChars, parseSavedCharsBySession, savedTokensFromChars, parseHitRate, parseRetrieves, collectStats, installPanel, findSessionFileBySuffix, latestSessionFile }
