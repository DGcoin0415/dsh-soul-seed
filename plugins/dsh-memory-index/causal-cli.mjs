#!/usr/bin/env node
/**
 * dsh-memory-index · 跨插件打因果标签 + 生成因果摘要的命令行入口。
 *
 * 纯本地、不调模型、不联网，输出一行 JSON（digest 除外，它会写一份 markdown）：
 *   node causal-cli.mjs add --cause "上下文太长" --effect "费用告警" --tags "省钱,告警"
 *   node causal-cli.mjs cluster --name "省钱方案" --terms "省钱,压缩,归档" --link "省钱"
 *   node causal-cli.mjs related --query "省钱" --limit 5
 *   node causal-cli.mjs digest [--topic "省钱"] [--out "路径"]
 *
 * 数据与插件本体共用：DSH_MEMORY_INDEX_CAUSAL / DSH_MEMORY_INDEX_CLUSTERS / DSH_MEMORY_INDEX_DIGEST。
 * 成功退出码 0，失败 1，绝不抛栈。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { memoryEdge, memoryCluster, memoryRelated } from './index.js'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const eq = token.indexOf('=')
    if (eq > 2) { out[token.slice(2, eq)] = token.slice(eq + 1); continue }
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !String(next).startsWith('--')) { out[key] = next; i += 1 } else { out[key] = true }
  }
  return out
}

function emit(result) {
  let ok = false
  try {
    ok = Boolean(result && result.ok !== false)
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String((err && err.message) || err) })}\n`)
    ok = false
  }
  process.exitCode = ok ? 0 : 1
}

function dataDir() {
  return join(homedir(), '.dsh', 'memory-index')
}

function readJsonl(file) {
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return { rows: [], bad: 0 } }
  let bad = 0
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (row && typeof row === 'object') rows.push(row)
      else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad }
}

function edgeFile() { return process.env.DSH_MEMORY_INDEX_CAUSAL || join(dataDir(), 'causal.jsonl') }
function clusterFile() { return process.env.DSH_MEMORY_INDEX_CLUSTERS || join(dataDir(), 'clusters.jsonl') }
function digestFile() { return process.env.DSH_MEMORY_INDEX_DIGEST || join(dataDir(), 'causal-digest.md') }

function norm(text) { return String(text == null ? '' : text).replace(/\s+/g, ' ').trim() }

function digest({ topic = '' } = {}) {
  const { rows, bad } = readJsonl(edgeFile())
  const key = norm(topic)
  const all = rows.filter((e) => norm(e.cause) && norm(e.effect))
  const edges = key
    ? all.filter((e) => [e.cause, e.effect, e.source, ...(Array.isArray(e.tags) ? e.tags : [])].some((x) => norm(x).includes(key)))
    : all
  const parents = new Map()
  const children = new Map()
  const label = new Map()
  const touch = (k, v) => { if (!label.has(k)) label.set(k, v); if (!parents.has(k)) parents.set(k, []); if (!children.has(k)) children.set(k, []) }
  for (const e of edges) {
    const a = norm(e.cause); const b = norm(e.effect)
    if (!a || !b || a === b) continue
    touch(a, e.cause); touch(b, e.effect)
    if (!parents.get(b).includes(a)) parents.get(b).push(a)
    if (!children.get(a).includes(b)) children.get(a).push(b)
  }
  const roots = [...label.keys()].filter((k) => parents.get(k).length === 0)
  const leaves = [...label.keys()].filter((k) => children.get(k).length === 0)
  const lines = []
  lines.push(`# 因果摘要${key ? ` · ${key}` : ''}`)
  lines.push('')
  lines.push(`- 生成时间：${new Date().toISOString()}`)
  lines.push(`- 边：${edges.length} 条（坏行 ${bad}）；节点：${label.size}；根因：${roots.length}；末端果：${leaves.length}`)
  lines.push('')
  lines.push('## 根因 → 末端果')
  for (const r of roots) {
    lines.push(`### ${label.get(r)}`)
    const seen = new Set()
    const walk = (k, depth) => {
      if (seen.has(k) || depth > 6) return
      seen.add(k)
      for (const c of children.get(k)) {
        const up = parents.get(c)
        const mark = up.length > 1 ? `（共同导致：${up.map((x) => label.get(x)).join('、')}）` : ''
        lines.push(`${'  '.repeat(depth)}- → ${label.get(c)}${mark}`)
        walk(c, depth + 1)
      }
    }
    walk(r, 1)
    lines.push('')
  }
  lines.push('## 按词团')
  const { rows: clusters } = readJsonl(clusterFile())
  if (!clusters.length) lines.push('（还没有词团）')
  for (const c of clusters) {
    const terms = (Array.isArray(c.terms) ? c.terms : []).map(norm).filter(Boolean)
    if (key && !terms.some((t) => t.includes(key))) continue
    const hit = edges.filter((e) => {
      const hay = [e.cause, e.effect, ...(Array.isArray(e.tags) ? e.tags : [])].map(norm)
      return terms.some((t) => hay.some((h) => h.includes(t)))
    })
    lines.push(`### ${c.name || '(未命名)'}${hit.length ? `（${hit.length} 条）` : '（暂无）'}`)
    for (const e of hit) lines.push(`- ${e.cause} → ${e.effect}`)
    if (c.note) lines.push(`> ${c.note}`)
    lines.push('')
  }
  lines.push('## 明细')
  const sorted = [...edges].sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))
  if (!sorted.length) lines.push('（暂无数据）')
  for (const e of sorted) {
    const tags = Array.isArray(e.tags) && e.tags.length ? `〔${e.tags.join('、')}〕` : ''
    const src = e.source ? ` · 出处 ${e.source}` : ''
    lines.push(`- ${e.ts || '(无时间)'} ${e.cause} → ${e.effect}${tags}${src}`)
  }
  lines.push('')
  const text = `${lines.join('\n')}\n`
  const out = digestFile()
  try { mkdirSync(dirname(out), { recursive: true }) } catch {}
  writeFileSync(out, text, 'utf8')
  return { ok: true, topic: key || null, edges: edges.length, nodes: label.size, roots: roots.length, leaves: leaves.length, bad, file: out }
}

function text(v) { return typeof v === 'string' ? v : undefined }

function main() {
  const command = String(process.argv[2] || '').trim()
  const args = parseArgs(process.argv.slice(3))
  try {
    if (command === 'add') {
      // 2026-12-08：rel/connective/quote 一起透传，别让命令行加的边丢判据
      return emit(memoryEdge({
        cause: text(args.cause),
        effect: text(args.effect),
        tags: text(args.tags),
        source: text(args.source),
        kind: text(args.kind),
        rel: text(args.rel),
        connective: text(args.connective),
        quote: text(args.quote),
      }))
    }
    if (command === 'cluster') {
      return emit(memoryCluster({ name: text(args.name), terms: text(args.terms), note: text(args.note), link: text(args.link) }))
    }
    if (command === 'related') {
      const limit = Number(args.limit)
      return emit(memoryRelated({ query: text(args.query), limit: Number.isFinite(limit) && limit > 0 ? limit : undefined }))
    }
    if (command === 'digest') {
      return emit(digest({ topic: text(args.topic) || '' }))
    }
    return emit({ ok: false, error: `unknown command: ${command || '(empty)'}；可用 add / cluster / related / digest` })
  } catch (err) {
    return emit({ ok: false, error: String((err && err.message) || err) })
  }
}

main()
