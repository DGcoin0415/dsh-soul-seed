// tables.mjs — 数据表与解析：时间偏移 / 族谱 / 单位换算 / 别名 / 否定 / 事件 / 时间轴 / 资料充足闸
// 2026-12-04 master 定：这几样都建一份，挂进联想与答题

import fs from 'node:fs'

const DAY = 86400000
const pad = (n) => String(n).padStart(2, '0')
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/* ---------------- 一、时间偏移表 ---------------- */
const DAY_REL = { 大前天: -3, 前天: -2, 昨天: -1, 今天: 0, 明天: 1, 后天: 2, 大后天: 3, 今日: 0, 昨日: -1, 明日: 1 }
const WEEK_REL = { 上周: -7, 上星期: -7, 上礼拜: -7, 上上周: -14, 这周: 0, 本周: 0, 这星期: 0, 下周: 7, 下星期: 7, 下礼拜: 7, 下下周: 14 }

// 解析相对时间：支持「昨天的昨天」这种累加，以及月底/月初/季末
export function resolveRelative(text, nowIso) {
  if (!text) return null
  const now = nowIso ? new Date(nowIso) : new Date()
  if (isNaN(now.getTime())) return null
  const s = String(text)
  const out = { text: s, offsets: [], date: null, note: '' }

  // 1) 连续「X的Y」：均为天级相对词时累加
  const parts = s.split(/的/).map((x) => x.trim()).filter(Boolean)
  if (parts.length > 1 && parts.every((p) => p in DAY_REL)) {
    const off = parts.reduce((a, p) => a + DAY_REL[p], 0)
    out.offsets.push(off)
    out.note = `${parts.join('的')}=今天${off >= 0 ? '+' : ''}${off}天`
    out.date = fmt(new Date(now.getTime() + off * DAY))
    return out
  }

  // 2) 单层天级（长词优先，防「大后天」被「后天」截走）
  for (const [k, v] of Object.entries(DAY_REL).sort((a, b) => b[0].length - a[0].length)) {
    if (s.includes(k)) { out.offsets.push(v); out.note = `${k}=今天${v >= 0 ? '+' : ''}${v}天`; out.date = fmt(new Date(now.getTime() + v * DAY)); return out }
  }
  // 3) 周级
  for (const [k, v] of Object.entries(WEEK_REL).sort((a, b) => b[0].length - a[0].length)) {
    if (s.includes(k)) { out.offsets.push(v); out.note = `${k}=今天${v >= 0 ? '+' : ''}${v}天`; out.date = fmt(new Date(now.getTime() + v * DAY)); return out }
  }
  // 4) 月级
  if (/下+个?月/.test(s)) {
    const n = (s.match(/下/g) || []).length
    const d = new Date(now); d.setMonth(d.getMonth() + n)
    out.note = `下${n > 1 ? n : ''}个月`; out.date = fmt(d); return out
  }
  if (/上个?月/.test(s)) {
    const d = new Date(now); d.setMonth(d.getMonth() - 1)
    out.note = '上个月'; out.date = fmt(d); return out
  }
  // 5) 月底/月初/季末
  if (/月底|月末/.test(s)) {
    const d = new Date(now.getFullYear(), now.getMonth() + 1, 0)
    out.note = '月底'; out.date = fmt(d); return out
  }
  if (/月初/.test(s)) {
    const d = new Date(now.getFullYear(), now.getMonth(), 1)
    out.note = '月初'; out.date = fmt(d); return out
  }
  if (/季末|季度末/.test(s)) {
    const q = Math.floor(now.getMonth() / 3)
    const d = new Date(now.getFullYear(), q * 3 + 3, 0)
    out.note = '季末'; out.date = fmt(d); return out
  }
  return null
}

/* ---------------- 二、族谱表 ---------------- */
// 父F 母M 子S 女D 夫H 妻W 兄B 姐Z
const KIN_WORD = {
  爸爸: 'F', 父亲: 'F', 爸: 'F', 妈妈: 'M', 母亲: 'M', 妈: 'M',
  儿子: 'S', 女儿: 'D', 老公: 'H', 丈夫: 'H', 老婆: 'W', 妻子: 'W', 媳妇: 'W',
  哥哥: 'B', 弟弟: 'B', 姐姐: 'Z', 妹妹: 'Z',
  爷爷: 'FF', 奶奶: 'FM', 外公: 'MF', 外婆: 'MM', 姥爷: 'MF', 姥姥: 'MM',
  孙子: 'SS', 孙女: 'SD', 外孙: 'DS', 外孙女: 'DD',
  岳父: 'WF', 岳母: 'WM', 公公: 'HF', 婆婆: 'HM',
  伯父: 'FB', 伯伯: 'FB', 叔叔: 'FB', 姑姑: 'FZ', 舅舅: 'MB', 姨: 'MZ', 姨妈: 'MZ',
  侄子: 'BS', 侄女: 'BD', 外甥: 'ZS', 外甥女: 'ZD',
  儿媳: 'SW', 女婿: 'DH', 小舅子: 'WB', 小姨子: 'WZ',
}
const KIN_CHAIN = {
  FF: '爷爷', FM: '奶奶', MF: '外公', MM: '外婆',
  SS: '孙子', SD: '孙女', DS: '外孙', DD: '外孙女',
  WF: '岳父', WM: '岳母', HF: '公公', HM: '婆婆',
  FB: '伯父/叔叔', FZ: '姑姑', MB: '舅舅', MZ: '姨',
  BS: '侄子', BD: '侄女', ZS: '外甥', ZD: '外甥女',
  SW: '儿媳', DH: '女婿', WB: '小舅子', WZ: '小姨子',
}

// 解析「爸爸的爸爸」「X 的妈妈 的 爸爸」→ 标准称呼
const KIN_KEYS = Object.keys(KIN_WORD).sort((a, b) => b.length - a.length)
const KIN_SCAN = new RegExp(`(?:${KIN_KEYS.join('|')})(?:的(?:${KIN_KEYS.join('|')})){0,2}`, 'g')
export function findKinship(text) {
  const out = []
  for (const m of String(text || '').match(KIN_SCAN) || []) {
    const r = resolveKinship(m)
    if (r && r.code) out.push(r)
  }
  return out
}
export function resolveKinship(text) {
  if (!text) return null
  const parts = String(text).replace(/[的\s]/g, ' ').split(/\s+/).filter(Boolean)
  if (parts.length < 2) return null
  const codes = []
  for (const p of parts) {
    const c = KIN_WORD[p]
    if (!c) return null
    if (c.length > 1 && codes.length === 0) return { text, code: c, name: KIN_CHAIN[c] || text }
    codes.push(c)
  }
  const code = codes.join('')
  return { text, code, name: KIN_CHAIN[code] || `（未收录）${codes.map((c) => ({ F: '父', M: '母', S: '子', D: '女', H: '夫', W: '妻', B: '兄', Z: '姐' }[c] || c)).join('的')}` }
}

/* ---------------- 三、单位换算表 ---------------- */
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
export function parseCN(s) {
  if (!s) return null
  const t = String(s).trim()
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t)
  if (t === '半') return 0.5
  let base = null
  let half = 0
  let rest = t
  if (rest.endsWith('半')) { half = 0.5; rest = rest.slice(0, -1) }
  if (/^\d+(\.\d+)?$/.test(rest)) base = Number(rest)
  else if (rest === '十') base = 10
  else if (/^[一二两三四五六七八九]十[一二三四五六七八九]?$/.test(rest)) {
    const i = rest.indexOf('十')
    base = CN_DIGIT[rest[0]] * 10 + (rest.length > i + 1 ? CN_DIGIT[rest[i + 1]] : 0)
  } else if (/^[一二两三四五六七八九]百[一二三四五六七八九十]*$/.test(rest)) {
    const i = rest.indexOf('百')
    base = CN_DIGIT[rest[0]] * 100 + (rest.length > i + 1 ? (parseCN(rest.slice(i + 1)) || 0) : 0)
  } else if (/^[一二两三四五六七八九]$/.test(rest)) base = CN_DIGIT[rest]
  else if (rest === '') base = 0
  if (base == null) return null
  return base + half
}

const UNIT = {
  斤: { dim: 'weight', to: 0.5, base: '公斤' }, 公斤: { dim: 'weight', to: 1, base: '公斤' }, 千克: { dim: 'weight', to: 1, base: '公斤' }, 克: { dim: 'weight', to: 0.001, base: '公斤' }, 两: { dim: 'weight', to: 0.05, base: '公斤' },
  元: { dim: 'money', to: 1, base: '元' }, 块: { dim: 'money', to: 1, base: '元' }, 块钱: { dim: 'money', to: 1, base: '元' }, 角: { dim: 'money', to: 0.1, base: '元' }, 毛: { dim: 'money', to: 0.1, base: '元' }, 分: { dim: 'money', to: 0.01, base: '元' },
  天: { dim: 'time', to: 1, base: '天' }, 周: { dim: 'time', to: 7, base: '天' }, 星期: { dim: 'time', to: 7, base: '天' }, 个月: { dim: 'time', to: 30, base: '天' }, 小时: { dim: 'time', to: 1 / 24, base: '天' }, 分钟: { dim: 'time', to: 1 / 1440, base: '天' },
}

// 数值+单位 → 规范化（公斤/元/天）
export function normalizeUnit(numText, unit) {
  const u = UNIT[unit]
  const n = parseCN(numText)
  if (!u || n == null) return null
  return { raw: `${numText}${unit}`, dim: u.dim, value: n * u.to, base: u.base }
}

/* ---------------- 四、别名表 ---------------- */
// 内置少量；可在 data/aliases.json 追加 {"群主":"米萨","团子":"汤团"}
const ALIAS_DEFAULT = { 团子: '汤团', 朵儿: '米朵', 饮水机: '猫饮水机' }
export function loadAliases(file) {
  try {
    if (!file) return { ...ALIAS_DEFAULT }
    return { ...ALIAS_DEFAULT, ...JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch { return { ...ALIAS_DEFAULT } }
}
export function canonicalName(name, alias) {
  const a = alias || ALIAS_DEFAULT
  for (const [k, v] of Object.entries(a)) if (name === k || name === v) return v
  return name
}

/* ---------------- 五、否定/反义 ---------------- */
const NEG_PREFIX = /[不没未别甭无]/g
export function isNegated(text, spanStart) {
  if (!text || spanStart == null || spanStart <= 0) return false
  return /[不没未别甭无]$/.test(text.slice(Math.max(0, spanStart - 3), spanStart))
}
const ANTONYM = [['喜欢', '不喜欢'], ['去', '没去'], ['还', '没还'], ['说', '没说'], ['修好', '没修好'], ['行', '不行'], ['可以', '不可以'], ['搬', '没搬'], ['买', '没买'], ['去成', '没去成']]
export function findNegations(text) {
  const out = []
  for (const [pos, neg] of ANTONYM) if (text.includes(neg)) out.push({ word: neg, base: pos, negated: true })
  return out
}

/* ---------------- 六、事件抽取（谁+动作+对象） ---------------- */
const VERBS = ['说', '讲', '问', '答应', '决定', '打算', '计划', '买了', '买', '卖了', '卖', '借', '借了', '还', '还了', '垫', '转', '给', '给了', '送', '送了', '寄', '寄了', '搬', '搬了', '搬走', '辞职', '换', '换了', '修', '修了', '装', '装了', '领', '领了', '交', '交了', '付', '付了', '收', '收了', '考', '报名', '约', '约了', '取消', '退', '退了', '丢', '丢了', '找', '洗', '喂', '喂了', '带', '带了', '接', '回', '去', '来', '陪']
export function extractEvents(text) {
  const out = []
  const s = String(text || '')
  const re = /([\u4e00-\u9fa5]{1,4})?(打算|计划|决定|答应过|答应|说好|要)?(把)?([\u4e00-\u9fa5]{0,10})(买了|买|卖了|卖|借|还|垫|转|寄|搬|辞职|换|修|装|领|交|付|约|取消|退|丢|喂|带|送|给)([\u4e00-\u9fa5]{0,12})/g
  let m
  while ((m = re.exec(s))) {
    const verb = m[5]
    if (!VERBS.includes(verb)) continue
    out.push({
      who: (m[1] || '').replace(/(借了|借|还了|还|买了|买|卖了|卖|交了|交|给了|给|送了|送|寄了|寄|搬了|搬|换了|换|修了|修|装了|装|领了|领|付了|付|收了|收|退了|退|丢了|丢|带了|带|喂了|喂|约了|约)$/, '').trim() || null,
      modal: m[2] || null,
      obj: (m[4] || '').trim() || null,
      verb,
      what: (m[6] || '').trim() || null,
      done: /了|过/.test(verb) || /已经|已|刚|现在/.test((m[6] || '') + (m[2] || '')),
      text: m[0],
    })
  }
  return out
}

/* ---------------- 七、时间轴排序 ---------------- */
export function sortTimeline(items) {
  return [...items].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))
}

/* ---------------- 八、资料充足闸 ---------------- */
// 答案里的数字/专名，有没有在证据里出现；缺的挑出来（供重答或改口）
export function checkSufficiency(answer, evidence) {
  const ev = String(evidence || '')
  const nums = [...String(answer || '').matchAll(/(\d+(?:\.\d+)?)\s*(斤|公斤|元|块|天|周|小时|分钟|岁|年|月|日|号|次|个|件|张)?/g)]
    .map((m) => m[0].trim())
  // 中文数字也算：八斤半、九千六、十号
  const cnNums = [...String(answer || '').matchAll(/[一二两三四五六七八九十百千万]+(?:斤|公斤|元|块|天|号|日|岁|个|成|折)/g)].map((m) => m[0])
  const allNums = [...nums, ...cnNums]
  const names = [...String(answer || '').matchAll(/[\u4e00-\u9fa5]{2,4}(?=说|借|问|去|买|搬|住|上班|的)/g)].map((m) => m[0])
  const missNums = [...new Set(allNums)].filter((n) => {
    if (!n) return false
    if (ev.includes(n)) return false
    const digits = n.replace(/[^\d.]/g, '')
    return digits ? !ev.includes(digits) : true
  })
  const missNames = [...new Set(names)].filter((n) => n && !ev.includes(n))
  return { ok: missNums.length === 0 && missNames.length === 0, missNums, missNames }
}
