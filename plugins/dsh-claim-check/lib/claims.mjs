/**
 * 从一段助手输出里挑出「可自动核」的断言，并去核。
 *
 * 只收两类（2026-12-14 定，宁可少收也别瞎判）：
 *   ① 重载声明：「要重载/需要重启才生效」——拿「插件是否比进程新」去核；
 *   ② 行数声明：「path 一共 N 行」——直接读文件数行。
 *
 * 其余一切（因果结论、预测、对错判断）**故意不碰**：机器判不了，
 * 硬判会把对的判成错的，比不判更坏。
 */
import { readFileSync } from 'node:fs'

/** 取助手消息里的纯文本（content 可能是字符串或块数组）。 */
export function textOf(message) {
  const c = message && message.content
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  const out = []
  for (const b of c) {
    if (b && typeof b.text === 'string') out.push(b.text)
    else if (b && typeof b.content === 'string') out.push(b.content)
  }
  return out.join('\n')
}

const RELOAD_RE = /(要|需要|得)(重载|重启|翻身)[^。\n]{0,12}?(才)?(会|能)?(生效|有效|用)/g
const LINES_RE = /([A-Za-z]:\\[^\s，。；、)）]+\.(?:mjs|js|ts|md|json|yml|yaml|ps1|py|log))[^\n]{0,10}?(?:一共|共|有)?\s*(\d[\d,]{0,7})\s*行/g

// 「元讨论」词：出现这些字的句子是在谈机制本身，不是在断言现状。
// 2026-12-14 master 定：这类放过，否则会把「事实表里写着别说要重载才生效」也算成错。
const META_RE = /(事实表|反查|规则|别说|别写|比如|举例|口径|判据|原文|模板|这句话)/
// 引号包住的也在谈原文（「要重载才生效」这种）。
const QUOTED_RE = /[「『"“][^」』"”]{0,40}(要|需要|得)(重载|重启)[^」』"”]{0,12}(生效|有效)[^」』"”]{0,10}[」』"”]/
// 现状语：带这些才是说「现在如何」，否则当计划/条件句放过。
const NOW_RE = /(已经|已|现在|当前|目前|实际)/

/** 挑出可核断言。 */
export function extractClaims(text) {
  const s = typeof text === 'string' ? text : ''
  const claims = []
  const seen = new Set()
  const push = (c) => {
    const k = c.kind + '|' + c.claim
    if (seen.has(k)) return // 同一段里重复说同一条，只算一次
    seen.add(k)
    claims.push(c)
  }
  const metaTalk = META_RE.test(s) || QUOTED_RE.test(s)
  let m
  RELOAD_RE.lastIndex = 0
  while ((m = RELOAD_RE.exec(s)) !== null) {
    // 元讨论（谈机制/谈原文）一律放过
    if (metaTalk) continue
    const claim = `${m[1]}${m[2]}才生效`
    // 只看句内：取该断言前后同一句，判断是「说现状」还是「说计划」
    const seg = s.slice(Math.max(0, m.index - 40), Math.min(s.length, m.index + 40))
    if (!NOW_RE.test(seg)) continue
    push({ kind: 'reload', claim, at: m.index })
  }
  LINES_RE.lastIndex = 0
  while ((m = LINES_RE.exec(s)) !== null) {
    push({ kind: 'lines', claim: `${m[1]} 有 ${m[2]} 行`, file: m[1], said: Number(String(m[2]).replace(/,/g, '')), at: m.index })
  }
  return claims
}

function countLines(file) {
  try {
    const t = readFileSync(file, 'utf8')
    if (!t) return 0
    return t.split(/\r?\n/).length - (t.endsWith('\n') ? 1 : 0)
  } catch {
    return null
  }
}

/**
 * 核一组断言。
 * @param {Array} claims extractClaims 的结果
 * @param {{ stale: string[] }} plugins scanPlugins 的结果
 * @returns {Array<{claim:string, fact:string, ok:boolean}>}
 */
export function verifyClaims(claims, plugins) {
  const stale = (plugins && plugins.stale) || []
  const out = []
  for (const c of claims || []) {
    if (c.kind === 'reload') {
      if (stale.length === 0) {
        out.push({ claim: c.claim, fact: '实际全已加载，不需要重载', ok: false })
      } else {
        out.push({ claim: c.claim, fact: `确实有 ${stale.length} 个要重载（${stale.slice(0, 3).join('、')}）`, ok: true })
      }
      continue
    }
    if (c.kind === 'lines') {
      const real = countLines(c.file)
      if (real === null) out.push({ claim: c.claim, fact: '文件读不到，核不了', ok: false })
      else if (real === c.said) out.push({ claim: c.claim, fact: `核对一致（${real} 行）`, ok: true })
      else out.push({ claim: c.claim, fact: `实际 ${real} 行`, ok: false })
    }
  }
  return out
}

// 2026-12-15 master 定：说了「换了/穿上/摘了」必须跟 world_now 的当前穿着对得上
// （治睡觉时 world_update 被拒、嘴上却说家居服换好了）。
const OUTFIT_ITEM_RE = /(家居服|睡衣|卫衣|毛衣|棉服|外套|羽绒服|长裤|裙子|帽子|围巾|手套|项链|手链|发卡)/g
const WEAR_CLAIM_RE = /(换上了|换上|换好了|换好|穿上了|穿上|换成[了]?|戴着)/g
const TAKE_OFF_CLAIM_RE = /(摘了|摘掉|摘下来|脱了|脱掉)/g

/** 从 world_now 原文取「穿着：」那一行。 */
export function wornLine(nowText) {
  const m = String(nowText || '').match(/穿着：([^\n]+)/)
  return m ? m[1] : ''
}

/**
 * 核「换衣/摘配饰」声明。返回不符项（ok:true 的不回）。
 * @param {string} text 助手这句话
 * @param {string} nowText 最近一次 world_now 原文（没有就传空，核不了不判）
 */
export function verifyOutfitClaims(text, nowText) {
  const s = typeof text === 'string' ? text : ''
  const worn = wornLine(nowText)
  if (!s || !worn) return []
  const bad = []
  const sentences = s.split(/[。！？\n]/)
  for (const sent of sentences) {
    if (/没换|没穿|没摘|被拒|没成/.test(sent)) continue
    const items = sent.match(OUTFIT_ITEM_RE) || []
    if (!items.length) continue
    for (const item of items) {
      // 配饰类：说摘了，world_now 的穿着行里就不该还出现它
      const isAcc = /(帽子|围巾|手套|项链|手链|发卡)/.test(item)
      const saidOff = TAKE_OFF_CLAIM_RE.test(sent)
      const saidOn = WEAR_CLAIM_RE.test(sent)
      if (isAcc && saidOff && worn.includes(item)) {
        bad.push({ claim: `说${item}摘了`, fact: `world_now 里还戴着${item}`, ok: false })
      }
      if (saidOn && !saidOff && !worn.includes(item)) {
        bad.push({ claim: `说换上了${item}`, fact: `world_now 穿着里没有${item}`, ok: false })
      }
    }
  }
  return bad
}
