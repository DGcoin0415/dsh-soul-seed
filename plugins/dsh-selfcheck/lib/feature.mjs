// 查「有没有这个功能」的三处扫：本地插件 / profile 安装包 / DSH 安装目录。
// 目的：判「有没有」先把范围写死，三处都空才说没有（2026-12-04 master 定）。
import fs from 'node:fs'
import path from 'node:path'

const MAX_FILES = 6000
const MAX_BYTES = 2 * 1024 * 1024
const EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.ts', '.tsx', '.vue', '.md'])

function roots(profile = 'desktop') {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const dsh = path.join(home, '.dsh')
  return [
    { name: '本地插件 ~/.dsh/plugins', dir: path.join(dsh, 'plugins') },
    { name: `安装包 ~/.dsh/profiles/${profile}/node_modules`, dir: path.join(dsh, 'profiles', profile, 'node_modules') },
    { name: 'DSH 安装目录 F:/dafeiyu/resources', dir: 'F:\\dafeiyu\\resources' },
  ]
}

function walk(dir, out, budget, depth = 0) {
  if (!dir || budget.left <= 0 || depth > 12) return
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (budget.left <= 0) return
    if (e.name === '.git' || e.name === 'node_modules.bak') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      walk(p, out, budget, depth + 1)
      continue
    }
    if (e.name.endsWith('.asar')) {
      budget.left -= 1
      out.push({ path: p, size: 0, asar: true })
      continue
    }
    if (!EXTS.has(path.extname(e.name).toLowerCase())) continue
    let st
    try {
      st = fs.statSync(p)
    } catch {
      continue
    }
    if (st.size > MAX_BYTES) continue
    budget.left -= 1
    out.push({ path: p, size: st.size })
  }
}

// asar 是打包归档，直接按二进制找 UTF-8 字节（DSH 自带的页面文案都在里面）
function findInBinary(file, needle) {
  let buf
  try {
    buf = fs.readFileSync(file)
  } catch {
    return null
  }
  const n = Buffer.from(needle, 'utf8')
  const at = buf.indexOf(n)
  if (at < 0) return null
  const from = Math.max(0, at - 60)
  const to = Math.min(buf.length, at + n.length + 60)
  const raw = buf.slice(from, to).toString('utf8')
  const clean = raw.replace(/[^\u4e00-\u9fa5a-zA-Z0-9_\-.:/\s]/g, ' ')
  return clean.replace(/\s+/g, ' ').trim()
}

export function searchFeature(query, opts = {}) {
  const q = String(query || '').trim()
  if (!q) return { ok: false, text: '给个关键词，比如 selfcheck feature q="轨迹"' }
  const needle = q.toLowerCase()
  const list = roots(opts.profile)
  const budget = { left: MAX_FILES }
  const hits = []
  const scanned = []
  for (const r of list) {
    const before = hits.length
    if (!fs.existsSync(r.dir)) {
      scanned.push({ ...r, files: 0, missing: true })
      continue
    }
    const files = []
    walk(r.dir, files, { left: MAX_FILES })
    let n = 0
    for (const f of files) {
      if (f.asar) {
        n += 1
        const snip = findInBinary(f.path, q)
        if (snip) hits.push({ root: r.name, file: f.path, line: 0, snippet: snip })
        if (hits.length - before >= 8) break
        continue
      }
      let text
      try {
        text = fs.readFileSync(f.path, 'utf8')
      } catch {
        continue
      }
      n += 1
      const idx = text.toLowerCase().indexOf(needle)
      if (idx >= 0) {
        const line = text.slice(0, idx).split('\n').length
        const raw = text.split('\n')[line - 1] || ''
        hits.push({ root: r.name, file: f.path, line, snippet: raw.trim().slice(0, 160) })
      }
      if (hits.length - before >= 8) break
    }
    scanned.push({ ...r, files: n, missing: false })
  }
  const head = scanned
    .map((s) => `${s.missing ? '缺' : '扫'} ${s.name}${s.missing ? '' : `（${s.files} 个文件）`}`)
    .join('\n')
  if (!hits.length) {
    return {
      ok: true,
      found: false,
      text: `三处都扫了，没找到「${q}」。\n${head}\n结论：按事实说「本机没查到」，写清扫了这三处；涉及 DSH 自身怎么用的，本机查不到多半在官方文档里——直接跟 master 说「这个你问一下 deepseek 更快」，别自己猜。`,
    }
  }
  const body = hits.map((h, i) => `${i + 1}. [${h.root}] ${h.file}:${h.line}\n   ${h.snippet}`).join('\n')
  return {
    ok: true,
    found: true,
    text: `找到 ${hits.length} 处「${q}」：\n${body}\n\n${head}`,
  }
}
