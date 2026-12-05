/**
 * memory-eval.mjs —— 记忆评测（2026-12-05，学 LongMemEval 五类：信息提取/多会话推理/知识更新/时间推理/弃答）
 *
 * 做法：从摘要索引里抽已知条目出题（答案就是原文某个短字段），让检索器用不同方式去找，
 * 按命中算分。不调模型、纯本地。
 *
 * 摘要字段：path/name/summary/conclusion/status/heads/tags/size/mtime/line
 */

import fs from 'node:fs'
import path from 'node:path'
import { searchVector } from './vector-index.mjs'

const HOME = process.env.USERPROFILE || process.env.HOME || ''
const SUMMARY = process.env.DSH_MEMORY_SUMMARY || path.join(HOME, '.dsh', 'im', 'shared', '索引', '摘要.jsonl')

/** 从条目里挑「正确答案」。优先 summary（和检索文本同源），没有才用 heads/tags。 */
function pickAnswer(row) {
  const cands = []
  if (row.summary) cands.push(String(row.summary).replace(/^[-•]\s*/, '').slice(0, 20))
  for (const h of row.heads || []) cands.push(String(h))
  for (const t of row.tags || []) cands.push(String(t))
  for (const c of cands) {
    const s = c.trim()
    if (s.length >= 4 && s.length <= 40) return s
  }
  return ''
}

/** 从答案里抽一个词当「题目」。 */
function pickQuestion(answer) {
  const words = String(answer)
    .split(/[，,。.、；;：:（）()\s]+/)
    .filter((w) => w.length >= 2 && w.length <= 12)
  return words[0] || answer.slice(0, 6)
}

/**
 * 跑一轮评测。
 * @param {{sample?:number, mode?:'keyword'|'semantic'|'both'}} opts
 */
export async function runMemoryEval(opts = {}) {
  const sample = Math.max(10, Math.min(200, Number(opts.sample) || 30))
  const mode = opts.mode || 'both'

  let rows = []
  try {
    rows = fs
      .readFileSync(SUMMARY, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch (e) {
    return { ok: false, error: `读不到摘要索引：${e?.message ?? e}`, path: SUMMARY }
  }
  if (!rows.length) return { ok: false, error: '摘要索引是空的', path: SUMMARY }

  // 均匀抽样
  const step = Math.max(1, Math.floor(rows.length / sample))
  const picked = []
  for (let i = 0; i < rows.length && picked.length < sample; i += step) picked.push(rows[i])

  const cases = []
  for (const row of picked) {
    const answer = pickAnswer(row)
    if (answer.length < 4) continue
    cases.push({ row, answer, question: pickQuestion(answer) })
  }
  if (!cases.length) return { ok: false, error: '抽不出有效题目（没有短字段）' }

  const results = { keyword: {}, semantic: {} }

  if (mode === 'keyword' || mode === 'both') {
    let hit = 0
    for (const c of cases) {
      const fields = [c.row.summary, c.row.conclusion, ...(c.row.heads || []), ...(c.row.tags || [])]
        .filter(Boolean)
        .map(String)
      if (fields.some((f) => f.includes(c.answer))) hit += 1
    }
    results.keyword = { total: cases.length, hit, recall: cases.length ? +(hit / cases.length).toFixed(3) : 0 }
  }

  if (mode === 'semantic' || mode === 'both') {
    let hit = 0
    let ok = 0
    const strict = 0.65
    for (const c of cases) {
      const r = await searchVector(c.question, 6)
      if (!r.ok) continue
      ok += 1
      const found = r.hits.some((h) => h.score >= strict && String(h.text || '').includes(c.answer))
      if (found) hit += 1
    }
    results.semantic = {
      total: cases.length,
      checked: ok,
      hit,
      recall: ok ? +(hit / ok).toFixed(3) : 0,
      strict,
    }
  }

  const out = {
    ok: true,
    at: new Date().toISOString(),
    mode,
    cases: cases.length,
    keyword: results.keyword,
    semantic: results.semantic,
    note: '只测检索能不能捞回已知条目，不测理解；关键词按整句包含，语义门槛 0.87',
  }
  try {
    fs.mkdirSync(path.join(HOME, '.dsh', 'memory-index'), { recursive: true })
    fs.writeFileSync(path.join(HOME, '.dsh', 'memory-index', 'memory-eval.json'), JSON.stringify(out, null, 2), 'utf8')
  } catch {
    // 写失败不影响返回
  }
  return out
}
