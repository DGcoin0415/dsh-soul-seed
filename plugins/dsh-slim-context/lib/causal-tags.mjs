/**
 * 归档时打因果标签：从被剔除的消息里抽「因 → 果」。
 *
 * 纯本地规则，不调模型（省钱，2026-11-30 master 定）。
 * 抽不到就返回空数组，绝不编——宁可少一条边，也不写一条假的。
 *
 * 用法：
 *   import { extractCausalPairs } from './causal-tags.mjs'
 *   const pairs = extractCausalPairs(messages)   // [{cause, effect, tags, seq}]
 */

const MAX_LEN = 80

function clean(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
}

function clip(s) {
  const t = clean(s)
  return t.length <= MAX_LEN ? t : `${t.slice(0, MAX_LEN - 1)}…`
}

/**
 * 规则表：每条给一个「因为…所以…」式的抽取器。顺序即优先级。
 *
 * 2026-12-08 修（吃了大亏）：以前 A 段只截 `([^，,]{2,60})`、B 段同理，
 * 连接词（因为/所以/先/再/然后）**留在原文里没跟着走**。
 * 结果 1201 条 sequence 边里 961 条（80%）片段中没有顺序词，
 * 后面想拿片段重判类别，判据已经丢了，只能靠猜。
 *
 * 现在每条规则显式声明 `keep`：把连接词一起带进 cause/effect，
 * 并且 `rel` 记下这条边到底是什么关系（因果/顺序/决定），抽取时就定死。
 */
const RULES = [
  // 因为 A，所以 B ／ 由于 A，因此 B —— 显式因果
  {
    re: /(?:因为|由于)([^，,。；;\n]{2,80})[，,]\s*(?:所以|因此|结果|害得)([^。；;\n]{2,80})/,
    tags: ['because', 'explicit'],
    rel: 'cause-effect',
    keep: true, // cause 会存成「因为A」，effect 存成「所以B」
  },
  // A 导致 B ／ A 引起 B ／ A 害得 B
  {
    re: /([^，,。；;\n]{2,60}?)(?:导致|引起|害得|造成)([^。；;\n]{2,60})/,
    tags: ['cause-effect'],
    rel: 'cause-effect',
    keep: true,
  },
  // A，所以才 B ／ A，于是 B ／ A，因此 B
  {
    re: /([^，,。；;\n]{2,60})[，,]\s*(?:所以才|于是|因此)([^。；;\n]{2,60})/,
    tags: ['cause-effect'],
    rel: 'cause-effect',
    keep: true,
  },
  // 定了 A，然后 B（决定类，随后发生）
  {
    re: /(?:定了|决定|定了要)([^，,。；;\n]{2,60})[，,]\s*(?:然后|之后|接着|就)([^。；;\n]{2,60})/,
    tags: ['decision'],
    rel: 'sequence',
    keep: true,
  },
  // 先 A，再 B（顺序，不是因果）
  {
    re: /先([^，,。；;\n]{2,60})[，,]\s*(?:再|然后)([^。；;\n]{2,60})/,
    tags: ['sequence'],
    rel: 'sequence',
    keep: true,
  },
  // 如果 A，就 B（条件）—— 2026-12-08 补：以前漏了这类，全被当因果
  {
    re: /(?:如果|只要|一旦|要是)([^，,。；;\n]{2,60})[，,]\s*(?:就|便|则)([^。；;\n]{2,60})/,
    tags: ['condition'],
    rel: 'condition',
    keep: true,
  },
]

/** 每类关系对应的连接词（补回 cause/effect 前缀用） */
const CONNECTIVE = {
  'cause-effect': { cause: '因为', effect: '所以' },
  sequence: { cause: '先', effect: '再' },
  condition: { cause: '如果', effect: '就' },
  decision: { cause: '决定', effect: '然后' },
}

export const RELATION_OF_RULE = RULES.map((r) => r.rel)

/**
 * 质量闸（2026-12-08 加）：抽出来的一对，先过这道闸，不合格直接丢。
 *
 * 为什么加这个：清理因果库花了四轮，2116 → 298 条，删掉的九成是**抽取器自己造的垃圾**——
 * 拿文档表格、代码行、日志时间戳当句子抽，「写 jsonl → 落 surface」这种压根不是因果。
 * 事后清理只能一刀切，还会误伤真因果（「费用超线 → 按省钱链条处理」就差点被当成太短删掉）。
 * 治本的办法是**写之前就拦**。
 *
 * @returns {{ok:boolean, why:string}}
 */
export function qualityGate(cause, effect) {
  const c = String(cause || '').trim()
  const f = String(effect || '').trim()
  const both = c + ' ' + f
  if (!c || !f) return { ok: false, why: '空' }
  // ① 代码：if( / => / 缩进行 / 函数调用
  if (/\bif\s*\(|\btest\(|=>|\)\s*\{|^\s*\d{3,}:/.test(both)) return { ok: false, why: '代码' }
  // ② 文件路径 / 扩展名。
  //    2026-12-08 踩过：一开始连 `.ps1` 也拦，把「DSH 卡死 → 跑 fanshen.ps1 翻身」这种
  //    真因果给拦了——脚本名本身是正常说法，不是残片。
  //    区分办法：整段像个路径（带盘符/斜杠/多层目录）才拦；只是提一句 xxx.mjs 就放行。
  if (/[A-Za-z]:\\|~\/|\/[\w.-]+\/[\w.-]+\/|`[^`]*\.[a-z]{2,4}`\s*$/.test(both)) return { ok: false, why: '文件路径' }
  if (/^\.(mjs|js|json|jsonl|md|ps1|yml|yaml)\b|^(写|读|改)\s*\w*\.(mjs|js|json|jsonl|md)\b/.test(c)) return { ok: false, why: '文件路径' }
  if (/jsonl|\.md\]|\[页\//.test(both) && !/`/.test(c)) return { ok: false, why: '文档残片' }
  // ③ 残留时间戳 / 会话编号
  // 2026-12-08 补：时间戳不止「07:51]」一种写法——实测漏了 14 条「07:51:」「2026-12-08 14:16:」
  if (/\d{2}:\d{2}[\]：:]|\[页\/|session-|sess-[0-9a-f]{6,}|\d{4}-\d{2}-\d{2}/.test(both)) return { ok: false, why: '日志残片' }
  // ④ 括号/引号没闭合（片段被切断）
  const bal = (s) => (s.match(/[（(]/g) || []).length - (s.match(/[）)]/g) || []).length
  if (bal(c) !== 0 || bal(f) !== 0) return { ok: false, why: '括号没闭合' }
  const q = (s) => (s.match(/[「」]/g) || []).length
  if (q(c) % 2 !== 0 || q(f) % 2 !== 0) return { ok: false, why: '引号没闭合' }
  // ⑤ 一端几乎没内容（纯符号）
  if (c.replace(/[\s\p{P}]/gu, '').length < 2 || f.replace(/[\s\p{P}]/gu, '').length < 2) {
    return { ok: false, why: '没内容' }
  }
  // ⑥ 太长（整段话被当成一个节点，不是事件）
  if (c.length > 120 || f.length > 120) return { ok: false, why: '太长' }
  // ⑦ 因和果几乎一样（抄了一遍）
  if (c === f || (c.length > 8 && f.includes(c.slice(0, 8)) && f.length < c.length + 8)) return { ok: false, why: '重复' }
  return { ok: true, why: '' }
}

/** 从任意消息对象里抠出纯文本。 */
export function messageText(msg) {
  if (msg == null) return ''
  if (typeof msg === 'string') return msg
  // 兼容包装对象 { seq, message }：trim 和交接联想传的都是这种，以前没拆，
  // 结果裁完抽因果边一直是 0 条（2026-12-04 修）。
  if (msg.message && typeof msg.message === 'object') return messageText(msg.message)
  const out = []
  const push = (v) => {
    if (typeof v === 'string') out.push(v)
  }
  if (typeof msg.text === 'string') push(msg.text)
  if (typeof msg.content === 'string') push(msg.content)
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (typeof part === 'string') push(part)
      else if (part && typeof part === 'object') push(part.text)
    }
  }
  return clean(out.join(' '))
}

/**
 * 抽因果对。
 *
 * 2026-12-08 起多给三样东西（原先只有 cause/effect/tags/seq，信息在抽取时就丢了）：
 *   rel     关系类型（cause-effect / sequence / condition / decision），抽的时候就定死，不靠事后猜
 *   quote   原文快照（前后各留 60 字），以后判据怎么改都能重判
 *   connective 命中的连接词（「因为」「先」「如果」…），单看片段也知道凭什么
 *
 * @param {Array|string} input 消息数组（或一段文本）
 * @param {{maxPairs?: number, source?: string}} [opts]
 * @returns {Array<{cause: string, effect: string, tags: string[], seq: number|null, rel: string, quote: string, connective: string}>}
 */
export function extractCausalPairs(input, opts = {}) {
  const maxPairs = Number.isFinite(opts.maxPairs) ? opts.maxPairs : 12
  const items = Array.isArray(input)
    ? input
    : [{ text: typeof input === 'string' ? input : '', seq: null }]
  const pairs = []
  const seen = new Set()
  for (const item of items) {
    const text = messageText(item)
    if (!text) continue
    const seq = item && typeof item === 'object' && Number.isFinite(Number(item.seq)) ? Number(item.seq) : null
    for (const rule of RULES) {
      const m = rule.re.exec(text)
      if (!m) continue
      const rel = rule.rel || 'cause-effect'
      let cause = clip(m[1])
      let effect = clip(m[2])
      if (!cause || !effect) continue
      // 2026-12-08：连接词跟着片段一起存，别让判据丢在原文里
      const conn = CONNECTIVE[rel] || CONNECTIVE['cause-effect']
      const connFromMatch = String(m[0]).match(/因为|由于|所以|因此|先|再|然后|如果|只要|一旦|要是|就|导致|引起|造成|于是/)?.[0] || ''
      if (rule.keep) {
        if (!/^因为|^由于|^如果|^只要|^一旦|^要是|^先|^决定/.test(cause)) cause = conn.cause + cause
        if (!/^所以|^因此|^然后|^再|^就|^于是/.test(effect)) effect = conn.effect + effect
      }
      const key = `${cause}=>${effect}`
      if (seen.has(key)) continue
      // 质量闸：写之前就拦，别让垃圾进库（事后清理代价太大）
      const gate = qualityGate(cause, effect)
      if (!gate.ok) continue
      seen.add(key)
      // 原文快照：命中位置前后各 60 字，够判上下文
      const at = m.index ?? 0
      const quote = clip(text.slice(Math.max(0, at - 60), Math.min(text.length, at + m[0].length + 60)))
      pairs.push({ cause, effect, tags: [...rule.tags], seq, rel, quote, connective: connFromMatch })
      if (pairs.length >= maxPairs) return pairs
      break // 一句话只按第一条命中的规则算，别重复抽
    }
  }
  return pairs
}

export const CAUSAL_RULE_COUNT = RULES.length

// ───────────────────────────────────────────── 弱边（2026-12-11）
// 规则抽不到、模型也抽不出的那些，但「前后脚发生 + 说的是同一个东西」的，
// 先记成弱边挂着：不当因果用，只当线索——至少能看出「这两件事挨着」。
// 门槛：后一条得带结果词（好了/坏了/成功/失败/卡住…），两条得有 2 字以上的共同词。
const RESULT_WORD = /好了|坏了|成功|失败|没了|成了|搞定|卡住|报错|超时|完成|结束|通过/
const STOP = new Set([
  '这个', '那个', '什么', '怎么', '可以', '就是', '还是', '但是', '因为', '所以',
  '如果', '然后', '已经', '没有', '一个', '我们', '你们', '他们', '自己', '时候',
  '东西', '事情', '现在', '一下', '这样', '那样', '不是', '知道',
])

function bigrams(s) {
  const t = String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
  const set = new Set()
  for (let i = 0; i + 2 <= t.length; i++) {
    const g = t.slice(i, i + 2)
    if (!STOP.has(g)) set.add(g)
  }
  return set
}

/** 相邻两条消息：有共同主体、后一条带结果词 → 一条弱边。最多 maxPairs 条。 */
export function extractWeakPairs(input, opts = {}) {
  const maxPairs = Number.isFinite(opts.maxPairs) ? opts.maxPairs : 3
  const items = Array.isArray(input) ? input : []
  const out = []
  for (let i = 0; i < items.length - 1 && out.length < maxPairs; i++) {
    const a = messageText(items[i])
    const b = messageText(items[i + 1])
    if (!a || !b || a.length < 10 || b.length < 6) continue
    if (!RESULT_WORD.test(b)) continue
    const ga = bigrams(a)
    let common = ''
    for (const g of bigrams(b)) {
      if (ga.has(g)) {
        common = g
        break
      }
    }
    if (!common) continue
    out.push({
      cause: clip(a),
      effect: clip(b),
      rel: 'temporal-adjacent',
      weak: true,
      tags: ['弱边', '同主体'],
      entity: common,
      seq: Number.isFinite(Number(items[i + 1] && items[i + 1].seq)) ? Number(items[i + 1].seq) : null,
      quote: clip(`${a.slice(-40)} … ${b.slice(0, 40)}`),
    })
  }
  return out
}
