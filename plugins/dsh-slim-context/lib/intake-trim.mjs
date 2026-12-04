// 入口压缩（学 CCI 的思路）：工具输出进上下文时压一次，之后历史字节不再动，缓存能一直命中。
// 与 trim.mjs 的分工：trim 是「回头改历史」（只在快爆时兜底），这里是「入口瘦身」（日常主力）。
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULTS = {
  minBytes: 1400, // 小于这个不碰
  keepRatioMax: 0.72, // 字节门：压后不得超原始 72%
  headLines: 60,
  tailLines: 40,
  strideSamples: 40,
  maxLineChars: 420,
  errorKeep: 12,
  exemptTools: ['read', 'slim_retrieve', 'save_token_expand'], // 取回/读文件类不压
}

const isTable = (lines) => {
  const pipe = lines.filter((l) => l.includes('|') && l.split('|').length >= 3)
  return lines.length >= 40 && pipe.length / lines.length >= 0.7
}

const isUniformJsonArray = (text) => {
  const t = text.trim()
  if (!t.startsWith('[') || !t.endsWith(']')) return null
  try {
    const arr = JSON.parse(t)
    if (!Array.isArray(arr) || arr.length < 8) return null
    const keys = arr.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).map((x) => Object.keys(x).join(','))
    if (keys.length < 8) return null
    return keys.every((k) => k === keys[0]) ? { arr, keys: keys[0].split(',') } : null
  } catch {
    return null
  }
}

// 均匀对象数组 → 表头 + CSV 行（无损）
function toonEncode({ arr, keys }) {
  const esc = (v) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const lines = [`[${arr.length}]{${keys.join(',')}}:`]
  for (const row of arr) lines.push(keys.map((k) => esc(row[k])).join(','))
  return lines.join('\n')
}

export function compressText(text, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes < cfg.minBytes) return { used: false, reason: 'too-small' }

  let out = null
  let route = ''

  const json = isUniformJsonArray(text)
  if (json) {
    out = toonEncode(json)
    route = 'json-table'
  }

  if (!out) {
    const lines = text.split('\n')
    if (isTable(lines)) {
      const head = lines.slice(0, cfg.headLines)
      const tail = lines.slice(-cfg.tailLines)
      const mid = lines.slice(cfg.headLines, lines.length - cfg.tailLines)
      const step = Math.max(1, Math.floor(mid.length / cfg.strideSamples))
      const sampled = []
      for (let i = 0; i < mid.length; i += step) sampled.push(`L${cfg.headLines + i + 1}: ${mid[i]}`)
      out = [...head, `…（中段 ${mid.length} 行按每 ${step} 行抽样，共 ${sampled.length} 行）…`, ...sampled, `…（尾 ${cfg.tailLines} 行）…`, ...tail].join('\n')
      route = 'table-window'
    } else {
      const head = lines.slice(0, cfg.headLines)
      const tail = lines.slice(-cfg.tailLines)
      const mid = lines.slice(cfg.headLines, lines.length - cfg.tailLines)
      const errs = mid.filter((l) => /error|fatal|traceback|timeout|exception/i.test(l)).slice(0, cfg.errorKeep)
      out = [
        ...head,
        `…（省略 ${mid.length} 行${errs.length ? `，错误行保留 ${errs.length} 条` : ''}）…`,
        ...(errs.length ? ['[错误行]', ...errs] : []),
        ...tail,
      ].join('\n')
      route = 'head-tail-window'
    }
  }

  const outBytes = Buffer.byteLength(out, 'utf8')
  if (outBytes > bytes * cfg.keepRatioMax) return { used: false, reason: 'gate-bytes', route, before: bytes, after: outBytes }
  if (out.length >= text.length) return { used: false, reason: 'gate-tokens', route }

  return { used: true, route, before: bytes, after: outBytes, text: out }
}

export function spillOriginal(dir, toolName, text) {
  try {
    const d = path.join(dir, 'intake')
    fs.mkdirSync(d, { recursive: true })
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const file = path.join(d, `${toolName}-${id}.txt`)
    fs.writeFileSync(file, text, 'utf8')
    return { id, file }
  } catch {
    return null
  }
}

// 压之前先抽 2~3 行要点（错误行 / 结论行 / 数字行），连同路径写进占位：
// 以后不翻原文也能知道「当时看到了什么」，别只剩一句「已取回」。
export function keyLines(text, max = 3) {
  const lines = String(text || '').split('\n').map((s) => s.trim()).filter(Boolean)
  if (lines.length === 0) return []
  const pick = (re) => lines.filter((l) => re.test(l))
  const scored = []
  const seen = new Set()
  const push = (l) => {
    const cut = l.length > 90 ? `${l.slice(0, 90)}…` : l
    if (seen.has(cut)) return
    seen.add(cut)
    scored.push(cut)
  }
  for (const l of pick(/\bERROR\b|错误|失败|异常|报错|E_RATE|E_RULE|E_SUSPENDED/i)) { push(l); if (scored.length >= max) break }
  if (scored.length < max) for (const l of pick(/结论|结果|总计|共 \d|合计|通过|失败|完成|→|=>/)) { push(l); if (scored.length >= max) break }
  if (scored.length < max) for (const l of pick(/\d/)) { push(l); if (scored.length >= max) break }
  if (scored.length === 0) for (const l of lines.slice(0, max)) push(l)
  return scored.slice(0, max)
}

export function noticeText(res, spill, original) {
  const pct = Math.round((1 - res.after / res.before) * 100)
  const keys = original ? keyLines(original) : []
  const keyPart = keys.length ? `\n要点：\n${keys.map((k, i) => `${i + 1}. ${k}`).join('\n')}` : ''
  return `[slim 入口压缩 · ${res.route} · ${res.before}B → ${res.after}B（省 ${pct}%）]\n原文完整保留：${spill ? spill.file : '（落盘失败，未压缩）'}${keyPart}\n需要原文时用 read 直接读该文件。`
}
