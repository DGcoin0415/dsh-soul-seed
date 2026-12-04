// 乱码体检：PowerShell 批量改中文文件会把 UTF-8 写坏（问题集 #60/#61 两次）。
// 扫插件目录里的 .js/.mjs，出现替换符 U+FFFD 或典型乱码串就报出来。
import fs from 'node:fs'
import path from 'node:path'

const EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml'])
const MARKERS = ['\uFFFD', '锟斤拷']

function walk(dir, out, depth = 0) {
  if (!dir || depth > 10) return
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '归档' || e.name.startsWith('_归档')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      walk(p, out, depth + 1)
      continue
    }
    if (EXTS.has(path.extname(e.name).toLowerCase())) out.push(p)
  }
}

export function checkMojibake(roots, opts = {}) {
  const files = []
  for (const r of roots) walk(r, files)
  const skip = opts.skip || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), 'mojibake.mjs')
  const bad = []
  for (const f of files) {
    if (path.resolve(f) === path.resolve(skip)) continue
    let text
    try {
      text = fs.readFileSync(f, 'utf8')
    } catch {
      continue
    }
    const hit = MARKERS.find((m) => text.includes(m))
    if (!hit) continue
    const idx = text.indexOf(hit)
    const line = text.slice(0, idx).split('\n').length
    const raw = (text.split('\n')[line - 1] || '').trim().slice(0, 120)
    bad.push({ file: f, line, marker: hit === '\uFFFD' ? 'U+FFFD' : hit, snippet: raw })
  }
  if (!bad.length) {
    return { ok: true, text: `乱码体检：扫了 ${files.length} 个文件，没有乱码。` }
  }
  const body = bad
    .slice(0, 20)
    .map((b, i) => `${i + 1}. ${b.file}:${b.line}（${b.marker}）\n   ${b.snippet}`)
    .join('\n')
  return {
    ok: false,
    text: `乱码体检：${bad.length} 个文件有问题（扫了 ${files.length} 个）：\n${body}\n${bad.length > 20 ? '……只列前 20 条\n' : ''}处理：用编辑工具或 Node 按 UTF-8 重写，别再用 PowerShell 批量替换。`,
  }
}
