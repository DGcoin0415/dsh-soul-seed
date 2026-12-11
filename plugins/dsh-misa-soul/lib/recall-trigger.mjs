// dsh-misa-soul · recall-trigger —— 「这轮是不是在提旧事」的判定（2026-12-11）
//
// 借 dsh-memory-trigger 四级短路：关键词 → 时间 → 指代 → 实体。
// 命中任意一级才去检索，省 token 也省延迟；没命中就安静待着。

const KW = [
  '你忘了', '忘了', '我说过', '你说过', '之前提过', '提过', '记得吗', '还记得',
  '你答应过', '答应过', '上次说的', '前面说的', '刚才说的', '回忆一下', '想不起来',
]

// 指代：只有这几个词，但要求句子不短（见 detect 里的长度门槛）
const ANA = [
  '那个', '那次', '这事', '那件事', '上次', '之前', '前几天', '那天', '当时',
  '你说的', '接着说', '继续那个', '刚才那个', '前面那个',
]

const TIME_RE = [
  /(\d+)\s*天前/g,
  /(昨天|前天|大前天|今天早上|昨天晚上|上周|上个月|去年|最近\s*(\d+)\s*天)/g,
  /(\d+)\s*月\s*(\d+)\s*[日号]/g,
  /(星期|周)([一二三四五六日天])/g,
]

const CJK = /[\u4e00-\u9fa5]/

function clean(text) {
  return String(text || '')
    .replace(/\[记忆检索\][\s\S]*?(?=\n\n|$)/g, '') // 别把上一轮注入的内容再当触发词
    .replace(/【旧记忆参考[\s\S]*?】/g, '')
    .trim()
}

/** 解析时间窗：[since, until]，解析不出返回 null。 */
export function parseTimeWindow(text, now = Date.now()) {
  const s = String(text || '')
  const d = new Date(now)
  const startOfDay = (x) => {
    const t = new Date(x)
    t.setHours(0, 0, 0, 0)
    return t.getTime()
  }

  let m = s.match(/(\d+)\s*天前/)
  if (m) {
    const n = Number(m[1])
    return { since: startOfDay(now - n * 86400 * 1000), until: startOfDay(now - (n - 1) * 86400 * 1000) + 86399999, label: `${n} 天前` }
  }
  if (/昨天|昨天晚上/.test(s)) {
    return { since: startOfDay(now - 86400 * 1000), until: startOfDay(now) + 86399999, label: '昨天' }
  }
  if (/前天/.test(s)) {
    return { since: startOfDay(now - 2 * 86400 * 1000), until: startOfDay(now - 86400 * 1000) + 86399999, label: '前天' }
  }
  if (/上周/.test(s)) {
    return { since: startOfDay(now - 14 * 86400 * 1000), until: startOfDay(now - 7 * 86400 * 1000) + 86399999, label: '上周' }
  }
  if (/上个月/.test(s)) {
    const t = new Date(d.getFullYear(), d.getMonth() - 1, 1)
    const u = new Date(d.getFullYear(), d.getMonth(), 0)
    return { since: t.getTime(), until: u.getTime() + 86399999, label: '上个月' }
  }
  if (/去年/.test(s)) {
    return { since: new Date(d.getFullYear() - 1, 0, 1).getTime(), until: new Date(d.getFullYear() - 1, 11, 31, 23, 59, 59).getTime(), label: '去年' }
  }
  m = s.match(/(\d+)\s*月\s*(\d+)\s*[日号]/)
  if (m) {
    const t = new Date(d.getFullYear(), Number(m[1]) - 1, Number(m[2]))
    return { since: t.getTime(), until: t.getTime() + 86399999, label: `${m[1]}月${m[2]}日` }
  }
  m = s.match(/最近\s*(\d+)\s*天/)
  if (m) {
    const n = Number(m[1])
    return { since: startOfDay(now - n * 86400 * 1000), until: now, label: `最近${n}天` }
  }
  return null
}

/** 抽实体：引号里含 ASCII 的短语、英文标识符、盘符路径。 */
export function extractEntities(text) {
  const s = String(text || '')
  const out = new Set()
  // 引号内容（中英文引号都认）
  for (const m of s.matchAll(/[「"“'']([^」"”'']{3,30})[」"”'']/g)) {
    if (/[A-Za-z0-9]/.test(m[1])) out.add(m[1].trim())
  }
  // 英文标识符
  for (const m of s.matchAll(/\b([A-Za-z][A-Za-z0-9_.-]{2,})\b/g)) out.add(m[1])
  // 路径
  for (const m of s.matchAll(/([A-Za-z]:\\[^\s，。；]+)/g)) out.add(m[1])
  return [...out].filter((x) => x.length >= 3).slice(0, 4)
}

/**
 * 判定这一轮要不要去翻旧账。
 * 返回 { kind, query, since?, until?, label? } 或 null。
 * 规则与 memory-trigger 一致：长度 <4 直接放弃；keyword 必搜；其余看有没有强度。
 */
export function detectTrigger(rawText) {
  const text = clean(rawText)
  if (text.length < 4) return null
  if (!CJK.test(text) && text.length < 8) return null

  for (const k of KW) {
    if (text.includes(k)) return { kind: 'keyword', query: text, mustSearch: true }
  }
  const win = parseTimeWindow(text)
  if (win) return { kind: 'time', query: text, ...win, mustSearch: false }
  // 实体优先于指代：句子里有明确标识（tool_gate、C:\ 路径、引号里的英文）就先按实体搜，
  // 比「那个」这种泛指准得多（2026-12-11 调序）
  const ents = extractEntities(text)
  if (ents.length) return { kind: 'entity', query: `${ents.join(' ')} ${text}`, mustSearch: false, entities: ents }
  for (const a of ANA) {
    if (text.includes(a)) return { kind: 'anaphora', query: text, mustSearch: false }
  }
  return null
}
