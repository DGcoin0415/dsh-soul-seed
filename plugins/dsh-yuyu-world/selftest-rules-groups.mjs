/**
 * 鱼世界 · 规则分组自测（2026-12-16，改动单 1-1）
 *
 * 为什么要有：分组原来是按下标写的，已经整体错位——跑单 5/7 空、钓鱼 2/2 空、上班 2/2 空、
 * 社交 1/1 空，另 8 条非空规则（出门/记账/派活/命令节奏/记台账/交通优先级/上下楼/当场落桥）
 * 一次都没注入过。改成 key 之后，这两条必须钉死：
 *  ① 每组声明的 key 都能解析到规则（不空挂）；
 *  ② 每条非空规则至少属于一组（不落空）。
 */
import { YUYU_RULES, RULE_KEYS, RULE_INDEX, RULE_GROUPS, buildRulesFor } from './lib/rules.mjs'
import { YUYU_RULES_COMPACT } from './lib/rules-compact.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const nonEmpty = YUYU_RULES.map((t, i) => (String(t || '').trim() ? i : -1)).filter((i) => i >= 0)

ok(nonEmpty.length === RULE_INDEX.size, `每条非空规则都有 key（${nonEmpty.length} 条 / key ${RULE_INDEX.size} 个）`)
ok(RULE_KEYS.filter(Boolean).length === RULE_INDEX.size, 'key 不重复')
ok(YUYU_RULES_COMPACT.length === YUYU_RULES.length, `压缩库与正本等长（${YUYU_RULES_COMPACT.length} vs ${YUYU_RULES.length}）`)

// ① 每组 key 都解析得到
for (const [g, keys] of Object.entries(RULE_GROUPS)) {
  const bad = keys.filter((k) => !RULE_INDEX.has(k))
  ok(bad.length === 0, `组「${g}」key 全部解析得到（${keys.length} 条）${bad.length ? ' 坏 key：' + bad.join(',') : ''}`)
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i)
  ok(dup.length === 0, `组「${g}」内部无重复 key`)
}

// ② 每条非空规则至少进一组
const used = new Set(Object.values(RULE_GROUPS).flat())
const missing = nonEmpty.filter((i) => !used.has(RULE_KEYS[i]))
ok(missing.length === 0, `每条非空规则至少属一组${missing.length ? '（缺：' + missing.map((i) => `${i}/${RULE_KEYS[i]}`).join(',') + '）' : ''}`)

// ③ 原 8 条从未注入的规则现在真的进了组
const ONCE_MISSED = ['outing', 'bookkeeping', 'delegate', 'cmdRhythm', 'placeLedger', 'transport', 'floorMove', 'bridgeNow']
for (const k of ONCE_MISSED) ok(used.has(k) && RULE_INDEX.has(k), `曾漏注入的规则已进组：${k}`)

// ④ 事件组真的能拼出对应正文（钓鱼/上班/社交 以前是空的）
const cases = [
  ['钓鱼', '挂竿守着'],
  ['上班', '班上来活了'],
  ['社交', '想发动态就发'],
  ['跑单', '送完就近看下一单'],
]
for (const [g, needle] of cases) {
  const out = buildRulesFor([g])
  ok(out.includes(needle), `组「${g}」拼进正文：${needle}`)
}

// ⑤ 每组条数 == 声明条数（解析后不丢）
for (const [g, keys] of Object.entries(RULE_GROUPS)) {
  const got = keys.filter((k) => RULE_INDEX.has(k)).length
  ok(got === keys.length, `组「${g}」解析条数 ${got} == 声明 ${keys.length}`)
}

console.log(`\n规则分组自测：${pass} 过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)