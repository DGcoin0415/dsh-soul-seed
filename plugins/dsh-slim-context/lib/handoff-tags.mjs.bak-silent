/**
 * 70% 交接时打联想标签（2026-12-04 master 定）。
 *
 * 问题：以前到 70% 只往 shared/交接.md 补一行「本会话先写交接」，知识没进联想边库；
 * 想靠翻身让新会话接上，又嫌翻身麻烦。现在改成：写交接那一下，顺手把最近几轮聊天里
 * 的「因为…所以…」「A 导致 B」抽成因果边，写进联想边库（causal.jsonl）。不用翻身、
 * 不用等巡检，旧知识也能被 memory-find / rag 搜到。
 *
 * 全 try/catch：抽不出来、边库不在，都只记一行日志，绝不影响告警和交接。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractCausalPairs } from './causal-tags.mjs'
import { readSurface } from './surface.mjs'

/** 找 causal-client.mjs（联想插件的边库客户端）。跟 trim / handoff / idle 里那份同源。 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch {}
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch {}
  }
  return null
}

/**
 * 把会话最近几条消息里的因果关系抽成边，写进联想边库。
 * @param {object} opts { session, pct, maxPairs, recentMessages, record, log }
 *   record 可选：测试时注入一个假写入口；不传就动态 import causal-client。
 * @returns {Promise<{pairs:number, written:number, skipped:string}>}
 */
export async function tagRecentForRecall({
  session,
  pct = 0,
  maxPairs = 8,
  recentMessages = 40,
  record,
  log = () => {},
} = {}) {
  const out = { pairs: 0, written: 0, skipped: '' }
  try {
    if (!session) return { ...out, skipped: 'no-session' }
    const entries = readSurface(session)
    if (!entries.length) return { ...out, skipped: 'empty-surface' }
    const n = Math.max(4, Math.min(200, Number(recentMessages) || 40))
    const originals = entries.slice(-n).map((e) => ({ seq: e.seq, message: e.message }))
    const pairs = extractCausalPairs(originals, { maxPairs: Math.max(1, Math.min(12, Number(maxPairs) || 8)) })
    out.pairs = pairs.length
    if (!pairs.length) return { ...out, skipped: 'no-pairs' }

    let recorder = record
    if (typeof recorder !== 'function') {
      const url = causalClientUrl()
      if (!url) return { ...out, skipped: 'no-client' }
      const mod = await import(url)
      recorder = mod.recordEdge
    }
    if (typeof recorder !== 'function') return { ...out, skipped: 'no-recordEdge' }

    const sid = String(session.id || '')
    const at = Math.round(Number(pct) || 0)
    for (const p of pairs) {
      try {
        const r = await recorder({
          cause: p.cause,
          effect: p.effect,
          tags: [...(Array.isArray(p.tags) ? p.tags : []), '交接', 'handoff', '联想'],
          source: `slim-context:${sid}#handoff#${at}%#seq${p.seq}`,
        })
        if (r?.ok !== false) out.written += 1
      } catch { /* 单条写失败不拖累别的 */ }
    }
    if (out.written > 0) log(`交接联想：抽出 ${out.written} 条因果边（${at}%）`)
    return out
  } catch (e) {
    return { ...out, skipped: String(e?.message || e) }
  }
}
