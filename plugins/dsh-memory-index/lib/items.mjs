/**
 * items.mjs —— 通用「物品层」（2026-12-01 master 定：不绑鱼世界，所有插件共用）
 * 数据：~/.dsh/memory-index/items.jsonl；事件必带表：shared/资料/事件联想.md
 * 对外：addItem / listItems / itemTags / checkEventItems / parseEvents
 * 别的插件直接 import 这几个函数即可，不必各自重写。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
export const ITEMS_FILE = path.join(INDEX_DIR, 'items.jsonl')
export const EVENTS_MD = process.env.DSH_EVENTS_MD
  || path.join(os.homedir(), '.dsh', 'im', 'shared', '资料', '事件联想.md')

function readJsonl(file) {
  try {
    const out = []
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const t = line.trim()
      if (!t) continue
      try {
        const v = JSON.parse(t)
        if (Array.isArray(v)) out.push(...v)
        else out.push(v)
      } catch { /* 跳过坏行 */ }
    }
    return out
  } catch { return [] }
}

/** 记一件东西：source = file | game | tool | other */
export function addItem({ name, source = 'other', tag = '未分类', where = '', note = '', at } = {}) {
  if (!name) throw new Error('缺 name')
  const row = { at: at || new Date().toISOString(), name, source, tag, where, note }
  fs.mkdirSync(INDEX_DIR, { recursive: true })
  fs.appendFileSync(ITEMS_FILE, `${JSON.stringify(row)}\n`, 'utf8')
  return row
}

/** 查：按 tag / source / 关键词 */
export function listItems({ tag, source, q, limit = 20 } = {}) {
  let rows = readJsonl(ITEMS_FILE)
  if (tag) rows = rows.filter((r) => r.tag === tag)
  if (source) rows = rows.filter((r) => r.source === source)
  if (q) rows = rows.filter((r) => `${r.name} ${r.note} ${r.where} ${r.tag}`.includes(q))
  return limit ? rows.slice(-limit) : rows
}

/** 标签统计 */
export function itemTags() {
  const m = new Map()
  for (const r of readJsonl(ITEMS_FILE)) m.set(r.tag || '未分类', (m.get(r.tag || '未分类') || 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

/** 解析事件联想表 */export function parseEvents(md) {
  const text = md || (() => { try { return fs.readFileSync(EVENTS_MD, 'utf8') } catch { return '' } })()
  const rows = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('|')) continue
    const cells = t.split('|').map((c) => c.trim()).filter((_, i, a) => i > 0 && i < a.length - 1)
    if (cells.length < 6) continue
    const idm = cells[0].match(/`([^`]+)`/)
    if (!idm) continue
    const split = (s) => s.split(/[、,，]/).map((x) => x.trim()).filter((x) => x && x !== '—' && x !== '-')
    rows.push({ id: idm[1], alias: cells[1], must: split(cells[2]), optional: split(cells[3]), pre: cells[4], fallback: cells[5] })
  }
  return rows
}

/**
 * 核对一次：事件必带 vs 随身文本
 * @returns {{event, ok:string[], missing:string[], pre:string, fallback:string} | null}
 */
export function checkEventItems(eventId, haveText) {
  const ev = parseEvents().find((e) => e.id === eventId || e.alias === eventId)
  if (!ev) return null
  const have = String(haveText || '')
  const ok = []
  const missing = []
  for (const want of ev.must) {
    const key = want.replace(/[（(].*?[)）]/g, '').trim()
    const short = key.slice(0, Math.min(2, key.length))
    if (have.includes(key) || (short && have.includes(short))) ok.push(want)
    else missing.push(want)
  }
  return { event: ev, ok, missing, pre: ev.pre, fallback: ev.fallback }
}

export const CAUSAL_FILE = path.join(INDEX_DIR, 'causal.jsonl')

/** 反向查：按标签/物品名/关键词找因果边（2026-12-01 补） */
export function findEdges({ tag, itemName, q, limit = 20 } = {}) {
  let rows = readJsonl(CAUSAL_FILE)
  if (tag) rows = rows.filter((e) => Array.isArray(e.tags) && e.tags.includes(tag))
  if (itemName) rows = rows.filter((e) => `${e.cause || ''} ${e.effect || ''}`.includes(itemName))
  if (q) rows = rows.filter((e) => `${e.cause || ''} ${e.effect || ''} ${(e.tags || []).join(' ')}`.includes(q))
  return limit ? rows.slice(-limit) : rows
}
