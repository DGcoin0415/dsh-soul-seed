import { setOwnerWakeController, wakeOwnerSession } from './lib/owner-wake.mjs'

let pass = 0, fail = 0
function ok(name, cond, extra = '') { if (cond) { pass++; console.log('  ok ' + name) } else { fail++; console.log('  FAIL ' + name + ' ' + extra) } }

// 1. 没有控制器 → 失败（调用方回落）
setOwnerWakeController(null)
let r = await wakeOwnerSession('session-abc', 'hi')
ok('无控制器 → ok:false', r.ok === false && r.reason === 'no-controller')

// 2. 有控制器 → resume + prompt 都调
const calls = []
setOwnerWakeController(() => ({
  resume: async (a) => { calls.push(['resume', a.sessionId]) },
  prompt: async (a) => { calls.push(['prompt', a.sessionId, a.content[0].text]) },
}))
r = await wakeOwnerSession('session-abc', '醒醒')
ok('有控制器 → ok:true 且 resume 收到 id', r.ok === true && calls[0][0] === 'resume' && calls[0][1] === 'session-abc')
ok('prompt 收到原文', calls[1] && calls[1][0] === 'prompt' && calls[1][2] === '醒醒')

// 3. resume 抛错（已经活着）仍继续 prompt
const calls2 = []
setOwnerWakeController(() => ({
  resume: async () => { throw new Error('already live') },
  prompt: async (a) => { calls2.push(a.sessionId) },
}))
r = await wakeOwnerSession('session-abc', 'x')
ok('resume 抛错不拦 prompt', r.ok === true && calls2[0] === 'session-abc')

// 4. prompt 抛错 → 失败（调用方回落）
setOwnerWakeController(() => ({ prompt: async () => { throw new Error('boom') } }))
r = await wakeOwnerSession('session-abc', 'x')
ok('prompt 失败 → ok:false 带原因', r.ok === false && /boom/.test(r.reason))

// 5. 空 id
setOwnerWakeController(() => ({ prompt: async () => {} }))
r = await wakeOwnerSession('', 'x')
ok('空 id → no-owner-id', r.ok === false && r.reason === 'no-owner-id')

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
