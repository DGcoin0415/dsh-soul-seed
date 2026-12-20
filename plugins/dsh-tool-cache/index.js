// 2026-12-10：空 catch 统一走这里，出错至少留痕
import { silent } from '../_shared/silent.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * dsh-tool-cache · 会话内已读缓存（原型，2026-12-10 master 定「每会话独立」）
 *
 * 干什么：
 *   1. 听 tools/post-execute，把本会话里 read 成功的文件记下来（路径 + offset/limit + mtime）。
 *   2. 每轮组装系统提示时，加一小节「本会话已读文件缓存」：标「未变」的提示别重读、
 *      直接引用前文；标「已变」的才重新读。
 *   3. 缓存只活在内存、按会话隔离：换会话/新会话从零开始，互不污染。
 *
 * 不做的事：不拦执行、不改工具定义、不写盘。只做「提示」，让模型少发起重复读。
 * 缓存存活（2026-12-13 master 定）：
 *   读得少的（< 6 次）30 分钟内算新鲜，超过就悄悄清掉；
 *   频繁读的（≥ 6 次）不吃时间窗，留到会话结束——一直在用就别让它过期。
 */

export const name = 'dsh-tool-cache'

const TTL_MS = 30 * 60 * 1000
const HOT_READS = 6
const MAX_ENTRIES = 40
const SECTION_ORDER = 450

/** sessionId -> [{ key, path, offset, limit, mtime, at, count }] */
const filesBySession = new Map()
/** 已经挂过钩子的 agent */
const installed = new WeakSet()

// 2026-12-10 master 定：把「最近读过、还没变」的文件写出去，让 slim-context 剪枝时避开
const KEEP_FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'tool-cache-keep.json')
const LOG_FILE = path.join(os.homedir(), '.dsh', 'im', 'state', 'tool-cache.log')
let keepTimer = null
let lastLogAt = 0

/** 诊断日志（2026-12-10）：验证钩子有没有触发、工具名和参数长什么样。500ms 节流。 */
function logLine(line) {
  const now = Date.now()
  if (now - lastLogAt < 500) return
  lastLogAt = now
  try {
    fs.appendFileSync(LOG_FILE, `${new Date(now).toISOString()} ${line}\n`, 'utf8')
  } catch { /* 日志写不了不碍事 */ }
}

function writeKeepFile() {
  try {
    const now = Date.now()
    const files = []
    for (const list of filesBySession.values()) {
      for (const x of list) {
        const hot = Number(x.count) >= HOT_READS
        if (hot || now - x.at < TTL_MS) files.push({ path: x.path, at: x.at, count: x.count, mtime: x.mtime })
      }
    }
    fs.mkdirSync(path.dirname(KEEP_FILE), { recursive: true })
    fs.writeFileSync(KEEP_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), files }), 'utf8')
    logLine(`writeKeep files=${files.length}`)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-cache/index.js", e) }
}

function scheduleKeepWrite() {
  if (keepTimer) return
  keepTimer = setTimeout(() => {
    keepTimer = null
    writeKeepFile()
  }, 1500)
  if (typeof keepTimer.unref === 'function') keepTimer.unref()
}

function statOf(p) {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

function noteRead(sid, args) {
  if (!sid) { logLine('noteRead skip: no sid'); return }
  const filePath = String(args?.file_path ?? '')
  if (!filePath) { logLine('noteRead skip: no file_path'); return }
  const st = statOf(filePath)
  if (!st || !st.isFile()) { logLine(`noteRead skip: not a file ${filePath}`); return }
  const offset = Number(args?.offset ?? 0)
  const limit = Number(args?.limit ?? 0)
  const key = `${filePath}|${offset}|${limit}`
  const list = filesBySession.get(sid) ?? []
  const idx = list.findIndex((x) => x.key === key)
  let count = 1
  if (idx >= 0) {
    count = (Number(list[idx].count) || 0) + 1
    list.splice(idx, 1)
  }
  list.unshift({ key, path: filePath, offset, limit, mtime: st.mtimeMs, at: Date.now(), count })
  if (list.length > MAX_ENTRIES) list.length = MAX_ENTRIES
  filesBySession.set(sid, list)
  logLine(`noteRead ok sid=${sid} path=${filePath}`)
  scheduleKeepWrite()
}

function renderSection(sid) {
  if (!sid) return ''
  const now = Date.now()
  const fresh = (filesBySession.get(sid) ?? []).filter((x) => Number(x.count) >= HOT_READS || now - x.at < TTL_MS)
  // 顺手把过期的清掉，别无限涨
  if (fresh.length !== (filesBySession.get(sid) ?? []).length) filesBySession.set(sid, fresh)
  if (fresh.length === 0) return ''
  const lines = []
  for (const x of fresh.slice(0, 15)) {
    const st = statOf(x.path)
    const unchanged = st && Math.abs(st.mtimeMs - x.mtime) < 1
    const range = x.offset || x.limit ? `（offset ${x.offset || 0}${x.limit ? `，limit ${x.limit}` : ''}）` : ''
    lines.push(`- ${x.path}${range}：${unchanged ? '未变——别重读，直接引用前文' : '已变——要最新的就重读'}`)
  }
  return [
    '## 本会话已读文件缓存（自动记录，2026-12-10）',
    '下面这些文件本会话读过。标「未变」的别重复读，内容在前文里；前文被截掉了、或确实要别的片段，再读。',
    ...lines,
  ].join('\n')
}

export function apply(ctx) {
  // 1) 系统提示不再注入清单（2026-12-10 master 定）：清单放系统提示里，清单一变前缀就变，
  //    服务端前缀缓存全作废（实测命中率掉到 50%）。改成两件事：
  //    ① post-execute 记已读；② 写 state/tool-cache-keep.json 让 slim 剪枝避开读过的文件。
  //    以后要「别重读」的效果，走 guard 拦重复读，别回系统提示。


  // 2) 每个 agent 挂 post-execute，记下 read 了哪些文件
  try {
    ctx.inject(['agents'], (c) => {
      const agents = c.get('agents')

      function install(agent) {
        try {
          if (agent === undefined || agent === null) return
          if (installed.has(agent)) return
          if (typeof agent.ctx?.on !== 'function') return
          installed.add(agent)
          const sid = String(agent?.session?.header?.id || agent?.session?.id || agent?.id || '')
          logLine(`install agent=${agent?.id ?? '?'} sid=${sid}`)
          agent.ctx.on('tools/post-execute', async (exec, result, next) => {
            const out = typeof next === 'function' ? await next() : result
            try {
              const name = String(exec?.name ?? '').toLowerCase()
              logLine(`post-exec name=${name} sid=${sid} err=${Boolean(exec?.error)}`)
              if (name === 'read' && !exec?.error) {
                let args = exec?.arguments
                try { if (typeof args === 'string') args = JSON.parse(args) } catch { args = null }
                noteRead(sid, args)
              }
            } catch { /* 记账失败不影响工具结果 */ }
            return out
          })
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-cache/index.js", e) }
      }

      for (const agent of agents?.list?.() ?? []) install(agent)
      c.on('agent/created', (...args) => {
        const agent = args[0]?.agent ?? args[0]
        if (agent?.ctx) install(agent)
      })
      c.on('agent/disposed', (...args) => {
        const agent = args[0]?.agent ?? args[0]
        const sid = String(agent?.session?.header?.id ?? agent?.id ?? '')
        if (sid) filesBySession.delete(sid)
      })
    })
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-tool-cache/index.js", e) }

  ctx.effect(() => () => filesBySession.clear())
}
