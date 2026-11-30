/**
 * _realfold-check.mjs —— 用真实会话文件做**只读**核验（不写会话、不动 shared/）
 *
 * 跑法：node _realfold-check.mjs [会话文件] [占用%]
 * 默认读当前会话的 session.v4.jsonl.zstd，按 72% 模拟触发。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decodeZstdFrames, scanSessionFile } from './lib/meter.mjs'
import {
  planFoldRounds, renderArchiveDoc, renderCard, BLOCK_TITLES, collectConclusions,
} from './lib/fold-rounds.mjs'

const file = process.argv[2] || 'C:\\Users\\Administrator\\.dsh\\sessions\\--C-Users-Administrator-.dsh-im--\\session-d70c491e-6e62-4021-9645-3df4b876cf7a\\session.v4.jsonl.zstd'
const pct = Number(process.argv[3]) || 72
const text = decodeZstdFrames(fs.readFileSync(file))
const rows = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
const scan = scanSessionFile(file)
console.log(`会话文件：${path.basename(path.dirname(file))}`)
console.log(`事件 ${rows.length} 条 · 窗口 ${scan.window} · 最后 usage ${scan.tokens}`)

let compaction = 0
for (const row of rows) if (row.type === 'compaction/end' || row.type === 'compaction/summary') compaction++
console.log(`平台压缩事务标记：${compaction} 个`)

const entries = []
const kindOf = (m) => {
  if (!m || typeof m !== 'object') return 'other'
  if (m.role === 'system') return 'system'
  if (m.role === 'developer') return 'injected'
  if (m.role === 'tool') return 'tool'
  if (m.role === 'assistant') return Array.isArray(m.content) && m.content.some(b => b && (b.type === 'tool-call' || b.type === 'tool_call')) ? 'assistant-tool' : 'assistant'
  if (m.role === 'user') return m.source && m.source.kind === 'user' ? 'user' : 'injected'
  return 'other'
}
for (let i = 0; i < rows.length; i++) {
  const row = rows[i]
  if (row.type !== 'user/message' && row.type !== 'assistant/message') continue
  // 真实日志：user/message 的 data 就是消息本身；assistant/message 是 data.message
  const m = row.type === 'user/message' ? row.data : (row.data && row.data.message)
  const kind = kindOf(m)
  if (kind !== 'user' && kind !== 'assistant') continue
  entries.push({ seq: i, event: row, message: m })
}
console.log(`真对话消息：${entries.length} 条（user ${entries.filter(e => kindOf(e.message) === 'user').length} / assistant ${entries.filter(e => kindOf(e.message) === 'assistant').length}）`)

const plan = planFoldRounds(entries, {
  pct, window: scan.window || 1048576, tokens: scan.tokens || 0,
  keepRecentRounds: 8, foldMaxRounds: 8, needChars: 0,
})
console.log(`\n触发：${plan.qualified ? '是' : '否'}（${plan.reason || `占用 ${pct}% ≥ 65%`}）`)
console.log(`轮次总数 ${plan.rounds.length}，保留最近 ${plan.keepRounds.length} 轮（第 ${plan.keepRounds[0]?.index ?? '-'} 轮起），最后一条 user 在 seq ${plan.lastUserIdx >= 0 ? entries[plan.lastUserIdx]?.seq : '-'}`)
if (!plan.qualified) process.exit(0)
const first = plan.selected[0]
const last = plan.selected[plan.selected.length - 1]
console.log(`选中第 ${first.index}–${last.index} 轮（${plan.selected.length} 轮，seq ${first.seqStart}–${last.seqEnd}），释放约 ${plan.freedChars} 字，估算 ${pct}% → ${plan.estimatedAfterPct}%`)
console.log(`其中流水账轮次：${plan.selected.filter(r => r.chitchat).length}`)

const card = renderCard({ plan, file: '<tmp>/folds/fold-x.md', rawFile: '<tmp>/folds/fold-x.raw.md', config: { keepRecentRounds: 8 } })
console.log(`\n卡片 ${card.length} 字（上限 600）：\n${card}`)

const doc = renderArchiveDoc({ plan, sessionId: path.basename(path.dirname(file)).replace(/^session-/, ''), at: Date.now(), rawFile: 'fold-x.raw.md' })
const missing = BLOCK_TITLES.filter(t => !doc.includes(`### ${t}`))
console.log(`\n归档文档 ${doc.length} 字 · 8 块缺失：${missing.length ? missing.join('、') : '无'}`)
console.log(`每轮块数校验：${plan.selected.length} 轮 × 8 块 = ${(doc.match(/### /g) || []).length} 个区块标题`)
console.log(`关键结论（卡片用）：\n${collectConclusions(plan).map(c => `- ${c}`).join('\n') || '- （无）'}`)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'real-fold-'))
const out = path.join(tmp, 'doc.md')
fs.writeFileSync(out, doc, 'utf8')
console.log(`\n样本文档写到临时目录（只读核验用，不进 shared/）：${out}`)
console.log('开头 30 行：')
console.log(doc.split('\n').slice(0, 30).join('\n'))
