// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { compactNews } from './remind.mjs'
import { silent } from '../../_shared/silent.mjs'

import { recordEnergy } from './energy-log.mjs'
import { levelOf } from './energy.mjs'
/**
 * 鱼世界 · 从 world_now 里抽状态存进 wake（2026-12-09 定：扫同类的活）
 *
 * 为什么单独做：扫全库发现 16 个 wake 字段「有人读、没人写」，其中几个直接让功能失效：
 *   - tideTable       读「看到潮汐表就提前空出钓鱼时间」—— 从上线起就没工作过
 *   - lastDest        交接时写「上个目的地」—— 永远是 undefined
 *   - goSeq           出行防循环要它判「连着改几次主意」—— 一直是 undefined
 *   - resumeTarget    被打断前要去哪 —— index.js 本该发 go 时记，实际没记
 *   - rateLimitedUntil 限速期间该只做打工吃饭 —— 永远是 null
 *
 * 这类问题的共性：**从状态里读，却从不从状态里写**。修法统一——每轮拿到 world_now 之后，
 * 把该记的字段一起写进去（一次写、多处读）。
 */

/** 从 world_now 里抽潮汐表（「今天的潮汐」那一段）。 */
export function extractTideTable(nowText) {
  const t = String(nowText || '')
  const m = t.match(/(?:潮汐|涨潮|满潮)[\s\S]{0,300}/)
  if (!m) return null
  const seg = m[0]
  // 至少要看到满潮时间才算有用的表
  if (!/满潮\s*\d{1,2}:\d{2}/.test(seg)) return null
  return seg.replace(/\s*\n+\s*/g, '；').replace(/\s+/g, ' ').trim().slice(0, 400)
}

/** 从 world_go 回执里抽目的地（「你出发去 X」）。 */
export function extractDest(text) {
  const t = String(text || '')
  const m = t.match(/(?:出发去|往|去)\s*([^\n，。]{1,20}?)(?:（|，|。|$)/)
  return m ? m[1].trim() : ''
}

/** 回执里是不是限速（带解除时间）。 */
export function extractRateLimit(text, now = Date.now()) {
  const t = String(text || '')
  if (!/限速|太快|E_RATE/.test(t)) return null
  // 2026-12-09 修：真实回执是「游戏限速到 18:57:00：这期间只做打工/吃饭吃药」，
  // 后面跟的是「：」不是「再试/恢复」，原来的正则认不出，只能退回「现在+1 分钟」。
  const m = t.match(/限速[到至]?\s*(\d{1,2}):(\d{2})/) ||
    t.match(/(\d{1,2}):(\d{2})\s*[:：]?\s*(?:再试|恢复|解)/) ||
    t.match(/(\d{1,2}):(\d{2})\s*后/)
  if (m) {
    const d = new Date(now + 8 * 3600e3)
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[1]), Number(m[2]))).getTime() - 8 * 3600e3
    return target > now ? target : now + 60_000
  }
  return now + 60_000
}

/**
 * 把 world_now 里该记的东西一次写进 wake。
 * 只写该写的，不动别的字段（避免把别人刚写的东西盖掉）。
 * @returns {string[]} 写了哪几项（方便打日志）
 */
export function absorbNow(wake, nowText, now = Date.now()) {
  const w = wake && typeof wake === 'object' ? wake : {}
  const wrote = []

  // ① 潮汐表（24 小时内有效，只在变了的时候更新）
  try {
    const tide = extractTideTable(nowText)
    if (tide) {
      if (!w.tideTable || w.tideTable.text !== tide) {
        w.tideTable = { text: tide, at: now }
        wrote.push('tideTable')
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/absorb-now.mjs", e) }

  // ② 精力档位记一笔（2026-12-09 master 定：明天跑一天再说——先有数据才谈得上校准）
  try {
    const lvA = levelOf(nowText)
    if (lvA) {
      const wroteE = recordEnergy(nowText, lvA)
      if (wroteE) wrote.push(`精力:${lvA}`)
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/absorb-now.mjs", e) }

  // ③ 现在这一竿是不是在等（补甩闸靠它；以前只在函数里现算，没落盘）
  try {
    const fishing = /在做：\s*钓鱼/.test(String(nowText || ''))
    w.fishingNow = fishing
    if (fishing) w.lastFishingAt = now
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/absorb-now.mjs", e) }

  // 2026-12-11 master 定（到达了不动，就是因为到达没推）：位置一变就推一条「到达」，
  // 让会话知道到站了、该发到店动作，不用等下次拉状态。
  try {
    const locM = String(nowText || '').match(/你在：([^\n（(]{1,24})/)
    if (locM) {
      const loc = locM[1].trim()
      if (w.lastLoc && w.lastLoc !== loc && !/在路上|的路上/.test(loc)) {
        // 2026-12-18 master 定（今晚同一处到达被推了 3 遍）：同一地点 5 分钟内只推一次
        const ap = w.arrivePushed || {}
        if (ap.loc === loc && now - Number(ap.at || 0) < 5 * 60_000) {
          wrote.push('到达推送（5 分钟内重复，跳过）')
        } else {
          w.news = Array.isArray(w.news) ? w.news : []
          w.news.push(`到达：${loc}（发个到店动作）`)
          if (w.news.length > 40) w.news = compactNews(w, 40)
          w.arrivePushed = { loc, at: now }
          wrote.push('到达推送')
        }
      }
      w.lastLoc = loc
    }
  } catch (e) { /* 静默：位置推送失败不影响主流程 */ }
  return wrote
}

/**
 * 发 world_go 之后记目的地和序号（出行防循环、交接、换衣都要用）。
 */
export function recordGo(wake, { place = '', name = '', at = Date.now() } = {}) {
  const w = wake && typeof wake === 'object' ? wake : {}
  if (place) w.lastDest = { place: String(place), name: String(name || place), at }
  w.lastGoAt = at
  w.goSeq = { at, place: String(place || ''), n: Number((w.goSeq && w.goSeq.n) || 0) + 1 }
  return w
}

/** 记一次限速（限速期间只做打工/吃饭吃药）。 */
export function recordRateLimit(wake, untilMs) {
  const w = wake && typeof wake === 'object' ? wake : {}
  w.rateLimitedUntil = Number(untilMs) || Date.now() + 60_000
  return w
}

export default { extractTideTable, extractDest, extractRateLimit, absorbNow, recordGo, recordRateLimit }
