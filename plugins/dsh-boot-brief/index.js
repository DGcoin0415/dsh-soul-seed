/**
 * dsh-boot-brief — 新会话第一轮自动摆出手头没完的活
 *
 * 2026-11-28 master 定：新躯体/新会话起来，别等 master 问「还有什么没做完的」，
 * 插件自己在第一轮把清单塞进系统提示：任务.md 的「进行中 / 待办」+ shared/接续.md 的「没完的」。
 * 只在本会话第一轮出现一次，之后不再注入，不占每轮 token。
 *
 * 只读，不写别人的文件：
 *   - <工作区>/任务.md
 *   - <工作区>/shared/接续.md
 *
 * 状态：<工作区>/state/boot-brief-seen.json（哪些会话已经注入过）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-boot-brief'

const MAX_LINES = 6
const LINE_CHARS = 90
const SEEN_KEEP_DAYS = 7
const REPEAT_WINDOW_MS = 60 * 1000

function workspaceDir() {
  const env = String(process.env.DSH_BOOT_BRIEF_HOME || '').trim()
  return env ? path.resolve(env) : path.join(os.homedir(), '.dsh', 'im')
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
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function oneLine(text, limit = LINE_CHARS) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** 取 markdown 里某个 `## 标题` 到下一个 `## ` 之间的 `- ` 行。 */
function bulletBlock(md, title) {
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
function fromTasks(ws, cap) {
  const md = readText(path.join(ws, '任务.md'))
  const rows = []
  for (const item of bulletBlock(md, '进行中').slice(0, cap)) rows.push({ src: '进行中', text: item })
  for (const item of bulletBlock(md, '待办').slice(0, cap)) rows.push({ src: '待办', text: item })
  return rows
}

/** 任务账空的时候，从接续.md 取最近几条对话兜底（12:00 那版接续没有「没完的」小节）。 */
function fromContinuity(ws, cap) {
  const md = readText(path.join(ws, 'shared', '接续.md'))
  const items = String(md || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*-\s+/.test(l))
    .map((l) => l.replace(/^\s*-\s+/, '').trim())
    .filter(Boolean)
  return items.slice(-cap).map((item) => ({ src: '最近对话', text: item }))
}

export function buildBrief(ws = workspaceDir(), maxLines = MAX_LINES) {
  let rows = fromTasks(ws, maxLines)
  // 任务账是空的，才拿最近对话兜底，免得没活时注入一堆闲聊
  if (!rows.length) rows = fromContinuity(ws, 2)
  const picked = rows.slice(0, maxLines)
  if (!picked.length) {
    return ['## 新会话 · 手头没完的活', '', '现在没有挂着的活（任务.md 与接续.md 都是空的）。'].join('\n')
  }
  const lines = picked.map((r) => `- 〔${r.src}〕${oneLine(r.text)}`)
  return [
    '## 新会话 · 手头没完的活（只在本会话第一轮出现）',
    '',
    ...lines,
    '',
    '有活就先按 任务.md 的顺序接，别等 master 问；接的时候先看这活卡在哪一步。',
  ].join('\n')
}

export const _internals = { buildBrief, bulletBlock, fromTasks, fromContinuity, workspaceDir }

export function apply(ctx) {
  const ws = workspaceDir()
  const seenFile = path.join(ws, 'state', 'boot-brief-seen.json')

  function loadSeen() {
    const raw = readJson(seenFile)
    const seen = raw && typeof raw === 'object' && raw.seen && typeof raw.seen === 'object' ? raw.seen : {}
    const cutoff = Date.now() - SEEN_KEEP_DAYS * 24 * 3600 * 1000
    const kept = {}
    for (const [sid, at] of Object.entries(seen)) {
      if (Number(at) >= cutoff) kept[sid] = at
    }
    return kept
  }

  function saveSeen(seen) {
    try {
      fs.mkdirSync(path.dirname(seenFile), { recursive: true })
      fs.writeFileSync(seenFile, JSON.stringify({ seen }, null, 2), 'utf8')
    } catch {
      // 写不进去就算了，最多多注入一次，不影响会话
    }
  }

  const seen = loadSeen()
  const recent = new Map() // sid -> { text, at }：同一次提示构建里可能多次取，1 分钟内给同一份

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
                const sid = String(context?.agent?.session?.id ?? '')
                if (!sid) return ''
                const hit = recent.get(sid)
                if (hit && Date.now() - hit.at < REPEAT_WINDOW_MS) return hit.text
                if (seen[sid]) return ''
                let text = ''
                try {
                  text = buildBrief(ws)
                } catch {
                  return ''
                }
                seen[sid] = Date.now()
                saveSeen(seen)
                recent.set(sid, { text, at: Date.now() })
                return text
              } catch {
                return ''
              }
            },
          }),
        'dsh-boot-brief: first-turn unfinished work',
      )
    })
  } catch {
    // 宿主没有 systemPrompt 服务时安静退出，不影响任何会话
  }
}
