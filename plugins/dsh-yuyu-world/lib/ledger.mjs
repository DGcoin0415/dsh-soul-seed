/**
 * lib/ledger.mjs —— 收入账本 + 排队时间表（2026-12-01 定，master 要求并进鱼世界插件）
 * 纯本地读写，不联网。工作区脚本 `im\income-ledger.mjs`、`im\queue-log.mjs` 只是薄壳。
 */
import fs from 'node:fs'
import path from 'node:path'

export function defaultDir() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  // 2026-12-04 修（ISSUES P1-13）：收入和支出统一写 im/state/ledger.jsonl（规则里定的那本账），
  // 不再单独写 income.jsonl / expenses.jsonl，避免同回执两条账、两套正则各记一半。
  return process.env.YUYU_LEDGER_DIR || path.join(home, '.dsh', 'im', 'state')
}
const LEDGER_FILE = 'ledger.jsonl'
const INCOME_KINDS = new Set(['work', 'delivery', 'sale', 'scrap', 'other', 'income'])

function readAll(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch { return [] }
}

function append(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${JSON.stringify(rec)}\n`, 'utf8')
}

const perHour = (min, pay) => (Number(min) > 0 ? Math.round((Number(pay || 0) / Number(min)) * 60 * 10) / 10 : null)

// ---------------- 收入 ----------------

export function addIncome({ kind = 'work', place = '', minutes = 0, pay = 0, note = '' } = {}, dir = defaultDir()) {
  if (!place) throw new Error('缺 place（哪家/哪个点）')
  if (!Number.isFinite(Number(minutes)) || Number(minutes) < 0 || !Number(pay)) throw new Error('缺 minutes 或 pay')
  const rec = { at: new Date().toISOString(), kind, place, minutes: Number(minutes), pay: Number(pay), note }
  append(path.join(dir, LEDGER_FILE), rec)
  return { ...rec, perHour: perHour(rec.minutes, rec.pay) }
}

// ---------------- 支出 ----------------

/** 记一笔支出（吃饭/打车/买饵/买衣服/存柜…）。kind 默认 expense。 */
export function addExpense({ kind = 'expense', place = '', pay = 0, note = '' } = {}, dir = defaultDir()) {
  if (!Number(pay)) throw new Error('缺 pay')
  const rec = { at: new Date().toISOString(), kind, place: String(place || ''), pay: Number(pay), note }
  append(path.join(dir, LEDGER_FILE), rec)
  return rec
}

export function listIncome({ kind = '', limit = 10 } = {}, dir = defaultDir()) {
  return readAll(path.join(dir, LEDGER_FILE))
    .filter((r) => INCOME_KINDS.has(String(r.kind)) && (!kind || r.kind === kind))
    .slice(-Number(limit || 10))
    .reverse()
    .map((r) => ({ ...r, perHour: perHour(r.minutes, r.pay) }))
}

/** 按地点累计，返回「贝/小时」从高到低 */
export function rankIncome({ kind = '' } = {}, dir = defaultDir()) {
  const by = new Map()
  for (const r of readAll(path.join(dir, LEDGER_FILE))) {
    if (!INCOME_KINDS.has(String(r.kind))) continue
    if (kind && r.kind !== kind) continue
    const key = `${r.kind}|${r.place}`
    const cur = by.get(key) || { kind: r.kind, place: r.place, minutes: 0, pay: 0, n: 0 }
    cur.minutes += Number(r.minutes) || 0
    cur.pay += Number(r.pay) || 0
    cur.n += 1
    by.set(key, cur)
  }
  return [...by.values()]
    .map((x) => ({ ...x, perHour: perHour(x.minutes, x.pay) }))
    .filter((x) => x.perHour != null)
    .sort((a, b) => b.perHour - a.perHour)
}

// ---------------- 排队 ----------------

/** 北京时间显示 */
export function bjTime(iso) {
  const d = new Date(new Date(iso).getTime() + 8 * 3600_000)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}

/** 北京时间小时段，如 "12:00-13:00" */
export function slotOf(iso) {
  const d = new Date(new Date(iso).getTime() + 8 * 3600_000)
  const h = d.getUTCHours()
  const p = (n) => String(n).padStart(2, '0')
  return `${p(h)}:00-${p((h + 1) % 24)}:00`
}

export function addQueue({ kind = 'work', place = '', queue = NaN, cap = NaN, note = '' } = {}, dir = defaultDir()) {
  if (!place) throw new Error('缺 place')
  if (!Number.isFinite(Number(queue)) || !Number.isFinite(Number(cap)) || Number(cap) <= 0) throw new Error('缺 queue 或 cap（cap 要 > 0）')
  const rec = { at: new Date().toISOString(), kind, place, queue: Number(queue), cap: Number(cap), note }
  append(path.join(dir, 'queues.jsonl'), rec)
  return { ...rec, slot: slotOf(rec.at), rate: Math.round((rec.queue / rec.cap) * 100) }
}

export function listQueue({ kind = '', limit = 15 } = {}, dir = defaultDir()) {
  return readAll(path.join(dir, 'queues.jsonl'))
    .filter((r) => !kind || r.kind === kind)
    .slice(-Number(limit || 15))
    .reverse()
    .map((r) => ({ ...r, slot: slotOf(r.at), rate: Math.round((r.queue / r.cap) * 100) }))
}

/** 按时段平均占位率，人少的在前 */
export function bestQueue({ kind = '' } = {}, dir = defaultDir()) {
  const by = new Map()
  for (const r of readAll(path.join(dir, 'queues.jsonl'))) {
    if (kind && r.kind !== kind) continue
    const slot = slotOf(r.at)
    const key = `${r.kind}|${r.place}|${slot}`
    const cur = by.get(key) || { kind: r.kind, place: r.place, slot, sum: 0, n: 0 }
    cur.sum += r.queue / r.cap
    cur.n += 1
    by.set(key, cur)
  }
  return [...by.values()]
    .map((x) => ({ kind: x.kind, place: x.place, slot: x.slot, n: x.n, rate: Math.round((x.sum / x.n) * 100) }))
    .sort((a, b) => a.rate - b.rate)
}
