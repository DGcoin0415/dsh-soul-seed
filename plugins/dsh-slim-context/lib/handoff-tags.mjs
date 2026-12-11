// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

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
import { extractCausalPairs, extractWeakPairs } from './causal-tags.mjs'
import { modelExtract, modelReady } from './causal-model.mjs'
import { readSurface } from './surface.mjs'

/** 找 causal-client.mjs（联想插件的边库客户端）。跟 trim / handoff / idle 里那份同源。 */
function causalClientUrl() {
  let here = null
  try { here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff-tags.mjs", e) }
  const cands = [
    process.env.DSH_CAUSAL_CLIENT_PATH,
    here && path.resolve(here, '../../../lib/causal-client.mjs'),
    here && path.resolve(here, '../../../../../lib/causal-client.mjs'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'lib', 'causal-client.mjs'),
  ].filter(Boolean)
  for (const c of cands) {
    try { if (fs.existsSync(c)) return pathToFileURL(c).href } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/handoff-tags.mjs", e) }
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
    // 2026-12-11：规则抽完再用本地 1.5b 补一刀（口语里的因果常常没有连词）。
    // 补出来的边一律 source=model + tags 带「模型」，靠 master 确认升 verified，不当真。
    let modelPairs = []
    try {
      const budget = Math.max(0, Math.min(3, Number(maxPairs) - pairs.length))
      if (budget > 0 && (await modelReady())) {
        const texts = originals
          .slice(-6)
          .map((o) => {
            const m = o.message
            if (!m) return ''
            if (typeof m.content === 'string') return m.content
            if (Array.isArray(m.content)) return m.content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('')
            return String(m.text || '')
          })
          .filter((t) => t && t.length >= 12)
        for (const t of texts) {
          const got = await modelExtract(t, { max: budget })
          for (const g of got) {
            if (modelPairs.length >= budget) break
            // 跟规则抽的重复就别再写（cause/effect 前 6 字相同算重复）
            const dup = pairs.some(
              (p) =>
                String(p.cause).replace(/\s+/g, '').slice(0, 6) === String(g.cause).replace(/\s+/g, '').slice(0, 6) &&
                String(p.effect).replace(/\s+/g, '').slice(0, 6) === String(g.effect).replace(/\s+/g, '').slice(0, 6),
            )
            if (!dup) modelPairs.push(g)
          }
          if (modelPairs.length >= budget) break
        }
      }
    } catch {
      /* 补抽失败不影响规则抽的结果 */
    }
    out.pairs = pairs.length + modelPairs.length
    out.modelPairs = modelPairs.length
    // 2026-12-11：弱边（时间相邻 + 同主体），规则和模型都没抽到的补一手。
    // 只在前两类都没满额时才补，避免弱边挤掉真边。
    let weakPairs = []
    try {
      const weakBudget = Math.max(0, Math.min(3, Number(maxPairs) - pairs.length - modelPairs.length))
      if (weakBudget > 0) {
        weakPairs = extractWeakPairs(originals.slice(-10), { maxPairs: weakBudget })
      }
    } catch {
      /* 弱边失败不影响主流程 */
    }
    out.weakPairs = weakPairs.length
    out.pairs += weakPairs.length
    if (!pairs.length && !modelPairs.length && !weakPairs.length) return { ...out, skipped: 'no-pairs' }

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
    for (const p of [...pairs, ...modelPairs, ...weakPairs]) {
      try {
        const isModel = p.source === 'model'
        const isWeak = p.weak === true
        const r = await recorder({
          cause: p.cause,
          effect: p.effect,
          tags: [
            ...(Array.isArray(p.tags) ? p.tags : []),
            '交接',
            'handoff',
            '联想',
            ...(isModel ? ['模型', 'candidate'] : []),
            ...(isWeak ? ['弱边', 'candidate'] : []),
          ],
          // 三类来源分开标，方便以后按 source 统计命中率、也方便一键清掉某一类
          source: isModel
            ? `slim-context:${sid}#model#${at}%`
            : isWeak
              ? `slim-context:${sid}#weak#${at}%#seq${p.seq ?? ''}`
              : `slim-context:${sid}#handoff#${at}%#seq${p.seq}`,
          ...(isWeak ? { rel: p.rel || 'temporal-adjacent', quote: p.quote || '' } : {}),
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
