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

// 状态概念（2026-12-11 master 定）：从「词表」升级成「维度」——词表永远漏，按概念分才盖得全。
// 每类给一个通用后果；比具体词粗一点，但宁可后果粗、也不能漏行。
// 顺序有讲究：细的在前（充电中/没充电），食物坏了要在「过期」之前判，免得把吃的归到时间类。
const STATE_CONCEPTS = [
  { key: '充电中', re: /充电中|在充电/, cause: '电在涨，别拔' },
  { key: '没充电', re: /没充电|未充电|没插电|未插电/, cause: '电没在涨，先插上' },
  { key: '可用性·食物', re: /变质|腐烂|发霉|不新鲜|馊了|坏了|坏掉|烂了/, cause: '吃了会闹肚子，别吃' },
  { key: '可用性·物件', re: /损坏|失效|停用|报废|缺件|缺料|没料|不能用|没法用|打不开|点不动|死机/, cause: '用不了，先修或换' },
  { key: '资源量', re: /没电|亏电|低电量|电量低|余额低|余额不足|额度用完|没额度|缺货|断货|没库存|没油|没钱/, cause: '干不了，先充先补' },
  { key: '身体', re: /发烧|生病|受伤|中毒|感冒|头疼|肚子疼|难受|饿|渴|累|困|疲劳|喝醉/, cause: '先处理身体，再干活' },
  { key: '时间', re: /迟到|过期|到期|来不及|赶不上|超时|只剩\s*\d+|还剩\s*\d+/, cause: '赶不上就换方案' },
  { key: '场所', re: /关门|打烊|歇业|满员|满了|排队|维护中|暂停营业|不营业/, cause: '换时间或换地方' },
  { key: '交易', re: /被拒|拒绝|失败|违约|欠款|拖欠|申请中|审核中|退回|退款/, cause: '别当成功，重试或止损' },
  { key: '进度', re: /进行中|处理中|卡住|卡在|等待中|已完成|已办结|挂起/, cause: '卡住的先解，别重复做' },
  { key: '权限', re: /被封|被禁|被限|限制|没权限|无权限|禁止|拉黑/, cause: '别硬试，先问或等' },
]

// 兜底（2026-12-11 master 定）：看着像「一行状态」却归不进上面任何一类的，也照样留下，
// 标「状态·未分类」——宁可多留一行，也别漏。只认明确信号，免得把普通句子都当成状态。
const LOOSE_STATE_RE = /[（(][^）)]{1,8}[）)]|已(过期|到期|关闭|停用|完成|办结|到账|发货)|未(完成|处理|到账|开门|发货)|没(到账|到货|开门|发货|完成|处理)|只剩|还差|没了|用完了/

export function stateConcept(line) {
  const s = String(line || '')
  for (const { key, re, cause } of STATE_CONCEPTS) if (re.test(s)) return { key, cause }
  if (LOOSE_STATE_RE.test(s)) return { key: '未分类', cause: '状态·未分类，先按原样留着' }
  return null
}

export function stateCause(line) {
  const c = stateConcept(line)
  return c ? c.cause : ''
}

const isTable = (lines) => {  const pipe = lines.filter((l) => l.includes('|') && l.split('|').length >= 3)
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
      // 状态关键行强制保留（2026-12-10 master 定）：坏了/过期/没电/发烧/迟到这类一行状态
      // 落在中间段会被省掉，模型看不见就误判——这类行一律留下，最多 20 条防异常膨胀。
      const stateHits = mid
        .filter((l) => !/error|fatal|traceback|timeout|exception/i.test(l))
        .map((l) => ({ line: l, c: stateConcept(l) }))
        .filter((x) => x.c)
        .slice(0, 20)
      const keptNote = [errs.length ? `错误行保留 ${errs.length} 条` : '', stateHits.length ? `状态行保留 ${stateHits.length} 条` : ''].filter(Boolean).join('，')
      const taggedState = stateHits.map(({ line, c }) => `${line} ⟶ ${c.cause}`)
      out = [
        ...head,
        `…（省略 ${mid.length} 行${keptNote ? `，${keptNote}` : ''}）…`,
        ...(errs.length ? ['[错误行]', ...errs] : []),
        ...(taggedState.length ? ['[状态行·附因果]', ...taggedState] : []),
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
