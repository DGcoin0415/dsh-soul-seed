// refill-sync.mjs —— 回填库半自动（2026-12-18 master 定）
// 干什么：把 shared/现在.md 里新加的条目，规则化摘成一行放进 shared/资料/回填库.md，
//        纯本地规则、不调模型、不联网；摘出来的原文仍留在现在.md，这里只做「一条摘要」。
// 为什么：以前全靠自觉写回填，一忙就掉线（12-17 19:26 之后 13 小时 0 条）。
// 怎么防重复：state/claim-check/refill-sync.json 记已摘过的条目哈希；回填库里已有同名标题的也跳过。
// 上限：回填库超过 MAX_LINES 条，最旧的挪进 shared/资料/回填库-归档.md（只挪纯文本，不删）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const HOME = os.homedir()
export const IM = path.join(HOME, '.dsh', 'im')
export const NOW_FILE = path.join(IM, 'shared', '现在.md')
export const REFILL_FILE = path.join(IM, 'shared', '资料', '回填库.md')
export const REFILL_ARCHIVE = path.join(IM, 'shared', '资料', '回填库-归档.md')
export const SYNC_STATE = path.join(HOME, '.dsh', 'claim-check', 'refill-sync.json')
export const MAX_LINES = 150
const MAX_CHARS = 150

function readText(f) { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
function writeText(f, s) {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const tmp = f + '.tmp'
  fs.writeFileSync(tmp, s, 'utf8')
  fs.renameSync(tmp, f)
}
function loadState() {
  try { const j = JSON.parse(readText(SYNC_STATE)); if (j && Array.isArray(j.hashes)) return j } catch {}
  return { hashes: [], lastSyncAt: 0 }
}
function saveState(s) {
  try { writeText(SYNC_STATE, JSON.stringify({ hashes: s.hashes.slice(-2000), lastSyncAt: Number(s.lastSyncAt) || 0 }, null, 0)) } catch {}
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16)

/** 从「- [12-18 08:43] **标题**：正文」抽成一行；抽不出标题就取前一句。 */
export function toRefillLine(entryLine) {
  // 只收「今天/昨天」这类新活：带具体钟点（[12-18 08:43]）的才摘；
  // 那些「- 【今天到期】…」「- 名字叫醒（…）」不是日程进展，别污染回填库。
  const m = String(entryLine || '').match(/^-\s*\[(\d{2}-\d{2})\s+\d{1,2}:\d{2}[^\]]*\]\s*([\s\S]*)$/)
  if (!m) return null
  const date = m[1]
  let body = m[2].trim()
  if (!body) return null
  let title = ''
  const b = body.match(/^\*\*([^*]{2,80})\*\*\s*([：:]?)\s*([\s\S]*)$/)
  if (b) { title = b[1].trim(); body = (b[3] || '').trim() }
  if (!title) {
    // 没有粗体标题：取第一句当标题
    title = body.split(/[。；;]/)[0].trim()
    body = body.slice(title.length)
  }
  // 标题里常带「（master 定）」「（master 纠）」这类括注，摘掉，别占字数
  title = title.replace(/[（(]\s*master[^）)]*[）)]/gi, '').replace(/\s+/g, ' ').trim()
  if (!title) return null
  title = title.slice(0, 70)
  // 正文开头常剩「（master 定）」或句号，剥掉
  body = body.replace(/^[（(]\s*master[^）)]*[）)]\s*[：:]?\s*/i, '').replace(/^[：:。，,、\s]+/, '')
  // 正文压成一句，去掉 markdown 记号，留最长 MAX_CHARS 字（超了加省略号）
  let tail = body.replace(/^\s*[：:]\s*/, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim()
  if (tail.length > MAX_CHARS) tail = tail.slice(0, MAX_CHARS - 1).trimEnd() + '…'
  if (!title) return null
  return `- ${date} **${title}**${tail ? '：' + tail : ''}`
}

/** 取 现在.md 里所有「- [MM-DD …]」条目（越新越靠后）。 */
export function nowEntries(txt = readText(NOW_FILE)) {
  return String(txt).split('\n')
    .filter((l) => /^-\s*\[\d{2}-\d{2}\s+\d{1,2}:\d{2}/.test(l))
    .map((l) => l.trim())
}

/** 回填库里已有哪些行的标题（用来防重复）。 */
function existingTitles(txt) {
  const set = new Set()
  for (const l of String(txt).split('\n')) {
    const m = l.match(/^-\s*\d{2}-\d{2}\s*\*\*([^*]+)\*\*/)
    if (m) set.add(m[1].trim())
  }
  return set
}

function insertUnderToday(refill, today, lines) {
  const head = `## 最近（${today}）`
  let txt = refill
  const idx = txt.indexOf(head)
  if (idx === -1) {
    // 新建今日小节，插在头部说明之后、第一个 ## 之前
    const firstH2 = txt.indexOf('\n## ', txt.indexOf('\n'))
    const at = firstH2 === -1 ? txt.length : firstH2 + 1
    const block = `${head}\n\n${lines.join('\n')}\n\n`
    return txt.slice(0, at) + block + txt.slice(at)
  }
  // 已有今日小节：插到该小节末尾（下一个 ## 之前）
  const secStart = idx + head.length
  const nextH2 = txt.indexOf('\n## ', secStart)
  const secEnd = nextH2 === -1 ? txt.length : nextH2
  let sec = txt.slice(secStart, secEnd).replace(/\s+$/, '')
  if (!sec.trim()) sec = ''
  const added = (sec ? sec + '\n' : '') + lines.join('\n')
  return txt.slice(0, secStart) + '\n' + added + '\n' + (nextH2 === -1 ? '' : '\n') + txt.slice(secEnd)
}

function trimToCap(txt, max = MAX_LINES) {
  const lines = txt.split('\n')
  const itemIdx = []
  lines.forEach((l, i) => { if (/^-\s*\d{2}-\d{2}/.test(l)) itemIdx.push(i) })
  if (itemIdx.length <= max) return { txt, moved: 0 }
  const over = itemIdx.length - max
  const toMove = itemIdx.slice(0, over)
  const moved = toMove.map((i) => lines[i])
  const keep = lines.filter((_, i) => !toMove.includes(i))
  // 挪进归档（只追加，不删内容）
  try {
    const old = readText(REFILL_ARCHIVE)
    writeText(REFILL_ARCHIVE, old.replace(/\s+$/, '') + `\n\n## 从回填库下沉（${new Date().toISOString().slice(0, 10)}）\n\n` + moved.join('\n') + '\n')
  } catch {}
  return { txt: keep.join('\n'), moved: over }
}

/**
 * 主入口：把 现在.md 里没摘过的新条目补进回填库。
 * @param {{dry?:boolean, max?:number, now?:Date}} opts
 * @returns {{added:string[], skipped:number, moved:number, dry:boolean}}
 */
export function syncRefill(opts = {}) {
  const dry = !!opts.dry
  const now = opts.now || new Date()
  const today = now.toISOString().slice(5, 10) // MM-DD（UTC 偏移可能差一天，下面用本地时间兜一下）
  const localToday = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const dayTag = localToday || today

  const state0 = loadState()
  // 现在.md 没动过就什么都不做（每轮调用也几乎零开销）
  if (!dry && opts.skipIfUnchanged !== false) {
    try {
      const mt = fs.statSync(NOW_FILE).mtimeMs
      if (mt <= Number(state0.lastSyncAt || 0)) return { added: [], skipped: 0, moved: 0, dry }
    } catch { return { added: [], skipped: 0, moved: 0, dry } }
  }
  const entries = nowEntries()
  if (!entries.length) return { added: [], skipped: 0, moved: 0, dry }
  const state = state0
  const seen = new Set(state.hashes)
  let refill = readText(REFILL_FILE)
  if (!refill.trim()) refill = '# 回填库（防失忆）\n\n> 一行一条，带日期；只写「变了什么 + 在哪 / 怎么用」。\n'
  const titles = existingTitles(refill)

  const fresh = []
  let skipped = 0
  for (const e of entries) {
    const h = hash(e)
    if (seen.has(h)) { skipped++; continue }
    const line = toRefillLine(e)
    if (!line) { skipped++; continue }
    const t = (line.match(/^\-\s*\d{2}-\d{2}\s*\*\*([^*]+)\*\*/) || [])[1] || ''
    if (t && titles.has(t.trim())) { seen.add(h); skipped++; continue } // 回填库里已有同名，认作已摘
    fresh.push({ h, line, title: t })
    seen.add(h)
  }
  const limit = Number(opts.max) > 0 ? Number(opts.max) : 30
  const take = fresh.slice(0, limit)
  const added = take.map((x) => x.line)
  let moved = 0
  if (!dry && added.length) {
    refill = insertUnderToday(refill, dayTag, added)
    const trimmed = trimToCap(refill)
    refill = trimmed.txt
    moved = trimmed.moved
    writeText(REFILL_FILE, refill)
  }
  if (!dry) saveState({ hashes: [...seen] })
  if (!dry) {
    state.lastSyncAt = Date.now()
    saveState({ hashes: [...seen], lastSyncAt: state.lastSyncAt })
  }
  return { added, skipped, moved, dry, remaining: Math.max(0, fresh.length - take.length) }
}

// CLI：node refill-sync.mjs [--write] [--max N]
if (process.argv[1] && process.argv[1].endsWith('refill-sync.mjs')) {
  const dry = !process.argv.includes('--write')
  const mi = process.argv.indexOf('--max')
  const max = mi > -1 ? Number(process.argv[mi + 1]) : 30
  const r = syncRefill({ dry, max })
  console.log(`${dry ? '[dry] ' : ''}摘到 ${r.added.length} 条，跳过 ${r.skipped}，下沉 ${r.moved}${r.remaining ? '，还有 ' + r.remaining + ' 条没摘（下次继续）' : ''}`)
  for (const l of r.added) console.log('  ' + l)
}
