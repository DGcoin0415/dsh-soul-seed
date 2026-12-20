// dsh-memory-index 沙漏自测（2026-12-16）：
// ① 粗筛词表扩词（因果 tags 命中 → 额外扩词）② 向量候选精排（+ 因果加分/失效降权）
// ③ 因果多跳补因/果并带 via:'causal-hop' ④ 无因果边退化正常 ⑤ 写入自动挂边
// 运行：node selftest-funnel.mjs；全程只碰临时目录。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-index-funnel-'))
const ws = path.join(tmp, 'ws')
const shared = path.join(ws, 'shared')
const indexDir = path.join(tmp, 'memory-index')
const tagsFile = path.join(indexDir, 'tags.json')
const causalFile = path.join(indexDir, 'causal.jsonl')
const clustersFile = path.join(indexDir, 'clusters.jsonl')
const containersFile = path.join(indexDir, 'containers.jsonl')

const checks = []
function record(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail == null ? '' : String(detail) })
}
function show(v) {
  try {
    const s = JSON.stringify(v)
    return s.length > 260 ? `${s.slice(0, 260)}…` : s
  } catch {
    return String(v)
  }
}

const funnel = await import(pathToFileURL(path.join(HERE, 'lib', 'funnel.mjs')).href)

try {
  // ① 粗筛：因果 tags 命中词扩词
  const edges = [
    { id: 'e1', cause: '上下文满了', effect: '先写交接', tags: ['上下文', '交接'] },
    { id: 'e2', cause: '先写交接', effect: '重启后接着干', tags: ['交接', '翻身'] },
    { id: 'e3', cause: '旧做法', effect: '已作废', tags: ['清理'], invalidAt: '2026-12-15T00:00:00Z' },
  ]
  const seed = funnel.matchCausalSeedTerms(edges, ['上下文'])
  record(
    '① 粗筛：因果 tags 命中扩词（上下文→交接）',
    seed.matched.length === 1 &&
      seed.matched[0].edge.id === 'e1' &&
      seed.extraTerms.includes('上下文') &&
      seed.extraTerms.includes('交接') &&
      !seed.extraTerms.includes('清理'),
    show(seed)
  )

  // ② 精排：向量候选重排 + 因果命中加分 + 失效/取代降权
  const cands = [
    { key: 'a', text: '整理磁盘空间把缓存清理掉', rrf: 0.03, vecScore: 0.2 },
    { key: 'b', text: '随便一条无关的话', rrf: 0.01, vecScore: 0.95 },
    { key: 'c', text: '上下文满了要先写交接', rrf: 0.01, vecScore: 0.3 },
    { key: 'd', text: '旧做法已作废清理', rrf: 0.01, vecScore: 0.6 },
    { key: 'e', text: '已被取代的旧值', rrf: 0.01, vecScore: 0.9, status: 'superseded' },
  ]
  const ranked = funnel.scoreCandidates(cands, { edges, expanded: ['清理', '上下文', '交接'] })
  const byKey = Object.fromEntries(ranked.map((r) => [r.key, r]))
  record(
    '② 精排：向量高的排前、因果命中有加分',
    byKey.b.vecScore === 0.95 && byKey.b.funnelScore > byKey.a.funnelScore && byKey.c.causalBoost >= 1 && byKey.c.funnelScore > byKey.a.funnelScore,
    show(ranked.map((r) => ({ k: r.key, s: r.funnelScore, v: r.vecScore, c: r.causalBoost, p: r.scoreParts })))
  )
  record(
    '②b 精排：失效边命中/被取代降权',
    byKey.d.retiredHits >= 1 && byKey.d.scoreParts.penalty >= 0.1 && byKey.e.scoreParts.penalty >= 0.2,
    show({ d: byKey.d.scoreParts, e: byKey.e.scoreParts })
  )

  // ③ 因果多跳补因/果并带 via
  const hop = funnel.causalExpand({
    seeds: [{ text: '上下文满了', score: 1 }],
    edges,
    depth: 2,
    decay: 0.5,
    limit: 8,
  })
  const hopText = Object.fromEntries(hop.map((h) => [h.text, h]))
  const okHop =
    hopText['先写交接'] &&
    hopText['先写交接'].via === 'causal-hop' &&
    hopText['先写交接'].hop === 1 &&
    hopText['先写交接'].direction === 'downstream' &&
    hopText['重启后接着干'] &&
    hopText['重启后接着干'].hop === 2 &&
    hopText['先写交接'].score > hopText['重启后接着干'].score
  record('③ 因果多跳：补因/果并带 via:causal-hop、hop 衰减', okHop, show(hop))

  // ④ 无因果边退化正常（真跑 memoryLookup）
  fs.mkdirSync(shared, { recursive: true })
  fs.mkdirSync(indexDir, { recursive: true })
  fs.writeFileSync(path.join(shared, '运维.md'), '# 运维\n今天把缓存清理干净，腾出空间。\n', 'utf8')
  process.env.DSH_WORKSPACE = ws
  process.env.DSH_MEMORY_INDEX = indexDir
  process.env.DSH_MEMORY_INDEX_TAGS = tagsFile
  process.env.DSH_MEMORY_INDEX_CAUSAL = causalFile
  process.env.DSH_MEMORY_INDEX_CLUSTERS = clustersFile
  process.env.DSH_MEMORY_INDEX_CONTAINERS = containersFile
  process.env.DSH_MEMORY_INDEX_ROOT = shared
  const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
  const deg = await mod.memoryLookup({ query: '清盘', limit: 5 })
  record(
    '④ 无因果边退化：memoryLookup 正常返回、走混合模式',
    deg.ok === true &&
      deg.funnel &&
      deg.funnel.stage === 'degenerate' &&
      deg.funnel.causalEdges === 0 &&
      deg.hits.some((h) => String(h.text || '').includes('清理')),
    show({ mode: deg.mode, funnel: deg.funnel, hits: deg.hits.map((h) => ({ t: String(h.text).slice(0, 16), s: h.score, via: h.via })) })
  )

  // ⑤ 写入自动挂边：新记忆与旧边相关 → 自动补 derived/auto 关联边，且不重复
  const e1 = mod.memoryEdge({ cause: '清理缓存导致磁盘腾出空间', effect: '系统变快', tags: '清理,缓存' })
  const e2 = mod.memoryEdge({ cause: '清理缓存清理磁盘', effect: '磁盘腾出空间了', tags: '清理,缓存' })
  const lines = fs
    .readFileSync(causalFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter(Boolean)
  const autoRec = lines.find((e) => e.auto === true && e.derived === true && e.rel === 'auto-assoc' && e.source === 'auto-link')
  record(
    '⑤ 写入自动挂边：append 到 causal.jsonl，带 derived/auto 标记',
    e1.ok === true && e2.ok === true && e2.autoLinked >= 1 && Boolean(autoRec) && autoRec.cause.includes('清理缓存清理磁盘'),
    show({ autoLinked: e2.autoLinked, autoRec: autoRec && { cause: autoRec.cause, effect: autoRec.effect, rel: autoRec.rel, derived: autoRec.derived, auto: autoRec.auto } })
  )
  const again = funnel.autoLinkRecords({
    text: '清理缓存清理磁盘',
    matchText: '清理缓存清理磁盘 磁盘腾出空间了 清理 缓存',
    tags: ['清理', '缓存'],
    edges: lines,
  })
  record('⑤b 自动挂边去重：同一对不再写第二条', Array.isArray(again) && again.length === 0, show(again))

  // ⑥ 无因果边时扩展/精排函数都不抛、返回退化结果
  record(
    '⑥ 空输入退化：causalExpand / matchCausalSeedTerms / scoreCandidates 不抛',
    funnel.causalExpand({ seeds: [{ text: 'x', score: 1 }], edges: [] }).length === 0 &&
      funnel.matchCausalSeedTerms([], ['x']).matched.length === 0 &&
      funnel.scoreCandidates([{ key: 'x', text: '清理', rrf: 0.01, vecScore: 0.5 }], { edges: [], expanded: ['清理'] }).length === 1,
    ''
  )
} catch (err) {
  record('沙漏自检主流程', false, String((err && err.stack) || err))
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 临时目录删不掉不算失败 */ }
}

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  —  ${c.detail}` : ''}`)
}
console.log('')
if (failed || !checks.length) {
  console.log(`FAILED  ${failed}/${checks.length} 条没过`)
  process.exit(1)
}
console.log(`OK  ${checks.length}/${checks.length} 条全过`)
