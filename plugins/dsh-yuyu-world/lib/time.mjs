/**
 * 鱼世界 · 时间与存储工具模块（2026-12-03 master 定：插件按模块拆）
 * 纯函数，不依赖 DSH 上下文；index.js 从这里 import。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const pad2 = (n) => String(n).padStart(2, '0')
export const BJ_OFFSET = 8 * 3600_000

export function bjParts(ms) {
  const t = new Date(ms + BJ_OFFSET)
  return {
    y: t.getUTCFullYear(),
    mo: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    s: t.getUTCSeconds(),
  }
}

export function bjDateKey(ms) {
  const p = bjParts(ms)
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)}`
}

export function bjClock(ms) {
  const p = bjParts(ms)
  return `${pad2(p.h)}:${pad2(p.mi)}`
}

export function bjStamp(ms) {
  const p = bjParts(ms)
  return `${p.y}-${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`
}

export function bjShortStamp(ms) {
  const p = bjParts(ms)
  return `${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}`
}

/** 北京当天 0 点（毫秒）。 */
export function bjTodayStart(ms) {
  const p = bjParts(ms)
  return Date.UTC(p.y, p.mo - 1, p.d) - BJ_OFFSET
}

export function parseAt(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text || '').trim())
  if (!m) return null
  return { h: Number(m[1]), mi: Number(m[2]) }
}

/** 今天该 at 时刻的毫秒时间戳。 */
export function atSlot(ms, atText) {
  const at = parseAt(atText)
  if (!at) return null
  const p = bjParts(ms)
  return Date.UTC(p.y, p.mo - 1, p.d, at.h, at.mi) - BJ_OFFSET
}

/** 以当天 0 点为基准、每 hours 小时一个槽位，返回不晚于 now 的最新槽位。 */
export function everySlotLatest(ms, hours) {
  const n = Number(hours)
  if (!Number.isFinite(n) || n <= 0) return null
  const start = bjTodayStart(ms)
  const step = n * 3600_000
  return start + Math.floor((ms - start) / step) * step
}

export function truncate(text, n) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return s.length > n ? s.slice(0, n) + '…' : s
}

export function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = JSON.stringify(value, null, 2)
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(temp, text, 'utf8')
  // 2026-12-05 修（EPERM：wake.json 被别的进程占着时改名失败，状态存不住）：
  // 重试几回，还失败就直接覆盖写，别把这一轮状态丢了
  let ok = false
  for (let i = 0; i < 3 && !ok; i += 1) {
    try {
      fs.renameSync(temp, file)
      ok = true
    } catch {}
  }
  if (!ok) {
    try {
      fs.writeFileSync(file, text, 'utf8')
      ok = true
    } catch {}
  }
  try {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  } catch {}
  return ok
}

export function readJson(file, fallback) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : fallback
  } catch {
    return fallback
  }
}

/** 取正数，给不出就用 fallback（2026-12-03 从 index.js 拆出） */
export function positiveNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 「HH:MM」文本 → 当天分钟数（2026-12-03 从 index.js 拆出） */
export function hmMinutes(text) {
  const m = /(\d{1,2}):(\d{2})/.exec(String(text == null ? '' : text))
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (!(h >= 0 && h < 24) || !(mi >= 0 && mi < 60)) return null
  return h * 60 + mi
}
