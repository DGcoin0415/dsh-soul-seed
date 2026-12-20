/**
 * 唤醒策略（2026-12-03 并入 fishworld-reminder 的三条设计，规整成纯函数）
 *
 * ① 指纹去重：kind + 分钟刻度 + 说话者，FNV-1a 32 位。
 *    不用正文（通知正文是累计快照，「说了 17 句」→「18 句」会变），不用毫秒 t（每条都不同）。
 * ② 游标推进：只在「这一批都进过队列」时才让调用方推进；没处理完就保留旧 cursor 下轮重拉。
 * ③ 额度到顶降级：不叫醒，但事件留着，攒一条「积压」提示，下次唤醒带出来。
 */

/** 2-3（12-16 改动单）：news 队列的两条线收到这里一份，别各处写数字。
 *  NEWS_MAX：队列最多留多少条（index.js 的入库裁剪用它）；
 *  NEWS_BACKLOG：积压到多少条就提示「额度用完、攒着」（wake-tick 用它判）。
 */
export const NEWS_MAX = 60
export const NEWS_BACKLOG = 30

/** 32 位 FNV-1a。 */
export function fnv1a(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 判等刻度：分钟 + 日期（从 t 补日期，免得今天和昨天同一分钟撞车）。 */
export function stampOf(item) {
  const minute = typeof item?.time === 'string' ? item.time.trim() : ''
  const ms = typeof item?.t === 'number' ? item.t : 0
  if (minute === '') return String(item?.t ?? '')
  if (ms <= 0) return minute
  const d = new Date(ms)
  const two = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${minute}`
}

/** 从正文抠「名字#编号」；没有就返回空。 */
export function speakerOf(text) {
  if (typeof text !== 'string') return ''
  const m = /#(\d+)/.exec(text)
  return m ? m[1] : ''
}

/**
 * 事件指纹。
 * 2026-12-04 修（ISSUES P1-1）：原来指纹是 kind+分钟刻度+说话者，**不含正文**，同一件事
 * 08:55、08:56、09:00 各推一次就各算一条新通知，一天 24 次叫醒额度被同一句话烧光。
 * 现在：同一天 + 同 kind + 同说话者 + 同正文（数字归一化）只算一条；正文变了才当新事件。
 */
export function fingerprintOf(item) {
  const kind = String(item?.kind ?? '')
  const stamp = stampOf(item)
  const day = (String(stamp).match(/^\d{4}-\d{2}-\d{2}/) || [''])[0]
  const speaker = typeof item?.from === 'string' && item.from !== '' ? item.from : speakerOf(item?.text)
  const text = typeof item?.text === 'string' ? item.text : ''
  // 数字归一化：「说了 17 句」和「说了 18 句」不当作两条不同事件；时间/秒也抹掉
  const body = text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 120)
  const basis = `${kind}|${day}|${speaker}|${body}`
  return `${fnv1a(basis)}-${basis.length}`
}

/**
 * 把服务端这一批事件里「新的」挑出来。
 * @param {Array} items 通知事件
 * @param {Set<string>|Array<string>} seen 见过的指纹
 * @returns {{ fresh: Array, seen: Set<string>, total: number }}
 */
export function filterFresh(items, seen) {
  const seenSet = seen instanceof Set ? new Set(seen) : new Set(Array.isArray(seen) ? seen : [])
  const fresh = []
  const batch = new Set()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object') continue
    if (!String(item.kind ?? '')) continue
    const fp = fingerprintOf(item)
    if (seenSet.has(fp) || batch.has(fp)) continue
    batch.add(fp)
    fresh.push({ item, fingerprint: fp })
  }
  for (const f of fresh) seenSet.add(f.fingerprint)
  return { fresh, seen: seenSet, total: fresh.length }
}

/**
 * 额度到顶时的降级提示：不叫醒，但把积压条数说清楚，下次唤醒带上。
 * @returns {string} 比如「今天叫醒额度用完了，还有 3 条攒着」
 */
export function backlogHint(count) {
  const n = Number(count) || 0
  if (n <= 0) return ''
  return `今天叫醒额度用完了，还有 ${n} 条攒着，明天补`
}

/**
 * 把本轮通知行截到上限内（默认 20 条）。
 */
export function capNews(news, max = 20) {
  const arr = Array.isArray(news) ? news : []
  return arr.length > max ? arr.slice(-max) : arr
}
