/**
 * 鱼世界 · 电动车电量估算（2026-12-06 master 定：要估算电量）
 * 做法：每次 world_now 里读到「电还有 N%」就记一条采样（时间+电量+地点），
 * 用历史采样算「每分钟掉几个点」，再反推还能骑多久 / 够不够去某个地方。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'battery.jsonl')

function bjStamp(ms) {
  const t = new Date(ms + 8 * 3600e3)
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`
}

/** 从 world_now 文本抠电量（%）；抠不到返回 null。 */
export function parseBattery(text = '') {
  const m = String(text || '').match(/电动车[^\n]*?电还有\s*(\d{1,3})\s*%|电还有\s*(\d{1,3})\s*%|电\s*(\d{1,3})\s*%/)
  if (!m) return null
  const n = Number(m[1] || m[2] || m[3])
  return Number.isFinite(n) ? n : null
}

/** 记一条采样（同分钟同电量只留一条）。 */
export function recordBattery(pct, at = Date.now(), where = '') {
  if (!Number.isFinite(pct)) return
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    const row = { at, pct, where: String(where || '').slice(0, 40) }
    const last = readSamples().slice(-1)[0]
    if (last && Math.abs(last.at - at) < 60_000 && last.pct === row.pct) return
    fs.appendFileSync(FILE, JSON.stringify(row) + '\n', 'utf8')
  } catch { /* 记不上不影响主流程 */ }
}

export function readSamples() {
  try {
    return fs
      .readFileSync(FILE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l) } catch { return null }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 每骑 1 分钟掉几个点（用相邻采样里「电量下降 且 间隔 ≥2 分钟」的段落估，取中位数）。
 * 样本不足返回 null——不瞎猜。
 */
export function drainPerMin() {
  const s = readSamples()
  const rates = []
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]
    const b = s[i]
    const dm = (b.at - a.at) / 60_000
    const dp = a.pct - b.pct
    if (dm >= 2 && dm <= 180 && dp > 0) rates.push(dp / dm)
  }
  if (rates.length < 2) return null
  rates.sort((x, y) => x - y)
  return rates[Math.floor(rates.length / 2)]
}

/** 现在这点电还能骑几分钟；算不出来返回 null。 */
export function minutesLeft(pct) {
  const r = drainPerMin()
  if (!Number.isFinite(pct) || !r) return null
  return Math.floor(Number(pct) / r)
}

/** 给人看的一句话（含依据）。 */
export function batteryLine(pct) {
  const r = drainPerMin()
  const m = minutesLeft(pct)
  if (!Number.isFinite(pct)) return '电量没读到，先 world_now 看一眼'
  if (r == null || m == null) return `电量 ${pct}%：样本不够（要至少两段掉电记录）才敢估能骑多久`
  return `电量 ${pct}%：按每骑 1 分钟掉 ${r.toFixed(2)} 个点算，还能骑约 ${m} 分钟（采样 ${readSamples().length} 条，${bjStamp(Date.now())}）`
}
