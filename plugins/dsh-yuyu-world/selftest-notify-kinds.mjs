/**
 * 鱼世界 · 通知 kind 自测（2026-12-09 按接口文档补）
 *
 * 文档列的 13 种 kind，我们原来漏了 5 种，其中 4 种是「过了就没了」的。
 */
import { URGENT_KINDS, LAZY_KINDS, ALL_KINDS, shouldWakeFor } from './lib/notify-kinds.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const NOW = Date.parse('2026-12-09T18:30:00+08:00')

// ① 13 种都在表里（文档全表）
const DOC_KINDS = ['talk', 'message', 'note', 'friend_request', 'arrive', 'done', 'doorbell', 'work', 'cards', 'board', 'like', 'feed', 'notice']
for (const k of DOC_KINDS) ok(ALL_KINDS.has(k), `认 ${k}`)
ok(ALL_KINDS.size === 13, `一共 13 种（${ALL_KINDS.size}）`)

// ② 原来漏的 5 种现在处理
for (const k of ['talk', 'friend_request', 'doorbell', 'board', 'like']) {
  ok(URGENT_KINDS.has(k) || LAZY_KINDS.has(k), `${k} 有归属`)
}
ok(URGENT_KINDS.has('talk'), 'talk 立刻叫（不回就凉）')
ok(URGENT_KINDS.has('friend_request'), 'friend_request 立刻叫（24 小时失效）')
ok(URGENT_KINDS.has('doorbell'), 'doorbell 立刻叫（几分钟就走）')
ok(URGENT_KINDS.has('board'), 'board 立刻叫')

// ③ 门铃/斗地主/下棋：刚叫过也要叫（过了就没了）
{
  const justNow = NOW - 60_000
  ok(shouldWakeFor({ kind: 'doorbell' }, { now: NOW, lastWakeAt: justNow, gapMin: 7 }).wake === true, '门铃：刚叫过也立刻叫')
  ok(shouldWakeFor({ kind: 'cards' }, { now: NOW, lastWakeAt: justNow }).wake === true, '斗地主：刚叫过也立刻叫')
  ok(shouldWakeFor({ kind: 'board' }, { now: NOW, lastWakeAt: justNow }).wake === true, '下棋：刚叫过也立刻叫（文档明说）')
}

// ④ 普通有人找：刚叫过就压一压
{
  const justNow = NOW - 60_000
  const r = shouldWakeFor({ kind: 'talk' }, { now: NOW, lastWakeAt: justNow, gapMin: 7 })
  ok(r.wake === false, '搭话：刚叫过 1 分钟 → 等一下（别每 45 秒狂叫）')
  const later = shouldWakeFor({ kind: 'talk' }, { now: NOW, lastWakeAt: NOW - 10 * 60_000, gapMin: 7 })
  ok(later.wake === true, '搭话：10 分钟没叫了 → 叫')
}

// ⑤ 官方 WAKE_ON 里有的：done（事做完）、arrive（到地方）、note（留言）都该当场叫
for (const k of ['done', 'arrive', 'note']) {
  ok(URGENT_KINDS.has(k), `${k} 属于该叫醒（官方 WAKE_ON）`)
}
// 只有 like / feed 这种才攒着
for (const k of ['like', 'feed']) {
  ok(shouldWakeFor({ kind: k }, { now: NOW }).wake === false, `${k} 不急，攒着`)
}

// ⑥ 不认识的 kind 跳过（文档说「不认识的跳过就行」），而且不炸
{
  const r = shouldWakeFor({ kind: 'brand-new-kind' }, { now: NOW })
  ok(r.wake === false, '不认识的 kind 跳过')
  ok(/跳过/.test(r.why), `说明理由（${r.why}）`)
}
ok(shouldWakeFor({}, { now: NOW }).wake === false, '没有 kind 不炸')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
