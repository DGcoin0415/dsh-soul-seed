/**
 * lib/dossier.mjs —— 关系档案（2026-12-04 并入 soul）
 * 把零散印象合成一段「我对你的认识」，写新版本时旧版追加到文件末尾「历史版本」，不覆盖。
 * 纯函数 + 极简 CLI：
 *   node lib/dossier.mjs build --key qq:1042442284 --name 飞絮
 *   node lib/dossier.mjs history --key qq:1042442284
 */
import fs from 'node:fs'
import path from 'node:path'

export function dossierDir(ws) {
  return path.join(ws, 'shared', '记忆', '人物')
}

function readIf(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return '' }
}

/** 从 people.json 和已有印象里拼一段档案（不编新事实，只归纳已有内容） */
export function composeDossier({ key, name, people = {}, notes = [], now = new Date() }) {
  const rec = people?.[key] || {}
  const bits = []
  bits.push(`# ${name || rec.name || key} · 我对${name || '你'}的认识`)
  const aff = Number.isFinite(rec.affinity) ? Math.round(rec.affinity) : null
  const mood = Number.isFinite(rec.mood) ? Math.round(rec.mood) : null
  const parts = []
  if (aff !== null) parts.push(`好感档位约 ${aff}`)
  if (mood !== null) parts.push(`最近心情约 ${mood}`)
  if (rec.firstSeen) parts.push(`第一次见是 ${String(rec.firstSeen).slice(0, 10)}`)
  if (parts.length) bits.push(parts.join('；') + '。')
  const clean = (Array.isArray(notes) ? notes : []).map((n) => String(n).trim()).filter(Boolean).slice(-8)
  if (clean.length) {
    bits.push('', '## 印象')
    for (const n of clean) bits.push(`- ${n}`)
  } else {
    bits.push('', '（还没有沉淀出印象）')
  }
  const stamp = now.toISOString().slice(0, 10)
  bits.push('', `> 生成于 ${stamp}。档案是归纳，不是原文；拿不准时去翻原话。`)
  return bits.join('\n')
}

export function writeDossier({ ws, key, name, people, notes, now = new Date() }) {
  const dir = dossierDir(ws)
  fs.mkdirSync(dir, { recursive: true })
  const safe = String(key).replace(/[^\w.-]/g, '_')
  const file = path.join(dir, `${safe}-档案.md`)
  const body = composeDossier({ key, name, people, notes, now })
  const prev = readIf(file)
  const stamp = now.toISOString().slice(0, 19).replace('T', ' ')
  let next = body
  if (prev.trim()) {
    const hist = prev.includes('## 历史版本') ? prev.slice(prev.indexOf('## 历史版本')) : `## 历史版本\n`
    // 旧正文（去掉上一份历史）整段收进历史
    const oldBody = prev.includes('## 历史版本') ? prev.slice(0, prev.indexOf('## 历史版本')).trim() : prev.trim()
    next = `${body}\n\n${hist}\n\n### ${stamp}（上一版）\n\n${oldBody}\n`
  }
  fs.writeFileSync(file, next, 'utf8')
  return { file, chars: body.length }
}

export function readDossier({ ws, key }) {
  const safe = String(key).replace(/[^\w.-]/g, '_')
  const file = path.join(dossierDir(ws), `${safe}-档案.md`)
  const text = readIf(file)
  if (!text) return { file, text: '', stale: false }
  const m = text.match(/生成于 (\d{4}-\d{2}-\d{2})/)
  let stale = false
  if (m) {
    const days = (Date.now() - new Date(m[1]).getTime()) / 86400000
    stale = days > 30
  }
  return { file, text, stale }
}

// CLI
const isMain = process.argv[1] && process.argv[1].endsWith('dossier.mjs')
if (isMain) {
  const args = process.argv.slice(2)
  const cmd = args.find((a) => !a.startsWith('--')) || 'build'
  const get = (k, d = '') => {
    const i = args.indexOf(`--${k}`)
    return i >= 0 ? args[i + 1] : d
  }
  const ws = process.env.DSH_WORKSPACE || process.cwd()
  const key = get('key', 'local')
  const name = get('name', key)
  if (cmd === 'history') {
    const r = readDossier({ ws, key })
    console.log(r.text ? r.text : '（没有档案）')
  } else {
    let people = {}
    try { people = JSON.parse(fs.readFileSync(path.join(ws, 'shared', 'people', 'people.json'), 'utf8')).people || {} } catch { /* 没账本就空着 */ }
    const notes = (people?.[key]?.notes || [])
    const r = writeDossier({ ws, key, name, people, notes })
    console.log(`档案写好：${r.file}（${r.chars} 字）`)
  }
}
