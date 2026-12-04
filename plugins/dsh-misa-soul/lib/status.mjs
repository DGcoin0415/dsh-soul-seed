/**
 * lib/status.mjs —— 记忆卡状态标记（2026-12-04 并入 soul）
 * active（默认）/ superseded（被取代）/ pending（待确认，先问一句）。
 * 只记状态，不改卡片正文；状态存 shared/记忆/卡片状态.json。
 *
 * CLI：
 *   node lib/status.mjs mark --id <卡id> --status superseded --by <新卡id> --why "改吃素了"
 *   node lib/status.mjs list --status pending
 *   node lib/status.mjs check --id <卡id>      # 输出 active/superseded/pending
 */
import fs from 'node:fs'
import path from 'node:path'

const VALID = new Set(['active', 'superseded', 'pending'])

export function statusFile(ws) {
  return path.join(ws, 'shared', '记忆', '卡片状态.json')
}

export function loadStatus(ws) {
  try {
    const j = JSON.parse(fs.readFileSync(statusFile(ws), 'utf8'))
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

export function saveStatus(ws, data) {
  const file = statusFile(ws)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
  return true
}

/** 标一条卡的状态；status 不合法直接拒绝 */
export function markStatus(ws, id, status, { by = '', why = '' } = {}) {
  if (!id) return { ok: false, error: '缺 id' }
  if (!VALID.has(status)) return { ok: false, error: `status 只能是 ${[...VALID].join(' / ')}` }
  const data = loadStatus(ws)
  data[String(id)] = { status, by: String(by || ''), why: String(why || ''), at: new Date().toISOString() }
  saveStatus(ws, data)
  return { ok: true, record: data[String(id)] }
}

/** 取一条卡的状态：没记过就是 active */
export function statusOf(ws, id, data = null) {
  const all = data || loadStatus(ws)
  return all?.[String(id)]?.status || 'active'
}

/** 检索过滤：默认只出 active；pending 只在显式要看时出；superseded 不出 */
export function filterByStatus(ws, items, { include = ['active'] } = {}) {
  const all = loadStatus(ws)
  const allow = new Set(include)
  return (items || []).filter((it) => {
    const id = it?.id ?? it?.key ?? it?.card
    if (!id) return true
    return allow.has(statusOf(ws, id, all))
  })
}

// CLI
const isMain = process.argv[1] && process.argv[1].endsWith('status.mjs')
if (isMain) {
  const args = process.argv.slice(2)
  const cmd = args.find((a) => !a.startsWith('--')) || 'list'
  const get = (k, d = '') => {
    const i = args.indexOf(`--${k}`)
    return i >= 0 ? args[i + 1] : d
  }
  const ws = process.env.DSH_WORKSPACE || process.cwd()
  if (cmd === 'mark') {
    const r = markStatus(ws, get('id'), get('status', 'active'), { by: get('by'), why: get('why') })
    console.log(r.ok ? `marked ${get('id')} → ${get('status')}` : `失败：${r.error}`)
  } else if (cmd === 'check') {
    console.log(`${get('id')} → ${statusOf(ws, get('id'))}`)
  } else {
    const want = get('status', '')
    const all = loadStatus(ws)
    const rows = Object.entries(all).filter(([, v]) => (!want || v.status === want))
    console.log(rows.length ? rows.map(([k, v]) => `- ${k} ${v.status}${v.by ? ` ← ${v.by}` : ''}${v.why ? `（${v.why}）` : ''}`).join('\n') : '（还没有标记）')
  }
}
