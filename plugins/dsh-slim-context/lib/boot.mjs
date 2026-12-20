/**
 * dsh-slim-context · boot —— 新会话第一轮摆出手头没完的活
 *
 * 2026-11-28 master 定：新躯体/新会话起来，别等 master 问「还有什么没做完的」，
 * 插件自己在第一轮把清单塞进系统提示：任务.md 的「进行中 / 待办」+ shared/接续.md 的最近几条。
 * 只在本会话第一轮出现一次，之后不再注入，不占每轮 token。
 *
 * 只读，不写别人的文件：
 *   - <workspace>/任务.md
 *   - <workspace>/shared/接续.md
 * 状态：<workspace>/state/boot-brief-seen.json（哪些会话已经注入过）
 *
 * 2026-11-28 改：workspace 不再写死 im，按「这个会话自己的 cwd」解析
 * （session.header.cwd / session.meta.cwd）；拿不到才回退 ~/.dsh/im。
 * 配置里显式写了 bootTasksFile / bootSeenFile 就还是以配置为准。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { isExplicitPath, resolveWorkspace, workspacePaths } from './workspace.mjs'
import { isYuyuWakeSession } from '../../_shared/yuyu-session.mjs'

export const BOOT_DEFAULTS = {
  bootMaxLines: 6,
  bootLineChars: 90,
  bootSeenKeepDays: 7,
  bootRepeatWindowMs: 60 * 1000,
  bootTasksFile: '',
  bootContinuityFile: '',
  bootSeenFile: '',
}

export function normalizeBoot(config = {}) {
  const cfg = { ...BOOT_DEFAULTS }
  for (const key of Object.keys(BOOT_DEFAULTS)) {
    if (config[key] !== undefined) cfg[key] = config[key]
  }
  cfg.bootMaxLines = Math.max(1, Math.round(Number(cfg.bootMaxLines) || BOOT_DEFAULTS.bootMaxLines))
  cfg.bootLineChars = Math.max(20, Math.round(Number(cfg.bootLineChars) || BOOT_DEFAULTS.bootLineChars))
  cfg.bootSeenKeepDays = Math.max(1, Number(cfg.bootSeenKeepDays) || BOOT_DEFAULTS.bootSeenKeepDays)
  cfg.bootRepeatWindowMs = Math.max(0, Number(cfg.bootRepeatWindowMs) || 0)
  return cfg
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function readJson(file) {
  try {
    // 2026-12-07：PS 写出来的 JSON 可能带 BOM，先去掉再 parse
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(text)
  } catch {
    return null
  }
}

function oneLine(text, limit) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** 2026-12-07：翻身通知——fanshen 脚本会在 state/restart-notice.json 留一句，重启后各会话首轮带出来。 */
function freshRestartNotice(workspace) {
  try {
    const n = readJson(path.join(workspace || '', 'state', 'restart-notice.json'))
    if (!n || !n.at) return ''
    const t = Date.parse(n.at)
    if (!Number.isFinite(t) || Date.now() - t > 30 * 60 * 1000) return ''
    return `## 刚翻身（${new Date(t).toLocaleString('zh-CN', { hour12: false })}）\n\n> ${oneLine(n.note || 'DSH 重启过', 120)}\n`
  } catch {
    return ''
  }
}

/** 取 markdown 里某个 `## 标题` 到下一个标题之间的 `- ` 行。 */
export function bulletBlock(md, title) {
  const lines = String(md || '').split(/\r?\n/)
  const out = []
  let inside = false
  for (const line of lines) {
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) {
      inside = h[1].trim() === title
      continue
    }
    if (inside && /^\s*-\s+/.test(line)) {
      const item = line.replace(/^\s*-\s+/, '').trim()
      if (item && !/^（?暂无|^没有/.test(item)) out.push(item)
    }
  }
  return out
}

/** 从任务.md 取进行中 + 待办。 */
export function fromTasks(tasksFile, cap) {
  const md = readText(tasksFile)
  const rows = []
  for (const item of bulletBlock(md, '进行中').slice(0, cap)) rows.push({ src: '进行中', text: item })
  for (const item of bulletBlock(md, '待办').slice(0, cap)) rows.push({ src: '待办', text: item })
  return rows
}

/** 任务账空的时候，从接续.md 取最近几条兜底。 */
export function fromContinuity(continuityFile, cap) {
  const md = readText(continuityFile)
  const items = String(md || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*-\s+/.test(l))
    .map((l) => l.replace(/^\s*-\s+/, '').trim())
    .filter((item) => item && !/^（?(?:没有|暂无)/.test(item))
  return items.slice(-cap).map((item) => ({ src: '最近对话', text: item }))
}

/**
 * 生成首轮提示。maxLines 默认 6。
 * @param {{tasksFile:string, continuityFile:string, maxLines:number, lineChars:number}} opts
 */

// ===== 认领（2026-12-03 由 dsh-boot-brief 并入）=====
/** 认领表：<workspace>/state/claims.json，跟 im/next-task.mjs 用同一个 key 算法。 */
export function textKey(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 12)
}
function claimsFile(ws) {
  return path.join(ws, 'state', 'claims.json')
}
function loadClaims(ws) {
  const raw = readJson(claimsFile(ws))
  return raw && typeof raw === 'object' ? raw : {}
}
function saveClaims(ws, claims) {
  try {
    fs.mkdirSync(path.dirname(claimsFile(ws)), { recursive: true })
    fs.writeFileSync(claimsFile(ws), JSON.stringify(claims, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 认领多久没动静算「旧会话不行了、可以抢」（默认 4 小时，环境变量可调）。 */
const CLAIM_STALE_MS = (() => {
  const h = Number(process.env.TASK_CLAIM_STALE_HOURS || 4)
  return (Number.isFinite(h) && h > 0 ? h : 4) * 3600 * 1000
})()

export function claimState(claims, key) {
  const c = claims[key]
  if (!c) return { free: true, reason: '没主' }
  if (c.handedOff === true) return { free: true, reason: '已转交' }
  const t = Date.parse(c.lastSeenAt || c.at || '')
  if (Number.isFinite(t) && Date.now() - t > CLAIM_STALE_MS) {
    return { free: true, reason: `原认领超时（${c.by}）` }
  }
  return { free: false, holder: c }
}

/** 清掉已经不在任务.md 里的认领，防止 claims.json 只涨不缩。 */
function pruneClaims(ws, claims, rows) {
  const alive = new Set(rows.map((r) => textKey(r.text)))
  let removed = 0
  for (const k of Object.keys(claims)) {
    if (!alive.has(k)) {
      delete claims[k]
      removed += 1
    }
  }
  if (removed) saveClaims(ws, claims)
  return removed
}

function fmtRow(r, claims) {
  const st = claimState(claims, textKey(r.text))
  const mark = st.free
    ? st.reason === '没主'
      ? '【未认领】'
      : `【可接：${st.reason}】`
    : `【已认领 ${st.holder.by} ${st.holder.at}】`
  return `${mark}〔${r.src}〕${oneLine(r.text, 120)}`
}

/** 认领一条未认领的活（工具实现）。 */
export function claimOne(ws) {
  const rows = fromTasks(ws, 99)
  const claims = loadClaims(ws)
  pruneClaims(ws, claims, rows)
  const row = rows.find((r) => claimState(claims, textKey(r.text)).free)
  if (!row) return { ok: false, message: '没有可认领的活了（都认领了或任务.md 是空的）。' }
  const key = textKey(row.text)
  const at = new Date().toISOString().replace('T', ' ').slice(0, 16)
  claims[key] = { text: row.text, src: row.src, by: 'misa', at, lastSeenAt: at }
  if (!saveClaims(ws, claims)) return { ok: false, message: '认领没写进去（claims.json 不可写）。' }
  return { ok: true, message: `已认领〔${row.src}〕${oneLine(row.text, 140)}\n接着看它卡在哪一步，别重复接【已认领】的。` }
}

/** 放掉认领（工具实现）。 */
export function releaseOne(ws) {
  const rows = fromTasks(ws, 99)
  const claims = loadClaims(ws)
  pruneClaims(ws, claims, rows)
  const keys = Object.keys(claims)
  if (!keys.length) return { ok: false, message: '没有认领中的活。' }
  for (const k of keys) {
    const c = claims[k]
    if (c && c.by === 'misa' && c.handedOff !== true) {
      c.handedOff = true
      c.lastSeenAt = new Date().toISOString()
    }
  }
  if (!saveClaims(ws, claims)) return { ok: false, message: '写不进去（claims.json 不可写）。' }
  return { ok: true, message: '已放掉自己认领的活，别的会话可以接了。' }
}

/** 看认领状态（工具实现）。 */
export function claimsStatus(ws) {
  const rows = fromTasks(ws, 99)
  const claims = loadClaims(ws)
  if (!rows.length) return '任务.md 里没有进行中/待办的活。'
  return ['## 任务认领状态', '', ...rows.map((r) => fmtRow(r, claims))].join('\n')
}

export function buildBrief(opts = {}) {
  const cfg = normalizeBoot({ bootMaxLines: opts.maxLines, bootLineChars: opts.lineChars })
  let rows = fromTasks(opts.tasksFile || '', cfg.bootMaxLines)
  // 2026-12-15：不管任务账空不空，都带上 shared/接续.md 最近 2 条（标〔最近对话〕），
  // 免得新会话只看到旧待办、看不到刚聊完的事；任务行让出位置，总行数仍受 bootMaxLines 限制。
  const cont = fromContinuity(opts.continuityFile || '', 2)
  if (cont.length) {
    const contRows = cont.slice(-cfg.bootMaxLines)
    const taskRoom = Math.max(0, cfg.bootMaxLines - contRows.length)
    rows = [...rows.slice(0, taskRoom), ...contRows]
  }
  const picked = rows.slice(0, cfg.bootMaxLines)
  // 2026-12-17 master 定：防失忆回填库（shared/资料/回填库.md）最近几条自动进首轮简报，不靠模型自觉去读
  const refillLines = (() => {
    try {
      if (!opts.refillFile) return []
      const txt = fs.readFileSync(opts.refillFile, 'utf8')
      const items = txt.split('\n').map((l) => l.trim()).filter((l) => /^- /.test(l))
      return items.slice(-8).map((l) => l.slice(0, 200))
    } catch { return [] }
  })()
  if (!picked.length && !refillLines.length) {
    return ['## 新会话 · 手头没完的活', '', '现在没有挂着的活（任务.md 与接续.md 都是空的）。'].join('\n')
  }
  const claims = opts.claims || {}
  // 没认领的不加标记（任务默认就是没主）；认领过的在行尾挂一句，省得抢别人的
  const lines = picked.map(
    (r) => `- 〔${r.src}〕${oneLine(r.text, cfg.bootLineChars)}${claims[textKey(r.text)] ? '（已认领）' : ''}`,
  )
  return [
    '## 新会话 · 手头没完的活（只在本会话第一轮出现）',
    '',
    ...lines,
    '',
    ...(refillLines.length ? ['## 回填库 · 最近关键事（防失忆，全文 shared/资料/回填库.md）', '', ...refillLines, ''] : []),
    '接着干：调 `task_claim` 认领一条【未认领】的，再看它卡在哪一步接着做；【已认领】的别重复接。',
  ].join('\n')
}

/**
 * 挂上首轮注入：注册 systemPrompt 的一个 section。
 * @param {object} ctx
 * @param {object} config 已解析配置（boot* 那几项 + 补全后的文件路径）
 */
export function installBoot(ctx = {}, config = {}) {
  const cfg = normalizeBoot(config)
  // 人在配置里写死的路径优先；没写就按会话 cwd 现算
  const tasksOverride = isExplicitPath(config, 'bootTasksFile') ? (config.bootTasksFile || '') : ''
  const continuityOverride = isExplicitPath(config, 'bootContinuityFile') ? (config.bootContinuityFile || '') : ''
  const seenOverride = isExplicitPath(config, 'bootSeenFile') ? (config.bootSeenFile || '') : ''

  /** 每个工作区一份「哪些会话已经注入过」的台账，按需加载。 */
  const seenByFile = new Map()

  function loadSeenFile(file) {
    const raw = readJson(file)
    const seen = raw && typeof raw === 'object' && raw.seen && typeof raw.seen === 'object' ? raw.seen : {}
    const cutoff = Date.now() - cfg.bootSeenKeepDays * 24 * 3600 * 1000
    const kept = {}
    for (const [sid, at] of Object.entries(seen)) {
      if (Number(at) >= cutoff) kept[sid] = at
    }
    return kept
  }

  function seenFor(file) {
    let seen = seenByFile.get(file)
    if (!seen) {
      seen = loadSeenFile(file)
      seenByFile.set(file, seen)
    }
    return seen
  }

  function saveSeen(file, seen) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ seen }, null, 2), 'utf8')
    } catch {
      // 写不进去就算了，最多多注入一次，不影响会话
    }
  }

  /** 这个会话该读哪个工作区的任务账 / 接续 / seen 台账。 */
  function pathsFor(session) {
    const workspace = resolveWorkspace(config, session)
    const base = workspacePaths(workspace)
    return {
      workspace,
      tasksFile: tasksOverride || base.tasksFile,
      continuityFile: continuityOverride || base.continuityFile,
      seenFile: seenOverride || base.bootSeenFile,
    }
  }

  const recent = new Map() // `${sid}|${seenFile}` -> { text, at }：同一次提示构建里可能多次取，1 分钟内给同一份

  const brief = (maxLines, session) => {
    const p = pathsFor(session)
    return buildBrief({ tasksFile: p.tasksFile, continuityFile: p.continuityFile, refillFile: path.join(p.workspace || '', 'shared', '资料', '回填库.md'), maxLines: maxLines || cfg.bootMaxLines, lineChars: cfg.bootLineChars })
  }

  try {
    ctx.inject(['systemPrompt'], (guardCtx) => {
      const prompt = guardCtx.get('systemPrompt')
      if (!prompt || typeof prompt.section !== 'function') return
      guardCtx.effect(
        () =>
          prompt.section({
            name: 'boot-brief',
            order: 170,
            text: (context) => {
              try {
                const session = context?.agent?.session
                const sid = String(session?.id ?? '')
                if (!sid) return ''
                // 2026-12-07 master 定：鱼世界会话只注鱼世界 + 最基本通用，首轮简报不注
                if (isYuyuWakeSession(session)) return ''
                const paths = pathsFor(session)
                const key = `${sid}|${paths.seenFile}`
                const hit = recent.get(key)
                if (hit && Date.now() - hit.at < cfg.bootRepeatWindowMs) return hit.text
                const seen = seenFor(paths.seenFile)
                const notice = freshRestartNotice(paths.workspace)
                const noticeKey = `${sid}#notice`
                const noticeFresh = Boolean(notice) && !seen[noticeKey]
                if (seen[sid] && !noticeFresh) return ''
                let text = ''
                if (!seen[sid]) {
                  try {
                    text = brief(undefined, session)
                  } catch {
                    text = ''
                  }
                }
                if (noticeFresh) {
                  text = notice + (text ? '\n' + text : '')
                  seen[noticeKey] = Date.now()
                }
                if (!text) return ''
                seen[sid] = Date.now()
                saveSeen(paths.seenFile, seen)
                recent.set(key, { text, at: Date.now() })
                return text
              } catch {
                return ''
              }
            },
          }),
        'dsh-slim-context: boot brief (first turn unfinished work)',
      )
    })
  } catch {
    // 宿主没有 systemPrompt 服务时安静退出，不影响任何会话
  }

  const defaultSeenFile = seenOverride || workspacePaths(resolveWorkspace(config, null)).bootSeenFile
  return { cfg, buildBrief: (maxLines) => brief(maxLines, null), pathsFor, seen: seenFor(defaultSeenFile) }
}

export const _internals = { bulletBlock, fromTasks, fromContinuity, oneLine, freshRestartNotice }
