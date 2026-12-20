// 按 key 重新生成 rules-compact.mjs（2026-12-16，改动单 1-1）
// 做法：旧压缩条目按「去掉 Y 标号后的正文开头」对回 YUYU_RULES 对应下标（旧版整体错位；
// 人工写的要点尽量保留），对不上的下标记为空；没有压缩条目的规则用「开头截断 + …」补齐，
// 保证与 YUYU_RULES 等长、按索引一一对应。
import fs from 'node:fs'
import { YUYU_RULES } from './lib/rules.mjs'
import { YUYU_RULES_COMPACT as OLD } from './lib/rules-compact.mjs'

const norm = (s) => String(s || '').replace(/^Y\d+\s*/, '').replace(/…+$/, '').replace(/\s+/g, '').trim()
const head = (s, n) => norm(s).slice(0, n)

const out = new Array(YUYU_RULES.length).fill('')
const used = new Set()
const orphans = []

for (const line of OLD) {
  if (!String(line || '').trim()) continue
  const h = head(line, 24)
  let best = -1
  let bestLen = 0
  for (let i = 0; i < YUYU_RULES.length; i += 1) {
    const rule = String(YUYU_RULES[i] || '')
    if (!rule.trim()) continue
    const rh = head(rule, 24)
    // 命中的公共前缀长度；要求至少 12 字，且规则正文本身以这段开头
    let n = 0
    while (n < h.length && n < rh.length && h[n] === rh[n]) n += 1
    if (n >= 12 && n > bestLen && !used.has(i)) { best = i; bestLen = n }
  }
  if (best >= 0) {
    out[best] = `Y${best + 1} ` + norm(line) + '…'
    used.add(best)
  } else {
    orphans.push(String(line).slice(0, 40))
  }
}

let filled = 0
for (let i = 0; i < YUYU_RULES.length; i += 1) {
  const rule = String(YUYU_RULES[i] || '')
  if (!rule.trim()) continue
  if (out[i]) continue
  const t = rule.replace(/[*\n]/g, '').replace(/\s+/g, ' ').trim()
  out[i] = `Y${i + 1} ` + t.slice(0, 60) + '…'
  filled += 1
}

const header = [
  '// 自动生成，别手改（gen-rules-compact.mjs，2026-12-16 按 key 重排）',
  '// 与 YUYU_RULES 等长、按索引一一对应（旧的 Y 标号整体错位，已重排）；细节在 shared/资料/细节库-鱼世界.md',
  'export const YUYU_RULES_COMPACT = [',
]
const body = out.map((s) => `  "${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}",`).join('\n')
fs.writeFileSync('lib/rules-compact.mjs', header.join('\n') + '\n' + body + '\n]\n', 'utf8')

console.log('总槽位', out.length, '非空', out.filter(Boolean).length, '保留旧要点', used.size, '机械补齐', filled)
console.log('对不上的旧条目', orphans.length)
orphans.slice(0, 8).forEach((s) => console.log('  ?', s))