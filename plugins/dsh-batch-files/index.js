// dsh-batch-files · 一次读多个文件 + 结果引用（PTC 批处理两层）
// 2026-12-12 master 定：学 dsh-ops 的 PTC 那块——批处理 + 结果引用，自己没有的才学。
// 第一层 read_many：一次读 1-20 个文件，省轮数。
// 第二层 结果引用：读过的文件按 path+mtime 发一个 ref（f1/f2…）；同一份内容再要时不重发全文，
//   只回一行「已读过，ref f3」；要看某几行用 read_ref 精确取。省的是 token，不是省内容。

import fs from 'node:fs'
import path from 'node:path'

export const name = 'dsh-batch-files'

const TOOL_READ_MANY = 'read_many'
const TOOL_READ_REF = 'read_ref'
const MAX_FILES = 20
const MAX_TOTAL_CHARS = 60000
const DEFAULT_LIMIT = 200
const MAX_CACHE_ENTRIES = 200
const MAX_CACHE_CHARS = 8 * 1024 * 1024

// ref -> { ref, path, mtimeMs, size, lines: string[], chars }
const entries = new Map()
// `${abs}|${mtimeMs}|${size}` -> ref
const byKey = new Map()
let refSeq = 0
let cacheChars = 0

function statOf(abs) {
  const st = fs.statSync(abs)
  return { mtimeMs: st.mtimeMs, size: st.size, isDir: st.isDirectory() }
}

function dropEntry(ref) {
  const e = entries.get(ref)
  if (!e) return
  entries.delete(ref)
  cacheChars -= e.chars
  for (const [k, v] of byKey) if (v === ref) byKey.delete(k)
}

function evict() {
  while (entries.size > MAX_CACHE_ENTRIES || cacheChars > MAX_CACHE_CHARS) {
    const oldest = entries.keys().next()
    if (oldest.done) break
    dropEntry(oldest.value)
  }
}

/** 命中缓存就把它挪到最新（LRU），返回条目 */
function touch(ref) {
  const e = entries.get(ref)
  if (!e) return null
  entries.delete(ref)
  entries.set(ref, e)
  return e
}

function findCached(abs, st) {
  const ref = byKey.get(`${abs}|${st.mtimeMs}|${st.size}`)
  if (!ref) return null
  return touch(ref)
}

function loadEntry(abs, st) {
  const raw = fs.readFileSync(abs, 'utf8')
  const lines = raw.split(/\r?\n/)
  const ref = `f${++refSeq}`
  const chars = raw.length
  entries.set(ref, { ref, path: abs, mtimeMs: st.mtimeMs, size: st.size, lines, chars })
  byKey.set(`${abs}|${st.mtimeMs}|${st.size}`, ref)
  cacheChars += chars
  evict()
  return entries.get(ref) || null
}

function sliceText(e, offset, limit) {
  const start = Math.max(0, (offset || 1) - 1)
  return { text: e.lines.slice(start, start + limit).join('\n'), start, shown: Math.max(0, Math.min(limit, e.lines.length - start)) }
}

function rangeLabel(e, offset, limit) {
  const start = Math.max(0, (offset || 1) - 1)
  const shown = Math.max(0, Math.min(limit, e.lines.length - start))
  const total = e.lines.length
  if (shown <= 0) return `共 ${total} 行，这区间是空的`
  const last = start + shown
  return shown < total ? `共 ${total} 行，显示 ${start + 1}–${last}` : `共 ${total} 行`
}

function readOneInto(parts, abs, offset, limit, force, state) {
  let st
  try {
    st = statOf(abs)
  } catch (e) {
    parts.push(`=== ${abs} ===\n读不了：${e && e.code ? `${e.code}: ${e.message}` : String(e)}`)
    return
  }
  if (st.isDir) {
    const names = fs.readdirSync(abs).slice(0, 200)
    parts.push(`=== ${abs}（目录，${names.length} 项）===\n${names.join('\n')}`)
    return
  }

  let e = force ? null : findCached(abs, st)
  if (e) {
    // 同一份内容（mtime+大小都没变）不重发全文，只给引用
    state.reused++
    parts.push(
      `=== ${abs} [ref ${e.ref}] 已读过，${rangeLabel(e, 1, e.lines.length)}（内容未变，不重复输出；要某几行用 read_ref ref=${e.ref} offset=N limit=M）===`,
    )
    return
  }

  try {
    e = loadEntry(abs, st)
  } catch (err) {
    parts.push(`=== ${abs} ===\n读不了：${err && err.code ? `${err.code}: ${err.message}` : String(err)}`)
    return
  }
  if (!e) {
    parts.push(`=== ${abs} ===\n读不了：缓存没建起来`)
    return
  }
  const { text } = sliceText(e, offset, limit)
  state.fresh++
  parts.push(`=== ${abs} [ref ${e.ref}]（${rangeLabel(e, offset, limit)}）===\n${text}`)
}

function registerReadMany(tools) {
  tools.register({
    name: TOOL_READ_MANY,
    description:
      '【batch-files·批量读文件】 一次读多个文件，省掉一个文件一次调用。paths 传 1-20 个路径；limit 是每个文件最多行（默认 200）；offset 是起始行（默认 1，对短文件可忽略）。单文件读失败不影响别的，会标出来。总输出超 6 万字符会截断并说明。' +
      '每个文件头部带 [ref fN]：同一份内容（mtime 和大小都没变）再读时不再重发全文，只回一行引用——要具体几行用 read_ref ref=fN offset=… limit=…。force=true 可强制重读重发。只读，不写。',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: '要读的文件路径，1-20 个' },
        limit: { type: 'number', description: `每个文件最多读多少行，默认 ${DEFAULT_LIMIT}` },
        offset: { type: 'number', description: '从第几行开始读，默认 1' },
        force: { type: 'boolean', description: 'true = 即使读过也重发全文（默认 false，命中就只给引用）' },
      },
      required: ['paths'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: async (args) => {
      const list = Array.isArray(args?.paths) ? args.paths : []
      if (!list.length) return { text: '没给 paths，要读哪些文件？' }
      if (list.length > MAX_FILES) return { text: `一次最多 ${MAX_FILES} 个，给了 ${list.length} 个，分批来。` }
      const limit = Number(args?.limit) > 0 ? Math.min(Number(args.limit), 5000) : DEFAULT_LIMIT
      const offset = Number(args?.offset) > 0 ? Number(args.offset) : 1
      const force = args?.force === true

      const parts = []
      const state = { fresh: 0, reused: 0 }
      let total = 0
      let truncated = false
      for (const p of list) {
        const abs = path.resolve(String(p))
        const buf = []
        readOneInto(buf, abs, offset, limit, force, state)
        const chunk = buf.join('\n')
        if (total + chunk.length > MAX_TOTAL_CHARS) {
          parts.push(chunk.slice(0, Math.max(0, MAX_TOTAL_CHARS - total)))
          truncated = true
          break
        }
        parts.push(chunk)
        total += chunk.length
      }
      if (truncated) parts.push(`\n[总输出到 ${MAX_TOTAL_CHARS} 字符封顶，后面的没读；要剩下的再单独调]`)
      if (state.reused > 0) parts.push(`\n[本轮 ${state.fresh} 个新读、${state.reused} 个命中引用没重发]`)
      return { text: parts.join('\n\n') }
    },
  })
}

function registerReadRef(tools) {
  tools.register({
    name: TOOL_READ_REF,
    description:
      '【batch-files·按引用取行】 读 read_many 返回过的 ref（fN），只取其中几行，不重发全文。refs 传 1-20 个 ref（也可用 ref 传单个）；offset/limit 同 read_many。文件在磁盘上变过（mtime/大小变了）会自动重读并给新 ref，会说明。ref 失效（被挤出缓存或进程重启）就直说，让你用 read_many 重读。只读，不写。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '单个 ref，比如 f3' },
        refs: { type: 'array', items: { type: 'string' }, description: '多个 ref，1-20 个' },
        offset: { type: 'number', description: '从第几行开始，默认 1' },
        limit: { type: 'number', description: `最多几行，默认 ${DEFAULT_LIMIT}` },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: async (args) => {
      const list = []
      if (typeof args?.ref === 'string' && args.ref.trim()) list.push(args.ref.trim())
      if (Array.isArray(args?.refs)) for (const r of args.refs) if (typeof r === 'string' && r.trim()) list.push(r.trim())
      if (!list.length) return { text: '没给 ref，要取哪个引用？比如 ref=f3' }
      if (list.length > MAX_FILES) return { text: `一次最多 ${MAX_FILES} 个 ref，给了 ${list.length} 个，分批来。` }
      const limit = Number(args?.limit) > 0 ? Math.min(Number(args.limit), 5000) : DEFAULT_LIMIT
      const offset = Number(args?.offset) > 0 ? Number(args.offset) : 1

      const parts = []
      for (const raw of list) {
        const ref = raw.replace(/^@/, '')
        let e = touch(ref)
        if (!e) {
          parts.push(`=== ref ${ref} ===\n这个引用不在缓存里（被挤出或进程重启过），用 read_many 重读一次文件。`)
          continue
        }
        let st
        try {
          st = statOf(e.path)
        } catch (err) {
          parts.push(`=== ref ${ref} ${e.path} ===\n文件现在读不了：${err && err.code ? `${err.code}: ${err.message}` : String(err)}`)
          continue
        }
        let changed = false
        if (st.isDir) {
          const names = fs.readdirSync(e.path).slice(0, 200)
          parts.push(`=== ref ${ref} ${e.path}（目录，${names.length} 项）===\n${names.join('\n')}`)
          continue
        }
        if (st.mtimeMs !== e.mtimeMs || st.size !== e.size) {
          dropEntry(ref)
          try {
            e = loadEntry(e.path, st)
          } catch (err) {
            parts.push(`=== ref ${ref} ${e.path} ===\n文件变了但读不了：${err && err.code ? `${err.code}: ${err.message}` : String(err)}`)
            continue
          }
          changed = true
        }
        if (!e) {
          parts.push(`=== ref ${ref} ===\n重读没成功，用 read_many 再来一次。`)
          continue
        }
        const { text } = sliceText(e, offset, limit)
        const note = changed ? '（文件已变，重读过，旧 ref 作废）' : ''
        parts.push(`=== ${e.path} [ref ${e.ref}]${note}（${rangeLabel(e, offset, limit)}）===\n${text}`)
      }
      return { text: parts.join('\n\n') }
    },
  })
}

export function apply(ctx) {
  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() => {
      const disposeMany = registerReadMany(tools)
      const disposeRef = registerReadRef(tools)
      return () => {
        for (const d of [disposeMany, disposeRef]) if (typeof d === 'function') d()
      }
    })
  })
}

export default apply
