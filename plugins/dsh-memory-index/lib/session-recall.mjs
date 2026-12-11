// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-memory-index · session-recall —— 直接翻 DSH 的原始会话文件
 *
 * 背景（2026-12-04）：DSH 的 session_search / session_event_search 报
 * "session history storage is unavailable"，但会话原文都在
 * ~/.dsh/sessions/<workspace>/<session-id>/session.v4.jsonl.zstd 里，能直接解压搜。
 * 这个模块就是补那个洞：不依赖 DSH 内核的会话历史服务。
 *
 * 只读，不改任何会话文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

// 召回指纹（2026-12-05）：被搜到的文本前 80 字算 sha1，写 recall-hits.jsonl，
// 供 slim-context 折叠时候选轮次跳过「正在用的」。
const HITS_FILE = path.join(process.env.DSH_MEMORY_INDEX || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'memory-index'), 'recall-hits.jsonl')

export function recordRecallHit(text) {
  const t = String(text || '').trim()
  if (t.length < 20) return
  const hash = crypto.createHash('sha1').update(t.slice(0, 80)).digest('hex').slice(0, 16)
  try {
    fs.mkdirSync(path.dirname(HITS_FILE), { recursive: true })
    fs.appendFileSync(HITS_FILE, JSON.stringify({ at: new Date().toISOString(), hash }) + '\n', 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/session-recall.mjs", e) }
}
import os from 'node:os'
import zlib from 'node:zlib'

const HOME = process.env.USERPROFILE || os.homedir()
const SESSIONS = path.join(HOME, '.dsh', 'sessions')
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function humanTime(ms) {
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(ms)
  }
}

function snippet(text, max = 220) {
  const t = String(text || '').replace(/\n/g, ' ')
  return t.length > max ? t.slice(0, max) + '…' : t
}

/** 解压一个会话文件；zstd 或明文都认。失败返回 null。 */
export function readSessionText(file) {
  try {
    const buf = fs.readFileSync(file)
    if (buf.length > 4 && buf.subarray(0, 4).equals(ZSTD_MAGIC)) {
      return zlib.zstdDecompressSync(buf).toString('utf8')
    }
    return buf.toString('utf8')
  } catch {
    return null
  }
}

/** 从一行事件里抠出正文（content/text 等），抠不到原样返回。 */
export function eventText(line) {
  try {
    const o = JSON.parse(line)
    // 2026-12-05 修：DSH 新会话格式是事件流 {type,seq,time,data}，正文在 data.message.content
    const content =
      o?.data?.message?.content ??
      o?.data?.message ??
      o?.data?.content ??
      o?.data?.text ??
      o?.content ??
      o?.text ??
      ''
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .map((p) => (typeof p === 'string' ? p : p?.text || ''))
        .filter(Boolean)
        .join(' ')
    }
    return content ? JSON.stringify(content) : ''
  } catch {
    return String(line || '')
  }
}

/**
 * 在 sessions 目录里做关键词检索。
 * @param {{query:string, limit?:number, ws?:string, raw?:boolean, sessionsDir?:string}} opts
 * @returns {{query:string, sessions:number, hits:number, results:Array}}
 */
export function sessionRecall(opts = {}) {
  const query = String(opts.query || '').trim()
  if (!query) return { query, sessions: 0, hits: 0, results: [], error: 'query 不能为空' }
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 5))
  const wsFilter = String(opts.ws || '')
  const raw = Boolean(opts.raw)
  const sessionsDir = opts.sessionsDir || SESSIONS
  const q = query.toLowerCase()

  const results = []
  let totalHits = 0
  let totalSessions = 0

  let workspaces = []
  try {
    workspaces = fs
      .readdirSync(sessionsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  } catch {
    return { query, sessions: 0, hits: 0, results: [], error: '读不到 sessions 目录' }
  }

  for (const ws of workspaces) {
    if (wsFilter && !ws.includes(wsFilter)) continue
    const wsDir = path.join(sessionsDir, ws)
    let sids = []
    try {
      sids = fs
        .readdirSync(wsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    } catch {
      continue
    }
    for (const sid of sids) {
      const file = path.join(wsDir, sid, 'session.v4.jsonl.zstd')
      if (!fs.existsSync(file)) continue
      const text = readSessionText(file)
      if (!text) continue
      const lines = text.split('\n').filter(Boolean)
      const hits = []
      let firstTime = 0
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!firstTime) {
          try {
            firstTime = JSON.parse(line).time || 0
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/session-recall.mjs", e) }
        }
        if (line.toLowerCase().includes(q)) {
          const parsed = eventText(line)
          let at = 0
          try {
            at = JSON.parse(line).time || 0
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/session-recall.mjs", e) }
          const entryText = raw ? parsed : snippet(parsed)
          // 2026-12-05：空正文（turn/start 之类事件）跳过，别推空片段
          if (!entryText || !entryText.trim()) continue
          hits.push({ lineNo: i + 1, at, text: entryText })
          // 2026-12-05：踩过的文本记指纹，slim-context 折叠时优先留这些轮次
          try {
            recordRecallHit(entryText)
          } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-memory-index/lib/session-recall.mjs", e) }
          if (hits.length >= limit) break
        }
      }
      if (hits.length) {
        totalHits += hits.length
        totalSessions++
        results.push({ ws, sid, firstTime, hits })
      }
    }
  }

  results.sort((a, b) => b.firstTime - a.firstTime)
  return {
    query,
    sessions: totalSessions,
    hits: totalHits,
    results: results.map((r) => ({
      ws: r.ws,
      session: r.sid,
      time: r.firstTime ? humanTime(r.firstTime) : '',
      hits: r.hits,
    })),
  }
}
