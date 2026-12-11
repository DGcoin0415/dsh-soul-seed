// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-slim-context · handoff —— 每次兜底压缩后写一份交接
 *
 * 2026-11-28 master 定（20:33 + 20:34）：
 *   - 触发点：只有兜底裁剪真的发生了 surface 替换之后才写一次；没压缩就不写；
 *   - 内容照 `shared/接续.md` 的写法：挂着没完的活 → 下一步该干什么 → 最近干到哪；
 *   - 本地拼装（读 任务.md + shared/接续.md + 当前会话最近几条用户话），**不调模型**；
 *   - 不写上下文百分比，也不写「该换会话」这类话；
 *   - 旧的「60% 起每涨 5% 分档写」逻辑和 `state/handoff-buckets.json` 已删掉。
 *
 * 写入口：<workspace>/shared/交接.md；日志：<workspace>/state/handoff.log
 *
 * 2026-11-28 改（按工作区 + 按会话）：
 *   - workspace 不再写死 im：用该会话自己的 cwd（session.header.cwd / session.meta.cwd），
 *     拿不到才回退 ~/.dsh/im；配置里显式写了就以配置为准。
 *   - 每个会话写自己的 `shared/交接/<会话id>.md`，多会话同时压缩不会互相覆盖；
 *     另外把最近一份同步镜像到 `shared/交接.md`，兼容老读法（文件头带会话 id）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { bulletBlock } from './boot.mjs'
import { appendFold } from './folds.mjs'
import {
  isExplicitPath,
  isWorkspaceExplicit,
  resolveWorkspace,
  resolveWorkspaceForCwd,
  safeSessionFile,
  workspacePaths,
} from './workspace.mjs'

export const HANDOFF_DEFAULTS = {
  handoffOnCompress: true,        // 只在压缩后写；false = 交接模块不写
  handoffFile: '',                // 空 = <workspace>/shared/交接.md
  handoffLogFile: '',             // 空 = <workspace>/state/handoff.log
  handoffTasksFile: '',           // 空 = <workspace>/任务.md
  handoffContinuityFile: '',      // 空 = <workspace>/shared/接续.md
  handoffUserMessages: 3,         // 摘当前会话最近几条用户话
  handoffMaxLines: 8,             // 每个小节最多几行
  handoffLineChars: 120,          // 每行最多多少字
  handoffMaxSourceChars: 20000,   // 每份来源最多拼多少字，防源头文件疯长
}

/** 找 causal-client.mjs（联想插件的边库客户端）。跟 fold-rounds / idle / trim 里那份同源，找不到返回 null。 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.mjs", e) }
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.mjs", e) }
  }
  return null
}

/** 最近 3 条因果/联想边（给交接用，失败就空）。 */
function readRecentEdges() {
  try {
    const dir = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'memory-index')
    const f = path.join(dir, 'causal.jsonl')
    if (!fs.existsSync(f)) return ''
    const lines = fs.readFileSync(f, 'utf8').trim().split('\n').slice(-3)
    return lines.map((l) => { try { const r = JSON.parse(l); return r.cause + ' → ' + r.effect } catch { return '' } }).filter(Boolean).join('\n')
  } catch { return '' }
}

/** 当天日记/接续里最靠后的几行（给交接用）。 */
function readDiary(sharedDir) {
  try {
    const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
    const cands = [path.join(sharedDir, '今日行程.md'), path.join(sharedDir, '接续.md')]
    for (const f of cands) {
      if (!fs.existsSync(f)) continue
      const txt = fs.readFileSync(f, 'utf8')
      if (!txt.includes(d) && !f.endsWith('接续.md')) continue
      const rows = txt.split('\n').filter((l) => l.trim()).slice(-6)
      if (rows.length) return rows.join('\n')
    }
    return ''
  } catch { return '' }
}

export function normalizeHandoff(config = {}) {
  const cfg = { ...HANDOFF_DEFAULTS }
  for (const key of Object.keys(HANDOFF_DEFAULTS)) {
    if (config[key] !== undefined) cfg[key] = config[key]
  }
  cfg.handoffOnCompress = cfg.handoffOnCompress !== false
  cfg.handoffUserMessages = Math.max(0, Math.round(Number(cfg.handoffUserMessages) || 0))
  cfg.handoffMaxLines = Math.max(1, Math.round(Number(cfg.handoffMaxLines) || HANDOFF_DEFAULTS.handoffMaxLines))
  cfg.handoffLineChars = Math.max(20, Math.round(Number(cfg.handoffLineChars) || HANDOFF_DEFAULTS.handoffLineChars))
  cfg.handoffMaxSourceChars = Math.max(1000, Math.round(Number(cfg.handoffMaxSourceChars) || HANDOFF_DEFAULTS.handoffMaxSourceChars))
  return cfg
}

export function nowStamp(ms = Date.now()) {
  return new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

function clip(text, max) {
  const s = String(text || '')
  if (s.length <= max) return s
  return `${s.slice(0, max)}\n\n…（已截断，共 ${s.length} 字，原文见文件）`
}

function oneLine(text, limit) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

export function readSource(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

/**
 * 整份交接内容（照 shared/接续.md 的写法，不写百分比）。
 * @param {object} opts
 * @param {string} opts.sessionId
 * @param {string[]} [opts.recentUserTexts] 当前会话最近几条用户话
 * @param {string} [opts.tasksText] 任务.md 原文
 * @param {string} [opts.continuityText] shared/接续.md 原文
 * @param {number} [opts.prunedCount] 这次压了几条工具输出
 * @returns {string}
 */
export function buildHandoffText({
  sessionId,
  workspace = '',
  tasksFile = '',
  continuityFile = '',
  handoffFile = '',
  recentUserTexts = [],
  tasksText = '',
  continuityText = '',
  nowText = '',
  edgesText = '',
  diaryText = '',
  prunedCount = 0,
  trigger = 'compress',
  idleMinutes = 0,
  at = Date.now(),
  maxLines = 8,
  lineChars = 120,
  maxSourceChars = 20000,
} = {}) {
  const tasks = clip(tasksText, maxSourceChars)
  const continuity = clip(continuityText, maxSourceChars)
  const running = bulletBlock(tasks, '进行中').slice(0, maxLines)
  const todo = bulletBlock(tasks, '待办').slice(0, maxLines)
  const openContinuity = bulletBlock(continuity, '没完的').slice(-maxLines)
  const doneContinuity = bulletBlock(continuity, '刚完成').slice(-1)

  const openRows = [...running, ...todo].slice(0, maxLines)
  const openLines = openRows.length
    ? openRows.map((text) => `- ${oneLine(text, lineChars)}`)
    : (openContinuity.length
      ? openContinuity.slice(-maxLines).map((text) => `- ${oneLine(text, lineChars)}`)
      : ['- （任务账里没有挂着的活）'])

  let nextLine
  if (running.length) nextLine = `- 接着做「${oneLine(running[0], lineChars)}」`
  else if (todo.length) nextLine = `- 从待办里挑一件开始：「${oneLine(todo[0], lineChars)}」`
  else if (openContinuity.length) nextLine = `- 接续里最近一条：「${oneLine(openContinuity[openContinuity.length - 1], lineChars)}」`
  else nextLine = '- 看 `shared/现在.md`，问 master 要接什么'

  const heard = (Array.isArray(recentUserTexts) ? recentUserTexts : [])
    .filter(Boolean)
    .slice(-Math.max(1, Number(maxLines) || 3))
  const recentLines = [
    ...heard.map((text) => `- 你说：${oneLine(text, lineChars)}`),
    ...openContinuity.slice(-2).map((text) => `- 接续：${oneLine(text, lineChars)}`),
    ...doneContinuity.map((text) => `- 刚完成：${oneLine(text, lineChars)}`),
  ]
  const recentBlock = recentLines.length ? recentLines : ['- （这个会话还没有可摘的对话）']

  // 多来源：现在.md 的「手头」、最近因果边、当天日记
  const nowLines = []
  const nowHead = bulletBlock(nowText, '手头').slice(-3)
  const nowTodo = bulletBlock(nowText, '在做').slice(-3)
  for (const x of [...nowHead, ...nowTodo]) nowLines.push(`- ${oneLine(x, lineChars)}`)
  const edgeRows = String(edgesText || '')
    .split('\n')
    .filter((l) => l.trim())
    .slice(-3)
  if (edgeRows.length) {
    nowLines.push('- 最近的因果/联想：')
    for (const e of edgeRows) nowLines.push(`  · ${oneLine(e, lineChars)}`)
  }
  const diaryRows = String(diaryText || '')
    .split('\n')
    .filter((l) => /^\s*[-*•]/.test(l) || /^\d+[.、]/.test(l.trim()))
    .slice(-3)
  if (diaryRows.length) {
    nowLines.push('- 今天的记录：')
    for (const d of diaryRows) nowLines.push(`  · ${oneLine(d.replace(/^\s*[-*•]\s*/, ''), lineChars)}`)
  }

  const count = Math.max(0, Number(prunedCount) || 0)
  const triggerLine = trigger === 'idle'
    ? `闲置 ${Math.max(0, Number(idleMinutes) || 0)} 分钟归档 ${count} 条后自动写`
    : trigger === 'task-done'
      ? `事件结束（任务.md 办完）归档 ${count} 条后自动写`
      : trigger === 'user-done'
        ? `事件结束（主人说办完）归档 ${count} 条后自动写`
        : trigger === 'tool-batch'
          ? `工具批次归档 ${count} 条后自动写`
          : trigger === 'combined'
            ? `整轮 + 工具批次归档 ${count} 条后自动写`
            : `兜底压缩 ${count} 条工具输出后自动写`

  return [
    '# 会话交接（压缩后自动写）',
    '',
    `- 写于：${nowStamp(at)}`,
    `- 会话：${sessionId || '(未知)'}`,
    ...(workspace ? [`- 工作区：${workspace}`] : []),
    ...(tasksFile ? [`- 任务账：${tasksFile}`] : []),
    ...(continuityFile ? [`- 接续：${continuityFile}`] : []),
    ...(handoffFile ? [`- 交接：${handoffFile}`] : []),
    `- 触发：${triggerLine}（本地拼装，不调模型）`,
    '',
    // 2026-12-08 master 定（「不要只看一个」）：交接不能只抄任务/接续一路——
    // 手上在做什么（现在.md）、最近的因果/联想边、当天日记/复跑记录都要汇进来。
    ...(nowLines.length ? ['## 现在什么样', '', ...nowLines, ''] : []),
    '## 没完的活',
    '',
    ...openLines,
    '',
    '## 下一步',
    '',
    nextLine,
    '',
    '## 最近干到哪',
    '',
    ...recentBlock,
    '',
    '## 新会话先读',
    '1. `shared/现在.md`（手头没完的）',
    '2. `任务.md`（在办的活）',
    '3. `shared/接续.md`（最近对话原文）',
    '',
  ].join('\n')
}

/** 原子写：同目录 tmp + rename；rename 连续失败就退成直接写（宁可暂时不原子，也别把交接丢了）。 */
export function atomicWrite(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, text, 'utf8')
      fs.renameSync(tmp, file)
      return 'rename'
    } catch (e) {
      lastError = e
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.mjs", e) }
    }
  }
  fs.writeFileSync(file, text, 'utf8')
  return 'direct'
}

export function appendHandoffLog(logFile, text) {
  if (!logFile) return
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`, 'utf8')
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.mjs", e) }
}

/**
 * 交接写入器。调用方只在「surface 替换真的发生」之后调 write({ afterTrim: true })；
 * 没有 afterTrim 标记的调用一律不写（这条就是「没压缩绝不写」的硬闸门）。
 * @param {object} opts
 * @param {object} opts.cfg 已解析配置（handoff* 那几项；路径由装配层补全）
 * @param {Function} [opts.readFile] 测试时替换读文件
 */

function triggerLogLabel(input = {}) {
  switch (input.trigger) {
    case 'idle': return '闲置后'
    case 'task-done': return '任务办完后'
    case 'user-done': return '主人说办完后'
    case 'tool-batch': return '工具批次后'
    case 'combined': return '整轮+工具批次后'
    default: return '压缩后'
  }
}

export function createHandoff({ cfg: raw, readFile = readSource, sessionCwd: sessionCwdIn = '' } = {}) {
  const cfg = normalizeHandoff(raw)
  // 会话自己的 cwd（装配时从真实会话注入，或者写入时由 trim/idle 带进来）
  const baseCwd = sessionCwdIn || raw?.sessionCwd || ''
  const explicitTasks = isExplicitPath(raw, 'handoffTasksFile') ? raw.handoffTasksFile : ''
  const explicitContinuity = isExplicitPath(raw, 'handoffContinuityFile') ? raw.handoffContinuityFile : ''

  /**
   * 装配期的兜底工作区：配置里的 workspace 为空时（2026-11-29 改成不再写死 im），
   * 从装配时按工作区填好的默认路径反推，别让没有 cwd 的会话掉回 im。
   */
  function inferWorkspace() {
    const ws = raw && typeof raw.workspace === 'string' ? raw.workspace.trim() : ''
    if (ws) return ws
    const tasks = raw && raw.handoffTasksFile
    if (tasks && !isExplicitPath(raw, 'handoffTasksFile') && path.isAbsolute(tasks)) {
      return path.dirname(tasks)
    }
    for (const key of ['handoffFile', 'handoffDir', 'handoffLogFile', 'handoffContinuityFile']) {
      const v = raw && raw[key]
      if (!v || isExplicitPath(raw, key) || !path.isAbsolute(v)) continue
      const parent = path.dirname(v)
      return path.basename(parent) === 'shared' || path.basename(parent) === 'state'
        ? path.dirname(parent)
        : parent
    }
    return ''
  }

  /** 这次写入该落到哪个工作区、哪个会话文件（按会话 cwd 解析）。 */
  function targets(cwd = '') {
    // 配置里派生出来的文件路径（相对某个工作区）比「会话 cwd」更可信：
    // 自测和装配期拿到的 cwd 可能是进程目录，按它去找 任务.md 会落空。
    const inferred = inferWorkspace()
    const workspace = isWorkspaceExplicit(raw) && raw.workspace
      ? raw.workspace
      : (inferred || cwd || baseCwd || '')
    const where = workspacePaths(resolveWorkspaceForCwd(raw, workspace))
    if (process.env.HANDOFF_DEBUG) {
      process.stderr.write(`[hoff] cwd=${cwd} explicit=${isWorkspaceExplicit(raw)} rawWs=${JSON.stringify(raw && raw.workspace)} inferred=${inferred} -> ws=${where.workspace} tasks=${path.join(where.workspace, '任务.md')}\n`)
    }
    const dir = isExplicitPath(raw, 'handoffDir') && raw.handoffDir ? path.resolve(raw.handoffDir) : where.handoffDir
    const latest = isExplicitPath(raw, 'handoffFile') && raw.handoffFile
      ? path.resolve(raw.handoffFile)
      : where.handoffFile
    return {
      ...where,
      handoffDir: dir,
      // 每会话一份：多会话同时压缩不会互相覆盖
      sessionDir: dir,
      // 最近一份镜像：兼容老读法（根页「看 shared/交接.md」还认这个文件）
      latestFile: latest,
      tasksFile: explicitTasks || where.tasksFile,
      continuityFile: explicitContinuity || where.continuityFile,
    }
  }

  function write(input = {}) {
    const t = targets(input.sessionCwd || input.cwd || baseCwd)
    const sid = String(input.sessionId || '').trim()
    const file = sid ? path.join(t.sessionDir, `${safeSessionFile(sid)}.md`) : ''
    const out = {
      ok: true, written: false, reason: '', file: file || t.latestFile,
      latestFile: t.latestFile, workspace: t.workspace, chars: 0, mode: '', mirrorMode: '',
    }
    try {
      if (!cfg.handoffOnCompress) return { ...out, reason: '交接只在压缩后写（handoffOnCompress=false）' }
      if (!input.afterTrim) return { ...out, reason: '没有压缩，不写交接' }
      if (!sid) return { ...out, ok: false, reason: '没有会话 id' }
      if (!file) return { ...out, ok: false, reason: '没给交接文件路径' }
      if (process.env.HOFF_DEBUG) {
        const txt = readFile(t.tasksFile)
        console.error('DBG tasksFile=', t.tasksFile, 'exists=', fs.existsSync(t.tasksFile), 'len=', String(txt || '').length, 'ws=', t.workspace)
      }
      const text = buildHandoffText({
        sessionId: sid,
        workspace: t.workspace,
        recentUserTexts: input.recentUserTexts || [],
        tasksText: readFile(t.tasksFile || ''),
        continuityText: readFile(t.continuityFile || ''),
        // 2026-12-08 多来源：现在.md / 最近因果边 / 当天日记
        nowText: readFile(path.join(t.workspace, 'shared', '现在.md')),
        edgesText: readRecentEdges(),
        diaryText: readDiary(path.join(t.workspace, 'shared')),
        tasksFile: t.tasksFile,
        continuityFile: t.continuityFile,
        handoffFile: file,
        prunedCount: input.prunedCount,
        trigger: input.trigger || 'compress',
        idleMinutes: input.idleMinutes,
        at: input.at,
        maxLines: cfg.handoffMaxLines,
        lineChars: cfg.handoffLineChars,
        maxSourceChars: cfg.handoffMaxSourceChars,
      })
      const mode = atomicWrite(file, text)
      // 最近一份镜像（老读法）；每会话那份已经写好了，镜像覆盖也不丢东西
      let mirrorMode = ''
      if (cfg.handoffMirror !== false && t.latestFile && path.resolve(t.latestFile) !== path.resolve(file)) {
        mirrorMode = atomicWrite(t.latestFile, text)
      }
      out.written = true
      out.mode = mode
      out.mirrorMode = mirrorMode
      out.chars = text.length
      appendHandoffLog(
        cfg.handoffLogFile,
        `会话 ${sid.slice(-8)} ${triggerLogLabel(input)}写入交接（${text.length} 字`
        + `，工作区 ${t.workspace}，本会话 ${path.basename(file)}`
        + `${mirrorMode ? '，并更新最近一份' : ''}${mode === 'direct' ? '，rename 失败改直接写' : ''}）`,
      )
      // 同一次压缩里顺手往 shared/折叠.md 追一条节点（失败只记日志，不影响交接）
      try {
        let relHandoff = path.relative(t.workspace || '', file)
        if (!relHandoff || relHandoff.startsWith('..') || path.isAbsolute(relHandoff)) {
          relHandoff = path.join('shared', '交接', path.basename(file))
        }
        out.fold = appendFold({
          workspace: t.workspace,
          sessionId: sid,
          handoffText: text,
          at: input.at || Date.now(),
          sessionFile: relHandoff.split(path.sep).join('/'),
          config: raw,
        })
        if (out.fold && out.fold.ok === false) {
          appendHandoffLog(cfg.handoffLogFile, `写折叠节点失败：${out.fold.reason || out.fold.reason_code || '未知'}`)
        }
      } catch (e) {
        appendHandoffLog(cfg.handoffLogFile, `写折叠节点失败：${String(e?.message || e)}`)
      }
      // 往记忆页追一行摘要：入口统一到 shared/记忆.md，本会话全份仍留在 shared/交接/<id>.md（2026-12-01 定）
      try {
        const memFile = path.join(t.workspace || '', 'shared', '记忆.md')
        if (t.workspace && fs.existsSync(memFile)) {
          const brief = text.split('\n')
            .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
            .filter((l) => l && !l.startsWith('---'))
            .slice(0, 3).join('；')
          const when = new Date(input.at || Date.now()).toISOString().slice(0, 16).replace('T', ' ')
          const line = `- ${when} · 会话 ${sid.slice(-8)} 交接 · ${brief.slice(0, 180)}`
          const cur = fs.readFileSync(memFile, 'utf8')
          const marker = '## 六、交接快照'
          const next = cur.includes(marker)
            ? `${cur.trimEnd()}\n${line}\n`
            : `${cur.trimEnd()}\n\n${marker}\n\n> 每次压缩自动追加一行；全份在 \`shared/交接/<会话id>.md\`。\n\n${line}\n`
          out.memoryMode = atomicWrite(memFile, next)
          // 落盘边（2026-12-03 补）：交接写进 记忆.md/交接文件，记一条因果边，供联想和「内容已落盘」判断
          void (async () => {
            try {
              const url = causalClientUrl()
              if (!url) return
              const { recordEdge } = await import(url)
              await recordEdge({
                cause: `会话 ${sid.slice(-8)} 写了交接（${triggerLogLabel(input)}）`,
                effect: `写进 shared/记忆.md 和 shared/交接/${path.basename(file)}（落盘）`,
                tags: ['交接', '落盘', '记忆'],
                source: `slim-context:handoff#${sid}#${path.basename(file)}`,
              })
            } catch (e) {
              appendHandoffLog(cfg.handoffLogFile, `落盘因果边失败：${String(e?.message || e)}`)
            }
          })()
        }
      } catch (e) {
        appendHandoffLog(cfg.handoffLogFile, `写记忆页摘要失败：${String(e?.message || e)}`)
      }
      return out
    } catch (e) {
      appendHandoffLog(cfg.handoffLogFile, `会话 ${input.sessionId || '?'} 写交接失败：${String(e?.message || e)}`)
      return { ...out, ok: false, reason: String(e?.message || e) }
    }
  }

  return { cfg, write, file: cfg.handoffFile, targets, workspacePaths: (cwd = '') => targets(cwd) }
}

/**
 * 挂上交接模块。新设计不再监听 session/event、也不再按百分比分档；
 * 它只暴露一个 write()，由裁剪模块在真的压过之后调用。
 * @param {object} ctx
 * @param {object} config 已解析配置（路径已补全）
 */
export function installHandoff(ctx = {}, config = {}) {
  const cfg = normalizeHandoff(config)
  // 交接文件本身按工作区落盘；文件里的「任务账 / 接续」来源也按会话 cwd 解析。
  // 装配那一刻还没有会话对象，就先按配置里的 workspace 兜底算；真写的时候
  // trim / idle 会把 session.header.cwd 带进来，读的就是那个工作区的任务账。
  const initial = resolveWorkspace(config, null)
  const paths = workspacePaths(initial)
  const handoffFile = isExplicitPath(config, 'handoffFile') ? config.handoffFile : paths.handoffFile
  const logFile = isExplicitPath(config, 'handoffLogFile') ? config.handoffLogFile : paths.handoffLogFile
  if (!handoffFile) {
    appendHandoffLog(logFile, '交接模块没挂上：缺 handoffFile')
    return { cfg, write: () => ({ ok: false, written: false, reason: '缺 handoffFile' }), skipped: '缺 handoffFile' }
  }
  const writer = createHandoff({
    cfg: {
      ...cfg,
      // 只有配置里显式指定了 workspace（自测 / 老配置）才固定用它；
      // 没指定时留空，写入那一刻按会话自己的 cwd 现算（2026-11-29 修：normalizeHandoff 只保留交接字段，workspace 会被丢掉）
      ...(isWorkspaceExplicit(config) ? { workspace: config.workspace, workspaceExplicit: true } : {}),
      handoffFile,
      handoffLogFile: logFile,
      // 空 = 写的时候按会话 cwd 现算；显式写了才固定
      handoffTasksFile: isExplicitPath(config, 'handoffTasksFile') ? config.handoffTasksFile : '',
      handoffContinuityFile: isExplicitPath(config, 'handoffContinuityFile') ? config.handoffContinuityFile : '',
    },
  })
  appendHandoffLog(
    logFile,
    `交接模块加载：只在兜底压缩后写一次 → ${handoffFile}`
    + `（任务账 / 接续按会话 cwd 解析，拿不到才用 ${initial}）`,
  )
  return { cfg: writer.cfg, write: writer.write, file: writer.file, rebase: writer.rebase, workspacePaths: writer.workspacePaths }
}

export const _internals = { clip, oneLine }
