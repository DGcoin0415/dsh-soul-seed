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
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { bulletBlock } from './boot.mjs'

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
  recentUserTexts = [],
  tasksText = '',
  continuityText = '',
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
    `- 触发：${triggerLine}（本地拼装，不调模型）`,
    '',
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
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.restored.mjs", e) }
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
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff.restored.mjs", e) }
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

export function createHandoff({ cfg: raw, readFile = readSource } = {}) {
  const cfg = normalizeHandoff(raw)
  const file = raw?.handoffFile || ''
  const logFile = raw?.handoffLogFile || ''

  function write(input = {}) {
    const out = { ok: true, written: false, reason: '', file, chars: 0, mode: '' }
    try {
      if (!cfg.handoffOnCompress) return { ...out, reason: '交接只在压缩后写（handoffOnCompress=false）' }
      if (!input.afterTrim) return { ...out, reason: '没有压缩，不写交接' }
      const sid = String(input.sessionId || '').trim()
      if (!sid) return { ...out, ok: false, reason: '没有会话 id' }
      if (!file) return { ...out, ok: false, reason: '没给交接文件路径' }
      const text = buildHandoffText({
        sessionId: sid,
        recentUserTexts: input.recentUserTexts || [],
        tasksText: readFile(raw?.handoffTasksFile || ''),
        continuityText: readFile(raw?.handoffContinuityFile || ''),
        prunedCount: input.prunedCount,
        trigger: input.trigger || 'compress',
        idleMinutes: input.idleMinutes,
        at: input.at,
        maxLines: cfg.handoffMaxLines,
        lineChars: cfg.handoffLineChars,
        maxSourceChars: cfg.handoffMaxSourceChars,
      })
      const mode = atomicWrite(file, text)
      out.written = true
      out.mode = mode
      out.chars = text.length
      appendHandoffLog(
        logFile,
        `会话 ${sid.slice(-8)} ${triggerLogLabel(input)}写入交接（${text.length} 字${mode === 'direct' ? '，rename 失败改直接写' : ''}）`,
      )
      return out
    } catch (e) {
      appendHandoffLog(logFile, `会话 ${input.sessionId || '?'} 写交接失败：${String(e?.message || e)}`)
      return { ...out, ok: false, reason: String(e?.message || e) }
    }
  }

  return { cfg, write, file }
}

/**
 * 挂上交接模块。新设计不再监听 session/event、也不再按百分比分档；
 * 它只暴露一个 write()，由裁剪模块在真的压过之后调用。
 * @param {object} ctx
 * @param {object} config 已解析配置（路径已补全）
 */
export function installHandoff(ctx = {}, config = {}) {
  const cfg = normalizeHandoff(config)
  const logFile = config.handoffLogFile || ''
  if (!config.handoffFile) {
    appendHandoffLog(logFile, '交接模块没挂上：缺 handoffFile')
    return { cfg, write: () => ({ ok: false, written: false, reason: '缺 handoffFile' }), skipped: '缺 handoffFile' }
  }
  const writer = createHandoff({
    cfg: {
      ...cfg,
      handoffFile: config.handoffFile,
      handoffLogFile: logFile,
      handoffTasksFile: config.handoffTasksFile || '',
      handoffContinuityFile: config.handoffContinuityFile || '',
    },
  })
  appendHandoffLog(
    logFile,
    `交接模块加载：只在兜底压缩后写一次 → ${config.handoffFile}`
    + `（来源 ${config.handoffTasksFile || '-'} / ${config.handoffContinuityFile || '-'}）`,
  )
  return { cfg: writer.cfg, write: writer.write, file: writer.file }
}

export const _internals = { clip, oneLine }
