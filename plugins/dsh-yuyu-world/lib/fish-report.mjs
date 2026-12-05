/**
 * 鱼世界 · 钓鱼日报（2026-12-05 master 定：一天 20 竿钓完报一个总数就行，不用逐竿推）
 *
 * 数据来源：index.js 记的 fish-log.csv（每竿回执一行，ISO 时间戳开头）。
 * 产出：当天竿数 + 上鱼条数，写一条到 dsh-notify 的收件箱（.notify-outbox），由它推给 master。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 北京日期键 YYYY-MM-DD（跟 fish-log.csv 的 ISO 时间戳对齐用） */
export function bjDateKey(now = Date.now()) {
  const d = new Date(now + 8 * 3600_000)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

/** 从 fish-log.csv 里统计当天上鱼条数（优先「得到 N 条」，没有就数「钓上来/上鱼」次数） */
export function countTodayFish(logFile, now = Date.now()) {
  const day = bjDateKey(now)
  let lines = []
  try {
    lines = fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.startsWith(day))
  } catch {
    return { lines: 0, fish: 0 }
  }
  let fish = 0
  for (const line of lines) {
    const m = line.match(/得到\s*(\d+)\s*条/)
    if (m) {
      fish += Number(m[1])
      continue
    }
    if (/钓上来|上鱼|钓到/.test(line)) fish += 1
  }
  return { lines: lines.length, fish }
}

/**
 * 写一条推送进 dsh-notify 的收件箱；推失败不影响游戏。
 * @param {{text:string, outboxDir:string, now?:number}} p
 */
export function pushToNotify({ text, outboxDir, now = Date.now() }) {
  try {
    fs.mkdirSync(outboxDir, { recursive: true })
    const file = path.join(outboxDir, `fish-report-${now}.json`)
    fs.writeFileSync(file, JSON.stringify({ text, source: 'yuyu:fish-report', session: '' }), 'utf8')
    return file
  } catch {
    return null
  }
}

/** 从 profile 文本里数当前包里的鱼（「沙丁鱼 x3」这类按数量；没数量就数鱼名出现次数） */
export function countFishInProfile(profileText) {
  const t = String(profileText || '')
  if (!t) return 0
  const FISH = /(?:沙丁鱼|虾虎鱼|鲈鱼|鲫鱼|草鱼|鲢鱼|鲤鱼|黑鱼|黄鱼|小杂鱼)/
  let total = 0
  const re = /(?:沙丁鱼|虾虎鱼|鲈鱼|鲫鱼|草鱼|鲢鱼|鲤鱼|黑鱼|黄鱼|小杂鱼)[^\n]*?(\d+)\s*(?:条|尾|只)/g
  let m
  while ((m = re.exec(t))) total += Number(m[1])
  if (!total) total = (t.match(FISH) ? (t.match(new RegExp(FISH.source, 'g')) || []).length : 0)
  return total
}

/**
 * 钓满当天额度时调一次：统计 + 推一条总结。
 * @param {{logFile?:string, casts:number, outboxDir:string, fish?:number|null, now?:number}} p
 *   fish 给了就用它（调用方从 world_profile 数出来的），没给就从 fish-log.csv 估。
 * @returns {{text:string, fish:number}|null}
 */
export function reportDayFishing({ logFile, casts, outboxDir, fish = null, now = Date.now() }) {
  try {
    const n = Number.isFinite(Number(fish)) && fish != null ? Number(fish) : countTodayFish(logFile, now).fish
    const text = `【鱼的世界】今天钓鱼收工：${casts} 竿，上鱼 ${n} 条`
    pushToNotify({ text, outboxDir, now })
    return { text, fish: n }
  } catch {
    return null
  }
}
