/**
 * causal.mjs — 自进化因果闭环（2026-12-17 交接单第 ③ 条）
 *
 * evolve 真正应用了改动之后，把「因（哪类失败/证据）→ 果（改了什么、加了哪道闸）」
 * 写进 ~/.dsh/memory-index/causal.jsonl。
 * 行格式照 memory-index/lib/causal-extract.mjs 与现有 causal.jsonl：
 *   { id, ts, cause, effect, tags, source, by, ... }
 * 只做追加（appendFileSync），不改旧边；写入路径由调用方传入，默认不碰真库，
 * 方便 selftest 用临时目录验。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function defaultCausalFile(dsh = path.join(os.homedir(), '.dsh')) {
  return path.join(dsh, 'memory-index', 'causal.jsonl')
}

const cut = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n)

/**
 * 构造边（不写盘）。
 * applied: applyParams 返回的 [{ key, from, to, why }]
 * findings: diagnose 返回的问题清单 [{ severity, title, evidence, advice, kind }]
 */
export function buildCausalEdges({ subjectName = '', day = '', findings = [], applied = [], now = Date.now(), source = '' } = {}) {
  if (!Array.isArray(applied) || !applied.length) return []
  const list = Array.isArray(findings) ? findings : []
  const iso = new Date(now).toISOString()
  const dayKey = day || iso.slice(0, 10)
  const pickFinding = (a) => {
    const key = String(a.key || '')
    const hit = list.find((f) => key && `${f?.title || ''} ${f?.evidence || ''} ${f?.advice || ''} ${f?.kind || ''}`.includes(key))
    return hit || list.find((f) => f && f.severity) || null
  }
  return applied.map((a, i) => {
    const f = pickFinding(a)
    const cause = f
      ? `${subjectName ? `${subjectName}：` : ''}${cut(f.title || '自进化诊断', 60)}——${cut(f.evidence || '', 160)}`
      : `${subjectName || '自进化'}：诊断到可自动处理的失败`
    const effect = `evolve 自动调参 ${cut(a.key, 40)} ${a.from}→${a.to}（白名单内、上下界夹住、可回滚）${a.why ? `：${cut(a.why, 180)}` : ''}`
    return {
      id: `e-evolve-${dayKey}-${cut(a.key || 'p', 30)}-${i + 1}-${now}`,
      ts: iso,
      cause: cut(cause, 300),
      effect: cut(effect, 300),
      tags: ['自进化', 'evolve', '白名单自动改', subjectName, a.key].filter(Boolean),
      source: source || `dsh-evolve:${subjectName || 'unknown'}#${dayKey}`,
      by: 'dsh-evolve',
      subject: subjectName || '',
      key: a.key,
      from: a.from,
      to: a.to,
    }
  })
}

/** 追加边到 causal.jsonl（只追加，不改旧内容）。 */
export function appendCausalEdges(file, edges) {
  if (!file || !Array.isArray(edges) || !edges.length) return { ok: true, written: 0 }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, edges.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    return { ok: true, written: edges.length }
  } catch (e) {
    return { ok: false, written: 0, error: String(e?.message || e) }
  }
}

export default { defaultCausalFile, buildCausalEdges, appendCausalEdges }
