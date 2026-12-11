// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-iterate · 读源
 *
 * 三个来源（都是「已经写在纸上的账」）：
 *   1. shared/优化库-鱼世界.md   —— 「还有哪儿能更好」
 *   2. shared/问题集-鱼世界.md   —— 自动回溯那节（出过什么岔子）
 *   3. plugins/dsh-yuyu-world/ISSUES.md —— 没修清单
 * 再跟三处对账，去掉做过的：
 *   任务.md、改法记录.md、~/.dsh/iterate/state.json（done / skipped）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
export const IM = path.join(HOME, '.dsh', 'im')
export const OPT_FILE = path.join(IM, 'shared', '优化库-鱼世界.md')
export const PROBLEM_FILE = path.join(IM, 'shared', '问题集-鱼世界.md')
export const ISSUES_FILE = path.join(HOME, '.dsh', 'plugins', 'dsh-yuyu-world', 'ISSUES.md')
export const CHANGE_LOG = path.join(IM, 'shared', '资料', '改法记录.md')
export const TASK_FILE = path.join(IM, '任务.md')
export const STATE_DIR = path.join(HOME, '.dsh', 'iterate')
export const STATE_FILE = path.join(STATE_DIR, 'state.json')
export const PACK_DIR = path.join(IM, 'out', '候选改动')

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

export function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    return { done: [], skipped: [], packs: [], ...s }
  } catch {
    return { done: [], skipped: [], packs: [] }
  }
}

export function writeState(s) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-iterate/lib/sources.mjs", e) }
}

const norm = (s) => String(s || '').replace(/\s+/g, '')

function field(parts, name) {
  const hit = parts.find((p) => p.startsWith(name + '：') || p.startsWith(name + ':'))
  return hit ? hit.slice(name.length + 1).trim() : ''
}

/** 优化库：- 时间 · 事 · 现状：… · 可优化：… · 效果：… · P1 · 位置 */
export function parseOptimize() {
  const rows = []
  for (const line of readText(OPT_FILE).split('\n')) {
    if (!line.startsWith('- ')) continue
    const parts = line.slice(2).split(' · ')
    if (parts.length < 4) continue
    const prio = (parts.find((p) => /^P[0-3]$/.test(p.trim())) || 'P2').trim()
    rows.push({
      source: '优化库',
      priority: prio,
      what: parts[1] || '',
      now: field(parts, '现状'),
      plan: field(parts, '可优化'),
      effect: field(parts, '效果'),
      ref: OPT_FILE,
    })
  }
  return rows
}

/** 问题集自动回溯：- 时间 · kind · what · 为什么没这么干：… · 后果：… · 下次怎么改：… */
export function parseTracebackProblems() {
  const rows = []
  const text = readText(PROBLEM_FILE)
  const idx = text.indexOf('## 自动回溯')
  if (idx < 0) return rows
  for (const line of text.slice(idx).split('\n')) {
    if (!line.startsWith('- ')) continue
    const parts = line.slice(2).split(' · ')
    if (parts.length < 3) continue
    rows.push({
      source: '问题集',
      priority: /format|suspend|rate/i.test(parts[1] || '') ? 'P0' : 'P1',
      what: parts[2] || '',
      now: field(parts, '为什么没这么干'),
      plan: field(parts, '下次怎么改'),
      effect: field(parts, '后果'),
      ref: PROBLEM_FILE,
    })
  }
  return rows
}

/** ISSUES.md：表格行 | n | 位置/行 | 问题 | 修法 | 或者 | n | 现象 | 原因 | 修法 | */
export function parseIssues() {
  const rows = []
  let section = ''
  for (const line of readText(ISSUES_FILE).split('\n')) {
    const h = line.match(/^##+\s*(.*)$/)
    if (h) {
      section = h[1]
      continue
    }
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 4) continue
    if (/^-+$/.test(cells[1]) || cells[1] === '#') continue
    // 已经写过「已修/已调整/已改」的行不再推（那是历史，不是待办）
    if (/已修|已调整|已改|已加|已补/.test(line)) continue
    const prio = /P0/.test(section) ? 'P0' : /P1/.test(section) ? 'P1' : /P2/.test(section) ? 'P2' : 'P3'
    rows.push({
      source: 'ISSUES',
      priority: prio,
      what: `${cells[2] || ''} — ${cells[3] || ''}`.slice(0, 160),
      now: cells[2] || '',
      plan: cells[4] || cells[3] || '',
      effect: '',
      ref: ISSUES_FILE,
    })
  }
  return rows
}

/** 全部条目，去掉做过的 */
export function collect() {
  const state = readState()
  const done = new Set([...(state.done || []), ...(state.skipped || [])].map(norm))
  const already = norm(readText(CHANGE_LOG) + readText(TASK_FILE))
  const all = [...parseOptimize(), ...parseTracebackProblems(), ...parseIssues()]
  const seen = new Set()
  const fresh = []
  for (const it of all) {
    const key = norm(it.what)
    if (!key || key.length < 4) continue
    if (done.has(key)) continue
    if (seen.has(key)) continue
    if (already.includes(key)) continue // 改法记录/任务里已经出现过 = 做过或已在办
    seen.add(key)
    fresh.push({ ...it, id: key.slice(0, 24) })
  }
  const rank = { P0: 0, P1: 1, P2: 2, P3: 3 }
  fresh.sort((a, b) => (rank[a.priority] ?? 9) - (rank[b.priority] ?? 9))
  return fresh
}

export function existingPacks() {
  try {
    return fs
      .readdirSync(PACK_DIR)
      .filter((f) => f.endsWith('.md'))
      .map((f) => ({ name: f, mtime: fs.statSync(path.join(PACK_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
  } catch {
    return []
  }
}
