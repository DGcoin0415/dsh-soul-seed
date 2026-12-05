/**
 * self-audit.mjs —— 整体自检（2026-12-05 master 定：说「自检一下自己」就跑这个）
 *
 * 和别的自检区分开：
 *   - selfcheck 插件：查文件/BOM/树/路径（环境）
 *   - check-loaded：查插件要不要重载
 *   - 这个：查「我们这套系统本身」——冲突 / 重复 / 优化 / 合并 / 维修
 *
 * 只读、不写别人文件，输出一份报告。纯本地，不调模型。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const IM = process.env.DSH_IM_DIR || path.join(HOME, '.dsh', 'im')
const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(HOME, '.dsh', 'memory-index')

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function lines(file) {
  return read(file).split('\n').filter((l) => l.trim())
}

/** 各插件目录与主文件大小。 */
function pluginInventory() {
  const root = path.join(HOME, '.dsh', 'plugins')
  const out = []
  let dirs = []
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('dsh-'))
  } catch {
    return { ok: false, error: root }
  }
  for (const d of dirs) {
    const p = path.join(root, d.name)
    let files = []
    try {
      files = fs.readdirSync(p, { recursive: true }).filter((f) => String(f).endsWith('.mjs') || String(f).endsWith('.js'))
    } catch {
      //
    }
    let bytes = 0
    for (const f of files) {
      try {
        bytes += fs.statSync(path.join(p, String(f))).size
      } catch {
        //
      }
    }
    out.push({ name: d.name, files: files.length, bytes })
  }
  return { ok: true, plugins: out.sort((a, b) => b.bytes - a.bytes) }
}

/** 工具名重复检查：扫各插件的 tools.register({name: '...'})。 */
function toolNameCheck() {
  const root = path.join(HOME, '.dsh', 'plugins')
  const map = new Map()
  const files = []
  try {
    files = fs.readdirSync(root, { recursive: true }).filter((f) => String(f).endsWith('.mjs') || String(f).endsWith('.js'))
  } catch {
    return { ok: false, total: 0, duplicates: [] }
  }
  for (const f of files) {
    const p = path.join(root, String(f))
    const text = read(p)
    const re = /name:\s*['"]([a-z_][a-z0-9_]*)['"]/g
    let m
    while ((m = re.exec(text))) {
      const name = m[1]
      if (!map.has(name)) map.set(name, [])
      map.get(name).push(String(f))
    }
  }
  const dups = [...map.entries()].filter(([, v]) => v.length > 1)
  return { ok: true, total: map.size, duplicates: dups.map(([name, v]) => ({ name, files: [...new Set(v)] })) }
}

/** 规则重复：AGENTS / 根页 / 说话规矩 里相同句子。 */
function ruleDupCheck() {
  const files = [
    path.join(IM, 'AGENTS.md'),
    path.join(IM, 'SHARED-STATE.md'),
    path.join(IM, 'shared', '资料', '说话规矩.md'),
  ]
  const sentenceMap = new Map()
  for (const f of files) {
    for (const line of lines(f)) {
      const s = line.replace(/^[\s>*\-•\d.、]+/, '').trim()
      if (s.length < 12) continue
      if (!sentenceMap.has(s)) sentenceMap.set(s, [])
      sentenceMap.get(s).push(path.basename(f))
    }
  }
  const dups = [...sentenceMap.entries()].filter(([, v]) => new Set(v).size > 1)
  return { ok: true, checked: sentenceMap.size, duplicates: dups.map(([s, v]) => ({ text: s.slice(0, 60), in: [...new Set(v)] })) }
}

/** 待办积压：任务.md 的进行中/待办。 */
function taskBacklog() {
  const md = read(path.join(IM, '任务.md'))
  const rows = []
  let inside = ''
  for (const line of md.split('\n')) {
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) {
      inside = h[1].trim()
      continue
    }
    if ((inside === '进行中' || inside === '待办') && /^\s*-\s+/.test(line)) rows.push(line.trim())
  }
  return { ok: true, count: rows.length, items: rows.slice(0, 20) }
}

/** 落盘报告。 */
function writeReport(report) {
  try {
    fs.mkdirSync(path.join(IM, 'out'), { recursive: true })
    const file = path.join(IM, 'out', 'self-audit.md')
    const lines = [
      '# 整体自检报告（自检一下自己）',
      '',
      `时间：${report.at}`,
      '',
      '## 一、插件盘子',
      '',
      '| 插件 | 文件数 | 大小 |',
      '| --- | --- | --- |',
      ...report.plugins.map((p) => `| ${p.name} | ${p.files} | ${(p.bytes / 1024).toFixed(1)} KB |`),
      '',
      '## 二、工具名重复',
      '',
      report.toolDup.duplicates?.length
        ? report.toolDup.duplicates.map((d) => `- \`${d.name}\`：${d.files.join('、')}`).join('\n')
        : '没有重复。',
      '',
      '## 三、规则重复',
      '',
      report.ruleDup.duplicates?.length
        ? report.ruleDup.duplicates.map((d) => `- 「${d.text}」在 ${d.in.join('、')}`).join('\n')
        : '没有重复。',
      '',
      '## 四、任务积压',
      '',
      `进行中/待办共 ${report.backlog.count} 条：`,
      ...report.backlog.items.map((t) => `- ${t}`),
      '',
    ]
    fs.writeFileSync(file, lines.join('\n'), 'utf8')
    return file
  } catch (e) {
    return `写入失败：${e?.stack || e?.message || e}`
  }
}

/**
 * 跑一整套。
 * @param {{top?:number}} opts
 */
export function runSelfAudit(opts = {}) {
  const at = new Date().toISOString()

  const inv = pluginInventory()
  const toolDup = toolNameCheck()
  const ruleDup = ruleDupCheck()
  const backlog = taskBacklog()

  const plugins = inv.ok ? inv.plugins : []
  const suggestions = []
  if (plugins.length && plugins[0].bytes > 300 * 1024) {
    suggestions.push(`最大插件 ${plugins[0].name}（${(plugins[0].bytes / 1024).toFixed(0)} KB）可看看还能不能拆`)
  }
  if (toolDup.duplicates?.length) suggestions.push(`工具名重复 ${toolDup.duplicates.length} 组，先改名再谈别的`)
  if (ruleDup.duplicates?.length) suggestions.push(`规则重复 ${ruleDup.duplicates.length} 处，按需求合并`)
  if (backlog.count > 10) suggestions.push(`任务积压 ${backlog.count} 条，先清一小半再说新功能`)

  const report = {
    at,
    plugins,
    toolDup,
    ruleDup,
    backlog,
    suggestions,
  }
  report.file = writeReport(report)
  return { ok: true, at, plugins: plugins.length, toolDuplicates: toolDup.duplicates?.length || 0, ruleDuplicates: ruleDup.duplicates?.length || 0, backlog: backlog.count, suggestions, file: report.file }
}
