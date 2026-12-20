// selftest-folds.mjs — 折叠节点与检索的自测（临时目录，不碰真实数据）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendFold, searchFolds } from './lib/folds.mjs'
import { foldGateReason } from './lib/fold-rounds.mjs'
import { installOverflowRescue } from './lib/overflow.mjs'
import { platformGivenUp, recordPlatformOk } from './lib/platform-fail.mjs'

let pass = 0
let fail = 0
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '：' + extra : ''}`) }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-test-'))
const sid = 'session-test-12345678'
const handoff = [
  '# 交接',
  '- 把钓鱼比赛的饵补齐了，活虾两盒 78 贝',
  '- 插件 plugins/ 已推到仓库，commit 24816c2e',
  '- 还没做：npm 0.2.0 卡在 2FA',
].join('\n')

const at = Date.now()
const r1 = appendFold({ workspace: ws, sessionId: sid, handoffText: handoff, at, config: {} })
ok(r1.ok && r1.appended === true, '第一次写折叠节点成功', JSON.stringify(r1))
const foldFile = path.join(ws, 'shared', '折叠.md')
const text1 = fs.existsSync(foldFile) ? fs.readFileSync(foldFile, 'utf8') : ''
ok(/会话 .*｜压缩第 1 次/.test(text1), '节点带会话与第 1 次', text1.slice(0, 120))
ok(/摘要：/.test(text1) && /关键词：/.test(text1) && /原文：/.test(text1), '节点含摘要/关键词/原文三段')
ok(!text1.includes('npm 0.2.0 卡在 2FA\n- 还没做'), '摘要不整段抄交接')

const dup = appendFold({ workspace: ws, sessionId: sid, handoffText: handoff, at, config: {} })
ok(dup.ok && dup.appended === false, '同一时间戳不重复写', JSON.stringify(dup))
const countNodes = (fs.readFileSync(foldFile, 'utf8').match(/^- \[/gm) || []).length
ok(countNodes === 1, '文件里只有一条节点', String(countNodes))

const hits = searchFolds('钓鱼 活虾', { workspace: ws, limit: 5 })
const arr = Array.isArray(hits) ? hits : (hits && hits.hits) || []
ok(arr.length > 0, 'searchFolds 能命中折叠页', JSON.stringify(arr).slice(0, 200))

// 折叠门控：平台连续失败判废时，正文到触发线就折，不再死等平台 compact（2026-12-13）
const gateCfg = { foldTriggerPct: 70, foldAbsolutePct: 85 }
const givenUpGate = foldGateReason({ pctBody: 70, hasCompaction: false, givenUp: true, ...gateCfg })
ok(givenUpGate === '', 'platformGivenUp=true 时正文 70% 会折', givenUpGate || '(放行)')
const notGivenUpGate = foldGateReason({ pctBody: 70, hasCompaction: false, givenUp: false, ...gateCfg })
ok(/平台还没压过/.test(notGivenUpGate), '平台没压过又没判废时正文 70% 不折', notGivenUpGate)
const compactedGate = foldGateReason({ pctBody: 70, hasCompaction: true, givenUp: false, ...gateCfg })
ok(compactedGate === '', '平台压过后正文 70% 会折', compactedGate || '(放行)')
const belowTriggerGate = foldGateReason({ pctBody: 60, hasCompaction: true, givenUp: true, ...gateCfg })
ok(/触发线/.test(belowTriggerGate), '正文在触发线以下不折（判废也不折）', belowTriggerGate)
const forcedGate = foldGateReason({ pctBody: 60, force: true, hasCompaction: false, givenUp: false, ...gateCfg })
ok(forcedGate === '', 'force 跳过触发线照折', forcedGate || '(放行)')
ok(platformGivenUp('selftest-unknown-session') === false, '没有失败记录的会话不判废')

// 平台压缩传输失败（transport failed）：只记账、不触发强制压缩；2 次判废（2026-12-13）
let requestErrorHandler = null
let compacts = 0
installOverflowRescue(
  { on: (name, fn) => { if (name === 'agent/request-error') requestErrorHandler = fn } },
  { archiveDir: ws },
  { log: () => {}, forceCompact: async () => { compacts += 1; return { ok: true } } },
)
ok(typeof requestErrorHandler === 'function', '溢出抢救挂上 request-error')

const tsid = `selftest-transport-${Date.now()}`
const transportPayload = { agent: { session: { id: tsid } }, failure: { message: 'DeepSeek Messages transport failed' } }
let passedThrough = 0
await requestErrorHandler(transportPayload, () => { passedThrough += 1 })
ok(platformGivenUp(tsid) === false, '第一次 transport failed 只记 1 次，不判废')
await requestErrorHandler(transportPayload, () => { passedThrough += 1 })
ok(platformGivenUp(tsid) === true, '两次 transport failed → 判废 true')
ok(compacts === 0, 'transport failed 不触发 forceCompact', String(compacts))
ok(passedThrough === 2, 'transport failed 原样放行 next()', String(passedThrough))

// 别的错误照旧放行、不记账
const otherSid = `${tsid}-other`
let otherSeen = false
await requestErrorHandler({ agent: { session: { id: otherSid } }, failure: { message: 'boom 无关错误' } }, () => { otherSeen = true })
ok(otherSeen === true && platformGivenUp(otherSid) === false, '别的错误放行且不记账')

// 真溢出仍然触发强制压缩
await requestErrorHandler({ agent: { session: { id: `${otherSid}-overflow` } }, failure: { message: 'context length exceeded' } }, () => {})
ok(compacts === 1, '真溢出仍走 forceCompact', String(compacts))
recordPlatformOk(tsid)
recordPlatformOk(otherSid)
recordPlatformOk(`${otherSid}-overflow`)

fs.rmSync(ws, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
