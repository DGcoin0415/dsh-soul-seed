/**
 * dsh-guest-gate · 自测（纯假数据，不碰 im/state 真文件）
 *
 * 跑法：node selftest-guest-gate.mjs
 * 退出码 0 = 全绿。
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGateStore, createHandlers } from './index.js'
import { DENIED_TOOLS } from './lib/gate.mjs'

let pass = 0
const failures = []

function ok(name, cond, detail) {
  if (cond) {
    pass += 1
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `　→ ${detail}` : ''}`)
  }
}

function eq(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  ok(name, a === e, `实际 ${a}，期望 ${e}`)
}

// ---------------------------------------------------------------- 假数据工具
function freshDir() {
  return mkdtempSync(join(tmpdir(), 'guest-gate-'))
}

function pathsOf(dir) {
  return {
    guestsFile: join(dir, 'guest-accounts.json'),
    sessionsFile: join(dir, 'guest-sessions.json'),
    logFile: join(dir, 'guest-gate.log'),
  }
}

function newStore(dir, extra = {}) {
  return createGateStore({ ...pathsOf(dir), ...extra })
}

function writeGuests(dir, value) {
  writeFileSync(
    pathsOf(dir).guestsFile,
    typeof value === 'string' ? value : JSON.stringify(value),
    'utf8',
  )
}

/** 模拟一次工具调用：返回 { decision, nextCalls } */
async function callTool(handlers, sessionId, toolName) {
  let nextCalls = 0
  const decision = await handlers.onPreExecute({ name: toolName, agent: { id: sessionId } }, () => {
    nextCalls += 1
    return Promise.resolve({ kind: 'allow' })
  })
  return { decision, nextCalls }
}

/** 模拟一次 IM 投递 */
async function deliver(handlers, senderId, out) {
  let nextCalls = 0
  const got = await handlers.onImMessage(
    { message: { sender: { id: senderId, self: false } } },
    () => {
      nextCalls += 1
      return Promise.resolve(out)
    },
  )
  return { got, nextCalls }
}

const GUEST_A = 'wx:guest-aaa'
const MASTER = 'wx:master-bbb'
const S_GUEST = 'session-guest-1'
const S_MASTER = 'session-master-1'

// ================================================================ 用例
async function main() {
  console.log('dsh-guest-gate 自测\n')

  // ---- 1. 名单文件不存在 → 放行
  {
    const dir = freshDir()
    const store = newStore(dir)
    const h = createHandlers(store)
    const r = await callTool(h, S_GUEST, 'write')
    ok('1 名单文件不存在 → write 放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    eq('1b 名单状态标为「没读到」', store.guestsInfo().ok, false)
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 2. 名单为空数组 → 放行
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [] })
    const store = newStore(dir)
    const h = createHandlers(store)
    const r = await callTool(h, S_GUEST, 'write')
    ok('2 名单为空 → write 放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 3. 客人 A 的会话标记后调 write → deny
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const store = newStore(dir)
    const h = createHandlers(store)

    const d = await deliver(h, GUEST_A, { kind: 'handled', by: 'im', sessions: [S_GUEST] })
    ok('3a im/message 原样返回投递结果', d.got.kind === 'handled' && d.got.sessions[0] === S_GUEST)
    ok('3b im/message 调了一次 next()', d.nextCalls === 1)
    ok('3c 会话被登记成客人会话', store.isGuestSession(S_GUEST) === true)

    const r = await callTool(h, S_GUEST, 'write')
    ok('3d 客人会话调 write → 申请审批（ask）', r.decision.kind === 'ask', JSON.stringify(r.decision))
    ok('3e 申请理由带工具名', String(r.decision.reason).includes('write'), r.decision.reason)
    ok('3f 申请有中英 displayReason', !!(r.decision.displayReason && r.decision.displayReason.en && r.decision.displayReason.zh))
    ok('3g 申请时没有调 next()（不执行）', r.nextCalls === 0)

    // ---- 4. 同一会话调 memory_search → 放行
    const r2 = await callTool(h, S_GUEST, 'memory_search')
    ok('4 客人会话调 memory_search → 放行', r2.nextCalls === 1 && r2.decision.kind === 'allow')

    // ---- 5. 客人会话调 schedule_create → 必须放行（提醒/闹钟）
    const r3 = await callTool(h, S_GUEST, 'schedule_create')
    ok('5 客人会话调 schedule_create → 放行（提醒要能设）', r3.nextCalls === 1 && r3.decision.kind === 'allow')

    const r4 = await callTool(h, S_GUEST, 'schedule_edit')
    ok('5b 客人会话调 schedule_edit → 放行', r4.nextCalls === 1 && r4.decision.kind === 'allow')

    // ---- 6. 主人会话调 write → 放行
    const r5 = await callTool(h, S_MASTER, 'write')
    ok('6 主人会话调 write → 放行', r5.nextCalls === 1 && r5.decision.kind === 'allow')
    ok('6b 主人会话没被登记', store.isGuestSession(S_MASTER) === false)

    // ---- 7. 落盘：guest-sessions.json 带时间戳
    const saved = JSON.parse(readFileSync(pathsOf(dir).sessionsFile, 'utf8'))
    ok(
      '7 guest-sessions.json 落盘且有 sessionId + markedAt',
      existsSync(pathsOf(dir).sessionsFile) &&
        Array.isArray(saved.sessions) &&
        saved.sessions.some((s) => s.sessionId === S_GUEST && !Number.isNaN(Date.parse(s.markedAt))),
      JSON.stringify(saved),
    )

    // ---- 8. 禁用的 14 个工具逐个都要拦
    const allDenied = []
    for (const tool of DENIED_TOOLS) {
      const rr = await callTool(h, S_GUEST, tool)
      if (rr.decision.kind !== 'ask') allDenied.push(tool)
    }
    eq('8 清单里的工具全部走申请（ask）', allDenied, [])

    // ---- 9. 精确匹配：长得像的别误伤
    const lookalikes = ['write_file', 'writex', 'Write', 'pwsh_readonly', 'subagentx', 'schedule_delete', 'read', 'grep']
    const wronglyDenied = []
    for (const tool of lookalikes) {
      const rr = await callTool(h, S_GUEST, tool)
      if (rr.decision.kind !== 'allow') wronglyDenied.push(tool)
    }
    eq('9 近似名字不误伤（精确匹配）', wronglyDenied, [])

    // ---- 10. ignored 投递不登记会话
    const d2 = await deliver(h, GUEST_A, { kind: 'ignored', reason: 'no-match' })
    ok('10a ignored 原样返回', d2.got.kind === 'ignored')
    ok('10b ignored 不登记会话', store.isGuestSession('session-ignored') === false)

    // ---- 11. 主人发消息不登记会话
    const d3 = await deliver(h, MASTER, { kind: 'handled', by: 'im', sessions: ['session-master-msg'] })
    ok('11 主人发消息不登记成客人会话', store.isGuestSession('session-master-msg') === false && d3.nextCalls === 1)

    // ---- 12. sender id 带空格也认得出
    const d4 = await deliver(h, ` ${GUEST_A} `, { kind: 'handled', by: 'im', sessions: ['session-trim'] })
    ok('12 sender id 前后空格归一后仍认作客人', store.isGuestSession('session-trim') === true)

    // ---- 13. 没有 sessions 字段的 handled 结果不动
    const d5 = await deliver(h, GUEST_A, { kind: 'handled', by: 'im' })
    ok('13 handled 但没有 sessions 也不报错', d5.got.kind === 'handled' && d5.nextCalls === 1)

    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 14. 名单文件损坏 → 放行
  {
    const dir = freshDir()
    writeGuests(dir, '{ 这不是 JSON ,,')
    const store = newStore(dir)
    const h = createHandlers(store)
    const d = await deliver(h, GUEST_A, { kind: 'handled', by: 'im', sessions: [S_GUEST] })
    const r = await callTool(h, S_GUEST, 'write')
    ok('14a 名单损坏时 im/message 仍原样返回', d.got.kind === 'handled' && d.nextCalls === 1)
    ok('14b 名单损坏 → 不登记客人会话', store.isGuestSession(S_GUEST) === false)
    ok('14c 名单损坏 → write 放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    eq('14d 名单状态标为「没读到」', store.guestsInfo().ok, false)
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 15. 名单里是空字符串 / null 也不炸
  {
    const dir = freshDir()
    writeGuests(dir, { guests: ['', null, '   '] })
    const store = newStore(dir)
    const h = createHandlers(store)
    const r = await callTool(h, S_GUEST, 'write')
    ok('15 名单全是空值 → 等于空名单，放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 16. 会话超过 24 小时过期 → 放行
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    writeFileSync(
      pathsOf(dir).sessionsFile,
      JSON.stringify({
        version: 1,
        sessions: [{ sessionId: S_GUEST, accountId: GUEST_A, markedAt: old }],
      }),
      'utf8',
    )
    const store = newStore(dir)
    const h = createHandlers(store)
    ok('16a 25 小时前的会话不算客人会话', store.isGuestSession(S_GUEST) === false)
    const r = await callTool(h, S_GUEST, 'write')
    ok('16b 过期会话调 write → 放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 17. 23 小时内还算客人会话（没过期）
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const recent = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString()
    writeFileSync(
      pathsOf(dir).sessionsFile,
      JSON.stringify({
        version: 1,
        sessions: [{ sessionId: S_GUEST, accountId: GUEST_A, markedAt: recent }],
      }),
      'utf8',
    )
    const store = newStore(dir)
    const h = createHandlers(store)
    const r = await callTool(h, S_GUEST, 'write')
    ok('17 23 小时内的会话仍然要申请 write', r.decision.kind === 'ask' && r.nextCalls === 0)
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 18. 客人会话表文件损坏 → 当空表，放行
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    writeFileSync(pathsOf(dir).sessionsFile, '不是 JSON', 'utf8')
    const store = newStore(dir)
    const h = createHandlers(store)
    const r = await callTool(h, S_GUEST, 'write')
    ok('18 客人会话表损坏 → 当空表，放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 19. 内部异常必须 fail-open（不把工具链搞崩）
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const boom = {
      log() {},
      stats: { denied: 0 },
      isGuest: () => {
        throw new Error('boom-guest')
      },
      isGuestSession: () => {
        throw new Error('boom-session')
      },
      markSessions: () => {
        throw new Error('boom-mark')
      },
    }
    const h = createHandlers(boom)
    let nextCalls = 0
    const decision = await h.onPreExecute({ name: 'write', agent: { id: S_GUEST } }, () => {
      nextCalls += 1
      return Promise.resolve({ kind: 'allow' })
    })
    ok('19a 判据抛异常 → 放行', nextCalls === 1 && decision.kind === 'allow')
    const d = await h.onImMessage({ message: { sender: { id: GUEST_A } } }, () =>
      Promise.resolve({ kind: 'handled', by: 'im', sessions: [S_GUEST] }),
    )
    ok('19b 登记抛异常 → 投递结果原样返回', d.kind === 'handled' && d.sessions[0] === S_GUEST)
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 20. 没有会话 id 的工具调用 → 放行
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const store = newStore(dir)
    const h = createHandlers(store)
    let nextCalls = 0
    const decision = await h.onPreExecute({ name: 'write' }, () => {
      nextCalls += 1
      return Promise.resolve({ kind: 'allow' })
    })
    ok('20 没有会话 id → 放行', nextCalls === 1 && decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 21. 清单本身：11 个；不含 schedule_* / subagent* / ask_user_question
  {
    eq('21a 清单 11 个', DENIED_TOOLS.length, 11)
    ok('21b 清单里没有 schedule_create', !DENIED_TOOLS.includes('schedule_create'))
    ok('21c 清单里没有 schedule_edit', !DENIED_TOOLS.includes('schedule_edit'))
    ok('21c2 清单里没有 subagent（放行）', !DENIED_TOOLS.includes('subagent'))
    ok('21c3 清单里没有 subagent_fork（放行）', !DENIED_TOOLS.includes('subagent_fork'))
    ok('21c4 清单里没有 ask_user_question（放行）', !DENIED_TOOLS.includes('ask_user_question'))
    const expected = [
      'write', 'edit', 'apply_patch', 'pwsh',
      'terminal_open', 'terminal_send', 'terminal_close', 'terminal_signal',
      'workflow', 'ralph',
      'plugin_manager',
    ]
    eq('21d 清单内容与规格一致', [...DENIED_TOOLS].sort(), expected.sort())
  }

  // ---- 21e. 客人会话调 subagent → 放行
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const store = newStore(dir)
    const h = createHandlers(store)
    await deliver(h, GUEST_A, { kind: 'handled', by: 'im', sessions: [S_GUEST] })
    const r = await callTool(h, S_GUEST, 'subagent')
    ok('21e 客人会话调 subagent → 放行', r.nextCalls === 1 && r.decision.kind === 'allow')
    const r2 = await callTool(h, S_GUEST, 'subagent_fork')
    ok('21f 客人会话调 subagent_fork → 放行', r2.nextCalls === 1 && r2.decision.kind === 'allow')
    const r3 = await callTool(h, S_GUEST, 'ask_user_question')
    ok('21g 客人会话调 ask_user_question → 放行', r3.nextCalls === 1 && r3.decision.kind === 'allow')
    rmSync(dir, { recursive: true, force: true })
  }

  // ---- 22. 日志写进去了（可追溯）
  {
    const dir = freshDir()
    writeGuests(dir, { guests: [GUEST_A] })
    const store = newStore(dir)
    const h = createHandlers(store)
    await deliver(h, GUEST_A, { kind: 'handled', by: 'im', sessions: [S_GUEST] })
    await callTool(h, S_GUEST, 'pwsh')
    const log = existsSync(pathsOf(dir).logFile) ? readFileSync(pathsOf(dir).logFile, 'utf8') : ''
    ok('22 日志里有「登记」和「申请审批」两条', /登记/.test(log) && /申请审批/.test(log), log)
    rmSync(dir, { recursive: true, force: true })
  }

  // ================================================================ 汇总
  console.log('')
  if (failures.length) {
    console.log(`✗ ${pass} 通过，${failures.length} 失败：`)
    for (const f of failures) console.log(`   - ${f}`)
    process.exitCode = 1
  } else {
    console.log(`✓ 全部通过：${pass}/${pass}`)
    process.exitCode = 0
  }
}

main().catch((e) => {
  console.error('自测崩了：', e)
  process.exitCode = 1
})
