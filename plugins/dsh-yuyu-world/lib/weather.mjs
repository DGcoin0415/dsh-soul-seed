/**
 * 鱼世界 · 天气预报（2026-12-03 master 问「能看天气预报吗」，规则书 time 节：报纸/家里广播/酒店电视报今天+明天，报的不会不准）
 *
 * 在家 world_do radio 听广播，回执里抓「今天…明天…」存 state/weather-forecast.json；
 * 出门前先看预报：有雨雪带伞/雨衣，明天冷带厚衣——别靠出门现试。
 */
import fs from 'node:fs'
import path from 'node:path'

function fileOf(imDir) {
  return path.join(imDir || process.cwd(), 'state', 'weather-forecast.json')
}

export function parseForecast(receipt) {
  const s = String(receipt || '')
  const pick = (label) => {
    const re = new RegExp(`${label}[：: ]?([^\\n]{2,80})`)
    const m = s.match(re)
    return m ? m[1].trim() : ''
  }
  const today = pick('今天') || pick('今日')
  const tomorrow = pick('明天') || pick('明日')
  if (!today && !tomorrow) return null
  return { today, tomorrow, raw: s.slice(0, 400), at: new Date().toISOString() }
}

export function saveForecast(imDir, f) {
  try {
    fs.mkdirSync(path.dirname(fileOf(imDir)), { recursive: true })
    fs.writeFileSync(fileOf(imDir), JSON.stringify(f, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

export function loadForecast(imDir) {
  try {
    return JSON.parse(fs.readFileSync(fileOf(imDir), 'utf8'))
  } catch {
    return null
  }
}

/** 预报是不是过期（按天算：不是今天的预报就当旧了）。 */
export function forecastIsStale(forecast, now = Date.now()) {
  if (!forecast || !forecast.at) return true
  // 2026-12-04 修（ISSUES P1-19）：以前拿北京日期跟 forecast.at 的 UTC 日期比，
  // 晚上存的预报次日会差 8 小时判旧。两边统一换算成北京日。
  const bjDayKey = (t) => {
    const d = new Date(Number(t))
    if (Number.isNaN(d.getTime())) return ''
    const b = new Date(d.getTime() + 8 * 3600e3)
    return `${b.getUTCFullYear()}-${b.getUTCMonth() + 1}-${b.getUTCDate()}`
  }
  return bjDayKey(now) !== bjDayKey(forecast.at)
}
