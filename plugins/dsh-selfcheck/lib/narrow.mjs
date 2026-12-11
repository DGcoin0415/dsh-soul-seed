/**
 * 窄判据扫描（2026-12-09 master 定：看窄的毛病不该只在鱼世界修）
 *
 * 毛病：判断只看一个字段（只认「营业到」、店铺名单写死、按名字判能力、只看一句「关门」），
 * 改一处漏一片。这里把「单判据」的写法扫出来，跨所有插件，改完一处先看同类还有几处。
 *
 * 纯本地只读；不改文件。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SKIP = /node_modules|[\\/]\.git[\\/]|\.bak$|selftest|sim-|tmp-|\.map$/

export const NARROW_RULES = [
  { id: 'hours-single', desc: '只凭一句「营业到/24 小时/全天」判开没开（没查营业时间台账）', re: /营业到|24\s*小时|全天开放/ },
  { id: 'hardcoded-list', desc: '名单/池子写死在代码里（店铺、地点、人）', re: /(SHOPS?|SPOTS?|POOL|PICKUP|NAMES?)\s*=\s*\[[^\]]*['"]/ },
  { id: 'name-whitelist', desc: '用名字白名单判能力（而不是读标签/台账）', re: /\.includes\(\s*n\s*\)|String\(p\.name\)\.includes/ },
  { id: 'one-line-open', desc: '只看行尾一句就判店开门/关门', re: /现在关着|关着门|还没开门|已打烊/ },
  { id: 'single-field-decision', desc: '单一字段直接决定分支（if 里只有一个文本匹配就 return/continue）', re: /if\s*\(\s*\/[^/]{4,40}\/\.test\([^)]*\)\s*\)\s*(return|continue)/ },
]

function walk(dir, out = []) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (SKIP.test(p)) continue
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js|ts)$/.test(e.name)) out.push(p)
  }
  return out
}

/**
 * @param {object} opts
 * @param {string} opts.root 插件根目录（默认 ~/.dsh/plugins）
 * @param {string} opts.only 只扫某个插件目录名（可空）
 * @param {number} opts.limit 每条规则最多列几处（默认 40）
 */
export function scanNarrow({ root = path.join(os.homedir(), '.dsh', 'plugins'), only = '', limit = 40 } = {}) {
  const files = walk(root).filter((f) => {
    if (!only) return true
    const rel = path.relative(root, f)
    return rel.split(path.sep)[0] === only
  })
  const hits = []
  for (const f of files) {
    let lines = []
    try { lines = fs.readFileSync(f, 'utf8').split(/\r?\n/) } catch { continue }
    lines.forEach((line, i) => {
      const s = line.trim()
      if (!s || s.startsWith('//') || s.startsWith('*') || s.startsWith('/*')) return
      for (const r of NARROW_RULES) {
        if (r.re.test(line)) hits.push({ rule: r.id, desc: r.desc, file: path.relative(root, f), line: i + 1, text: s.slice(0, 120) })
      }
    })
  }
  const byRule = {}
  for (const h of hits) {
    if (!byRule[h.rule]) byRule[h.rule] = { desc: h.desc, list: [] }
    if (byRule[h.rule].list.length < limit) byRule[h.rule].list.push(h)
  }
  return { scanned: files.length, total: hits.length, byRule }
}

export function formatNarrow(res) {
  const out = []
  if (!res || !res.total) return `扫了 ${res?.scanned || 0} 个文件，没有扫到「单判据」写法。`
  out.push(`扫了 ${res.scanned} 个文件，命中 ${res.total} 处「单判据」写法：`)
  for (const [id, g] of Object.entries(res.byRule)) {
    out.push(`\n== ${id}：${g.desc}（列 ${g.list.length} 处）==`)
    for (const h of g.list) out.push(`  ${h.file}:${h.line}  ${h.text}`)
  }
  out.push('\n判读：真可疑的改到读台账/多依据；注释、日志、正常解析可在 ISSUES 里标误报，但别只改手上这一处就收工。')
  return out.join('\n')
}
