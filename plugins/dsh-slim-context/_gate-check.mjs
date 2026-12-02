// 临时探针：验折叠闸（占用线 / 平台压缩前置 / 配对闸）。只读，不写日志。
import { planFoldRounds, buildRounds, _internals } from './lib/fold-rounds.mjs'

function makeEntries() {
  const out = []
  let seq = 1
  for (let r = 1; r <= 6; r += 1) {
    out.push({ seq: seq++, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `第 ${r} 轮的问题：${'这是一段比较长的对话正文，用来验证折叠闸能不能拦住不该折的情况。'.repeat(6)}` }] } })
    out.push({ seq: seq++, message: { role: 'assistant', content: [{ type: 'text', text: `第 ${r} 轮的回答：${'结论一是要按顺序压，结论二是先平台压再折叠。'.repeat(6)}` }] } })
  }
  return out
}

const entries = makeEntries()
const cfg = { enabled: true, foldTriggerPct: 65, foldAbsolutePct: 72, keepRecentRounds: 1, foldMaxRounds: 8, foldCardMaxChars: 600, foldMaxSentences: 8, foldTargetPct: 40 }
const cases = [
  { pct: 50, compaction: false },
  { pct: 66, compaction: false },
  { pct: 66, compaction: true },
  { pct: 75, compaction: false },
]
const results = cases.map(({ pct, compaction }) => {
  const plan = planFoldRounds(entries, { ...cfg, pct, hadCompaction: compaction, window: 100000, tokens: 10000, minSeq: -1 })
  const chosen = plan.selected || []
  const pair = chosen.length
    ? _internals.pairCoverage(entries, chosen[0].startIdx, chosen[chosen.length - 1].endIdx)
    : { ok: true }
  const covered = chosen.length
    ? chosen.reduce((sum, s) => {
      let n = 0
      for (let i = s.startIdx; i <= s.endIdx && i < entries.length; i += 1) {
        n += JSON.stringify(entries[i]?.message || {}).length
      }
      return sum + n
    }, 0)
    : 0
  return { pct, compaction, qualified: plan.qualified, reason: plan.reason || '', selected: chosen.length, coveredChars: covered, pairsOk: pair.ok, pairReason: pair.reason || '' }
})

console.log(JSON.stringify({ rounds: buildRounds(entries).length, cases: results }, null, 1))
