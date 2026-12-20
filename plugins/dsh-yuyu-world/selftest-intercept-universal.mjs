// 自测：鱼世界自动链路发出的动作也要过通用拦截库（dsh-claim-check/lib/intercepts.mjs）。
// 验证 mcp-call.sendMcpCall 命中规则时不外发、返回 [E_RULE] 失败串，放行的照常发。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMcpCall } from './lib/mcp-call.mjs'

let pass = 0, fail = 0
const ok = (name, cond) => { if (cond) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-intercept-'))
const rulesFile = path.join(tmp, 'intercepts.json')
fs.writeFileSync(rulesFile, JSON.stringify({
  version: 1, rulesVersion: 2,
  rules: [
    { id: 'T1', level: 'P0', title: 'world_go 禁地', check: 'tool-regex', regex: 'world_go.*forbidden', message: '不能去 forbidden', enabled: true },
  ],
}), 'utf8')

const sent = []
const deps = {
  HOME: tmp,
  YUYU_DIR: tmp,
  WORKSPACE_DIR: tmp,
  mcp: { ready: true, nextId: 1, sessionId: 'test' },
  postRpc: async (req) => { sent.push(req); return { result: { content: [{ type: 'text', text: 'ok' }] } } },
  initialize: async () => {},
  bootLog: () => {},
  readWake: () => ({}),
  saveWake: () => {},
  nowShared: { text: '', at: 0 },
  NOW_SHARED_MS: 15_000,
  nowCache: new Map(),
  interceptFile: rulesFile,
  flushPendingConditions: () => {},
  writeWorldMemoryLine: () => {},
  autoLedgerFromReceipt: () => {},
  readSnapshot: () => ({}),
  autoSellStep: async () => {},
  autoSellBusy: false,
  harvestChargePoints: async () => {},
}
const sendMcpCall = createMcpCall(deps)

// 1) tool-regex 命中：不发、返回 [E_RULE]，且不抛异常
let blockedOut = null
try {
  blockedOut = await sendMcpCall('world_go', { place: 'forbidden-place' })
} catch (e) {
  blockedOut = 'THREW:' + String(e?.message || e)
}
ok('world_go 命中拦截库被拦（返回 [E_RULE] 失败串）', typeof blockedOut === 'string' && blockedOut.includes('[E_RULE]') && blockedOut.includes('拦截库'))
ok('被拦的动作没有真的发给世界（postRpc 调用 0 次）', sent.length === 0)

// 2) 没命中的普通查询照常发出去
let okOut = ''
try { okOut = await sendMcpCall('world_now', {}) } catch (e) { okOut = 'THREW:' + String(e?.message || e) }
ok('没命中的 world_now 照常发出并拿到回执', okOut === 'ok' && sent.length === 1 && sent[0]?.params?.name === 'world_now')

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
