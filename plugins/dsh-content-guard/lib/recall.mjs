// 自动回捞（2026-12-14 master 定）：每轮发请求前，拿最后一条用户消息去归档里搜，
// 命中就在系统提示末尾补一段「归档里可能相关的」。
// 目的：把「靠模型想起来去 slim_search」变成「东西自己到眼前」。
// 容错：任何异常返回空串，绝不影响主流程。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_HITS = 2
const MAX_CHARS = 600
const MAX_TOTAL = 1600
const SKIP_FILES = /\.bak|\.tmp/i
const CJK = /[\u4e00-\u9fa5]/g

/** 从一段话里抽检索词：中文 bigram + 英文/数字词，去掉常见虚词 */
export function keywords(text, limit = 8) {
  const t = String(text || '')
  if (!t) return []
  const out = new Set()
  // 英数词
  for (const m of t.match(/[A-Za-z][A-Za-z0-9_\-]{2,}|\d{3,}/g) || []) out.add(m.toLowerCase())
  // 中文：按非汉字切块，每块取 bigram
  for (const seg of t.split(/[^\u4e00-\u9fa5]+/)) {
    const s = seg.trim()
    if (s.length < 2) continue
    for (let i = 0; i + 2 <= s.length && i < 12; i += 1) out.add(s.slice(i, i + 2))
  }
  // 太泛的 bigram 不要
  const stop = new Set(['这个', '那个', '什么', '怎么', '是不', '不是', '可以', '我们', '你们', '就是', '现在', '然后', '因为', '所以'])
  const list = [...out].filter((w) => !stop.has(w))
  return list.slice(0, limit)
}

/** 取出归档里跟关键词命中最多的一条（每条最多 N 字） */
export function searchArchive(dir, text, opts = {}) {
  const maxHits = opts.maxHits || MAX_HITS
  const words = keywords(text, opts.maxWords || 8)
  if (!words.length) return []
  let files = []
  try {
    files = readdirSync(dir)
      .filter((f) => /^dropped-.*\.jsonl$/i.test(f) && !SKIP_FILES.test(f))
      .sort()
      .slice(-3) // 只看最近三天的归档，够用且快
  } catch {
    return []
  }
  const hits = []
  for (let fi = files.length - 1; fi >= 0; fi -= 1) {
    const full = join(dir, files[fi])
    let lines = []
    try {
      if (statSync(full).size > 80 * 1024 * 1024) continue
      lines = readFileSync(full, 'utf8').split(/\r?\n/)
    } catch {
      continue
    }
    for (let li = lines.length - 1; li >= 0; li -= 1) {
      const line = lines[li]
      if (!line || line.length < 80) continue
      let score = 0
      for (const w of words) if (line.includes(w)) score += 1
      if (score < 2) continue
      let text2 = ''
      try {
        const o = JSON.parse(line)
        const c = o && o.message && o.message.content
        if (Array.isArray(c)) text2 = c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n')
        else if (typeof c === 'string') text2 = c
        else text2 = JSON.stringify(o.message || o)
      } catch {
        continue
      }
      if (!text2 || text2.length < 40) continue
      hits.push({ score, file: files[fi], text: text2 })
      if (hits.length >= maxHits * 6) break
    }
    if (hits.length >= maxHits * 6) break
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, maxHits)
}

/** 拼成一段给模型看的话（带出处，便于它再取全文） */
export function renderRecall(hits) {
  if (!hits || !hits.length) return ''
  const parts = []
  let used = 0
  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i]
    const body = h.text.length > MAX_CHARS ? h.text.slice(0, MAX_CHARS) + '…（截断）' : h.text
    if (used + body.length > MAX_TOTAL) break
    used += body.length
    parts.push(`(${i + 1}) [${h.file}｜命中 ${h.score} 词]\n${body}`)
  }
  if (!parts.length) return ''
  return `\n\n【归档里可能相关的】（自动搜的，不是本次对话内容；要全文用 slim_search / slim_retrieve）\n${parts.join('\n\n')}`
}
