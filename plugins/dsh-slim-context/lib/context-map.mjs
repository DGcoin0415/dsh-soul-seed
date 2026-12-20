// context_map —— 从 ebbing-context 借来的「只读地图」思路（2026-12-14 master 选 A 方案）
// 只是看一眼：现在归档里有多少、按天怎么排、哪些被裁过、怎么捞。
// 不改任何状态，纯读盘。
import fs from 'node:fs'
import path from 'node:path'

export function buildContextMap(archiveDir, opts = {}) {
  const dir = String(archiveDir || '')
  const now = opts.now || Date.now()
  const out = []
  out.push('【上下文地图 · slim-context】')
  if (!dir || !fs.existsSync(dir)) return '上下文地图：归档目录不存在（' + dir + '）'

  let files = []
  try { files = fs.readdirSync(dir).filter((f) => /^dropped-.*\.jsonl$/i.test(f)).sort() } catch { files = [] }
  let totalLines = 0, totalBytes = 0
  const rows = []
  for (const f of files) {
    const full = path.join(dir, f)
    let st
    try { st = fs.statSync(full) } catch { continue }
    let lines = 0
    try {
      const buf = fs.readFileSync(full)
      for (let i = 0; i < buf.length; i += 1) if (buf[i] === 10) lines += 1
    } catch { lines = 0 }
    totalLines += lines
    totalBytes += st.size
    rows.push({ f, lines, mb: +(st.size / 1048576).toFixed(1), mtime: st.mtimeMs })
  }
  out.push(`归档文件 ${files.length} 个 · 合计 ${(totalBytes / 1048576).toFixed(1)} MB · ${totalLines} 条被裁内容`)
  if (rows.length) {
    out.push('按天：')
    for (const r of rows.slice(-7)) {
      const day = r.f.replace(/^dropped-|\.jsonl$/g, '')
      const age = Math.max(0, Math.round((now - r.mtime) / 86400000))
      out.push(`  · ${day}  ${r.lines} 条 / ${r.mb} MB（${age} 天前写入）`)
    }
  }
  // 面板计数（恢复次数 / 省下 token）
  const countsFile = path.join(dir, 'panel-counts.json')
  try {
    if (fs.existsSync(countsFile)) {
      const c = JSON.parse(fs.readFileSync(countsFile, 'utf8'))
      const n = Number(c.retrieves) || 0
      out.push(`已回捞 ${n} 次${c.savedTokens ? ` · 累计省约 ${Math.round(Number(c.savedTokens))} tok` : ''}`)
    }
  } catch { /* ignore */ }
  out.push('怎么捞：被裁占位里带 seq → slim_retrieve(sessionId, seq) 取全文；不知道 seq 用 slim_search(query) 关键词搜。')
  out.push('注意：这里只报「裁掉了多少」，不报整段会话实时占用（那是面板/dsh 的尺子）。')
  return out.join('\n')
}
