// 出错当场修 · 世界给的候选只当线索，不自动猜（2026-12-15 master：不要用猜的）
import assert from 'node:assert/strict'
import { parseUnknownCandidates, pickRepairCandidate } from './lib/err-repair.mjs'

let n = 0
const ok = (c, m) => { assert.ok(c, m); n++; console.log('ok', n, m) }

ok(pickRepairCandidate('qiantan', ['qiangsheng-fish', 'seafood', 'milk-tea']) === '', '候选不自动挑（qiantan）')
ok(pickRepairCandidate('milk-tea', ['milk-tea', 'seafood']) === '', '就算完全一样也不自动重发，交会话核对')
ok(pickRepairCandidate('milktea', ['milk-tea', 'seafood']) === '', '像也不猜')

const cands = parseUnknownCandidates('E_UNKNOWN：你是不是想找：qiangsheng-fish、milk-tea')
ok(cands.length === 2, '仍能把世界给的 slug 候选记进日志')

console.log(`\n${n}/${n} 通过`)
