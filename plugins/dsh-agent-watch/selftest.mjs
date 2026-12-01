/**
 * dsh-agent-watch 自测。
 *
 * 不连真 DSH、不装 profile、不写任何文件；时钟和子代理状态全部注入，
 * 所以「20 分钟」不用真的等。
 *
 * 运行：
 *   F:\dafeiyu\resources\runtime\primary-runtime\dependencies\node\bin\node.exe selftest.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, _internals } from './index.js'
import { createWatcher } from './lib/watch.mjs'
import { RULES_BULLETS, RULES_TEXT } from './lib/rules.mjs'
import { createLedger, normalizeLedgerConfig } from './lib/ledger.mjs'

const MIN = 60_000
const T0 = 1_700_000_000_000
const here = path.dirname(fileURLToPath(import.meta.url))

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
    passed += 1
  } catch (error) {
    console.log(`FAIL  ${name} -> ${error?.message ?? error}`)
    failed += 1
  }
}

function report(result) {
  return `checked=${result.checked} running=${result.running} slow=${result.slow} reminded=${result.reminded.length} errors=${result.errors}`
}

// ---------------------------------------------------------------- 核心逻辑
async function coreCases() {
  const state = { now: T0, running: true, since: T0 }
  const reminders = []
  const watcher = createWatcher({
    now: () => state.now,
    slowMs: 20 * MIN,
    listParents: () => [{ id: 'p1' }],
    listChildren: () => [{ id: 'c1', name: 'lead/c1', mode: 'continuable' }],
    readRun: () => (state.running ? { running: true, since: state.since } : { running: false }),
    remind: (_parent, _child, info) => {
      reminders.push(info)
      return true
    },
  })

  await check('没超时不提醒（19 分钟）', async () => {
    state.now = T0 + 19 * MIN
    const r = await watcher.checkOnce()
    assert(r.reminded.length === 0, `应当 0 条提醒，实际 ${r.reminded.length}：${report(r)}`)
    assert(reminders.length === 0, 'remind 不应被调用')
  })

  await check('超时判定（21 分钟，阈值 20）', async () => {
    state.now = T0 + 21 * MIN
    const r = await watcher.checkOnce()
    assert(r.reminded.length === 1, `应当 1 条提醒，实际 ${r.reminded.length}：${report(r)}`)
    assert(r.slow === 1, `slow 应为 1：${report(r)}`)
    assert(reminders.length === 1, 'remind 应被调用一次')
    assert(reminders[0].elapsedMs === 21 * MIN, `elapsedMs 应为 ${21 * MIN}，实际 ${reminders[0].elapsedMs}`)
    assert(reminders[0].since === T0, '提醒应带上这一轮的 since')
  })

  await check('同一次连续运行不重复提醒（25 分钟）', async () => {
    state.now = T0 + 25 * MIN
    const r = await watcher.checkOnce()
    assert(r.reminded.length === 0, `应当 0 条新提醒：${report(r)}`)
    assert(reminders.length === 1, `提醒总数应仍是 1，实际 ${reminders.length}`)
  })

  await check('已结束的不再提醒（模拟被杀：running=false）', async () => {
    state.running = false
    state.now = T0 + 60 * MIN
    const r = await watcher.checkOnce()
    assert(r.reminded.length === 0, `结束的不应提醒：${report(r)}`)
    assert(reminders.length === 1, `提醒总数应仍是 1，实际 ${reminders.length}`)
    assert(watcher.reminded.size === 0, '结束后应清掉提醒记录')
  })

  await check('列表里还在但状态不是 running，也不提醒', async () => {
    // listChildren 仍然返回 c1，但 readRun 说没在跑；模拟「跑完/失败/被杀」
    state.running = false
    state.now = T0 + 70 * MIN
    const r = await watcher.checkOnce()
    assert(r.checked === 1, `目录里应当仍看到 1 个子代理：${report(r)}`)
    assert(r.running === 0, `running 应为 0：${report(r)}`)
    assert(r.reminded.length === 0, '不应提醒')
  })

  await check('子代理重新开一轮再超时，可以再提醒', async () => {
    state.running = true
    state.since = T0 + 90 * MIN
    state.now = T0 + 111 * MIN
    const r = await watcher.checkOnce()
    assert(r.reminded.length === 1, `新一轮超时应再提醒 1 次：${report(r)}`)
    assert(reminders.length === 2, `提醒总数应为 2，实际 ${reminders.length}`)
    assert(reminders[1].since === T0 + 90 * MIN, '第二次提醒应带新的 since')
  })

  await check('提醒动作失败会留到下一轮重试', async () => {
    const failState = { now: T0, attempts: 0 }
    let fail = true
    const w = createWatcher({
      now: () => failState.now,
      slowMs: 20 * MIN,
      listParents: () => [{ id: 'p1' }],
      listChildren: () => [{ id: 'c1' }],
      readRun: () => ({ running: true, since: T0 }),
      remind: () => {
        failState.attempts += 1
        if (fail) throw new Error('模拟投递失败')
        return true
      },
    })
    failState.now = T0 + 21 * MIN
    const first = await w.checkOnce()
    assert(first.errors === 1, `第一次应当报 1 个错误：${report(first)}`)
    fail = false
    const second = await w.checkOnce()
    assert(second.reminded.length === 1, `失败后下一轮应重试成功：${report(second)}`)
    assert(failState.attempts === 2, `remind 应被调用 2 次，实际 ${failState.attempts}`)
  })

  await check('孙代理：父列表含子代理时会继续往下看，不只看直接子代理', async () => {
    // 真实接线用 ctx.agents.list()：DSH 的 AgentRegistry.list() 返回所有活着的
    // Agent（子代理自己也在里面），所以子代理的 subagentCatalog 会被继续遍历。
    const seen = []
    const w = createWatcher({
      now: () => T0 + 30 * MIN,
      slowMs: 20 * MIN,
      listParents: () => [{ id: 'root' }, { id: 'child' }],
      listChildren: (id) =>
        id === 'root'
          ? [{ id: 'child', name: 'lead/child', mode: 'continuable' }]
          : [{ id: 'grandchild', name: 'lead/child/grandchild', mode: 'continuable' }],
      readRun: () => ({ running: true, since: T0 }),
      remind: (parent, child) => {
        seen.push(`${parent.id}->${child.id}`)
        return true
      },
    })
    const r = await w.checkOnce()
    assert(r.checked === 2, `应检查 2 个（子代理 + 孙代理），实际 ${r.checked}`)
    assert(r.reminded.length === 2, `应提醒 2 次：${report(r)}`)
    assert(seen.includes('root->child'), '应提醒 root 去看 child')
    assert(seen.includes('child->grandchild'), '应提醒 child 去看 grandchild')
  })
}

// ---------------------------------------------------------------- 假宿主
function createHarness({ nowRef }) {
  const sections = []
  const effects = []
  const logs = []
  const parentInject = []
  const parentFollowup = []

  const state = {
    now: nowRef,
    childPresent: true,
    childStatus: 'running',
    since: T0,
    parentStatus: 'running',
  }

  const parent = {
    id: 'p1',
    status: 'running',
    session: { turnBoundary: { lastTurn: 1 } },
    root: null,
    inject(message) { parentInject.push(message) },
    followup(message) { parentFollowup.push(message) },
  }
  parent.root = parent

  const child = {
    id: 'c1',
    status: 'running',
    session: { turnBoundary: { lastTurn: 1 } },
    root: parent,
  }

  const agents = {
    list: () => [parent],
    get(id) {
      if (id === 'p1') {
        parent.status = state.parentStatus
        return parent
      }
      if (state.childPresent === false) return undefined
      child.status = state.childStatus
      return child
    },
    turnBoundaryOf(session) {
      return session?.turnBoundary ?? { lastTurn: 1 }
    },
  }

  const sessionQuery = {
    async observeSession(id) {
      if (id === 'p1') {
        return {
          projections: {
            values: {
              subagentCatalog: [{ id: 'c1', name: 'lead/c1', label: '看护测试子代理', mode: 'continuable' }],
            },
          },
          [Symbol.dispose]() {},
        }
      }
      return {
        projections: {
          values: {
            subagentTiming: state.childStatus === 'running' ? { active: { since: state.since } } : {},
          },
        },
        [Symbol.dispose]() {},
      }
    },
  }

  const subagents = { rootOf: (agent) => agent.root ?? agent }
  const systemPrompt = {
    section(section) {
      sections.push(section)
      return () => {}
    },
  }

  const ctx = {
    logger: {
      warn: (...args) => logs.push(['warn', ...args]),
      info: (...args) => logs.push(['info', ...args]),
    },
    get(key) {
      return ({ agents, sessionQuery, subagents, systemPrompt })[key]
    },
    inject(_services, callback) { callback(ctx) },
    effect(fn) {
      const disposer = fn()
      effects.push(disposer)
      return () => {}
    },
  }

  return {
    ctx, state, sections, effects, logs, parentInject, parentFollowup,
    close() {
      for (const disposer of effects) {
        try { disposer?.() } catch {}
      }
    },
  }
}

async function wiringCases() {
  const ref = { now: T0 }
  const harness = createHarness({ nowRef: ref })
  const api = apply(harness.ctx, { _now: () => ref.now, intervalMs: 120_000, slowMinutes: 20 })
  try {
    await check('接线：父会话运行中，超时 inject 一条提醒', async () => {
      ref.now = T0 + 21 * MIN
      harness.state.since = T0
      const result = await api.checkOnce()
      assert(result.reminded.length === 1, `应提醒 1 次：${report(result)}`)
      assert(harness.parentInject.length === 1, `inject 应为 1 次，实际 ${harness.parentInject.length}`)
      assert(harness.parentFollowup.length === 0, '运行中不应 followup')
      const message = harness.parentInject[0]
      assert(message.role === 'user', '提醒消息 role 应为 user')
      assert(Array.isArray(message.content) && message.content[0]?.type === 'text', '提醒消息应有文本块')
      assert(message.content[0].text.includes('连续运行 21 分钟'), `提醒文案应带 21 分钟：${message.content[0].text}`)
      assert(message.content[0].text.includes('跑得久不等于卡住'), '提醒文案应写明跑得久不等于卡住')
      assert(message.content[0].text.includes('mtime'), '提醒文案应要求先查文件 mtime')
      assert(message.content[0].text.includes('等模型'), '提醒文案应说明在等模型不算卡住')
      assert(message.content[0].text.includes('别一看久就掐'), '提醒文案应提醒别一看久就掐')
      assert(message.content[0].text.includes('掐掉并自己接手修'), '提醒文案应写明判卡住后才掐并接手修')
      assert(message.source?.kind === 'agent-watch', '来源应标 agent-watch')
    })

    await check('接线：同一轮重复检查不重复 inject', async () => {
      ref.now = T0 + 23 * MIN
      await api.checkOnce()
      assert(harness.parentInject.length === 1, `inject 应仍是 1，实际 ${harness.parentInject.length}`)
    })

    await check('接线：子代理被杀（注册表里没了）后不再提醒', async () => {
      harness.state.childPresent = false
      ref.now = T0 + 80 * MIN
      const result = await api.checkOnce()
      assert(result.reminded.length === 0, `不应提醒：${report(result)}`)
      assert(harness.parentInject.length === 1, `inject 应仍是 1，实际 ${harness.parentInject.length}`)
    })

    await check('接线：子代理 idle 后不再提醒', async () => {
      harness.state.childPresent = true
      harness.state.childStatus = 'idle'
      ref.now = T0 + 90 * MIN
      const result = await api.checkOnce()
      assert(result.reminded.length === 0, `idle 不应提醒：${report(result)}`)
      assert(harness.parentInject.length === 1, `inject 应仍是 1，实际 ${harness.parentInject.length}`)
    })

    await check('接线：父会话空闲时改走 followup 唤醒', async () => {
      harness.state.childStatus = 'running'
      harness.state.parentStatus = 'idle'
      harness.state.since = T0 + 100 * MIN
      ref.now = T0 + 121 * MIN
      const result = await api.checkOnce()
      assert(result.reminded.length === 1, `应提醒 1 次：${report(result)}`)
      assert(harness.parentFollowup.length === 1, `空闲父会话应 followup 1 次，实际 ${harness.parentFollowup.length}`)
      assert(harness.parentInject.length === 1, `inject 应仍是 1，实际 ${harness.parentInject.length}`)
    })

    await check('首轮注入：根会话第 1 轮有规矩，第 2 轮没有', async () => {
      assert(harness.sections.length === 1, `应注册 1 个系统提示 section，实际 ${harness.sections.length}`)
      const section = harness.sections[0]
      assert(section.name === 'agent-watch-subagent-rules', 'section 名字不对')
      const firstTurn = section.text({ agent: harness.ctx.get('agents').get('p1') })
      assert(firstTurn.includes('主会话只干三件事'), '首轮应包含五条规矩')
      for (const bullet of RULES_BULLETS) assert(firstTurn.includes(bullet), `缺少规矩：${bullet}`)
      harness.ctx.get('agents').get('p1').session.turnBoundary.lastTurn = 2
      const secondTurn = section.text({ agent: harness.ctx.get('agents').get('p1') })
      assert(secondTurn === '', `第 2 轮不应再注入，实际长度 ${secondTurn.length}`)
      harness.ctx.get('agents').get('p1').session.turnBoundary.lastTurn = 1
    })

    await check('首轮注入：子代理也注入（2026-11-30 master 定）', async () => {
      const childAgent = { id: 'c1', root: harness.ctx.get('agents').get('p1') }
      const text = harness.sections[0].text({ agent: childAgent })
      assert(text.includes('超过 10 次'), '子代理应拿到空转规矩')
      assert(text.includes('10 分钟直接叫停'), '子代理应拿到「10 分钟叫停」')
    })

    await check('配置：默认值与非法值回退', async () => {
      const { normalizeConfig, DEFAULTS } = _internals
      const fallback = normalizeConfig({})
      assert(fallback.intervalMs === DEFAULTS.intervalMs, `intervalMs 默认应为 ${DEFAULTS.intervalMs}`)
      assert(fallback.slowMinutes === DEFAULTS.slowMinutes, `slowMinutes 默认应为 ${DEFAULTS.slowMinutes}`)
      assert(fallback.enabled === true, '默认应启用')
      const bad = normalizeConfig({ intervalMs: 5, slowMinutes: -1 })
      assert(bad.intervalMs === DEFAULTS.intervalMs, '过小 intervalMs 应回退')
      assert(bad.slowMinutes === DEFAULTS.slowMinutes, '非法 slowMinutes 应回退')
      const custom = normalizeConfig({ intervalMs: 30000, slowMinutes: 5 })
      assert(custom.intervalMs === 30000 && custom.slowMs === 5 * MIN, '自定义值应生效')
      const byMinutes = normalizeConfig({ intervalMinutes: 3 })
      assert(byMinutes.intervalMs === 3 * MIN, 'intervalMinutes 应换算成毫秒并优先')
      const tooSmall = normalizeConfig({ intervalMinutes: 0.01 })
      assert(tooSmall.intervalMs === 10_000, 'intervalMinutes 过小应抬到最小 10000 ms')
    })
  } finally {
    api.stop()
    harness.close()
  }
}

// ---------------------------------------------------------------- 起止台账
async function ledgerCases() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-watch-ledger-'))
  try {
    const item = (id, since) => ({
      parentId: 'p1',
      rootId: 'p1',
      child: { id, name: `lead/${id}`, label: `台账测试 ${id}` },
      run: { running: true, since },
    })

    await check('台账：子代理开跑写一条 running + 开始', async () => {
      const pathA = path.join(dir, 'a.jsonl')
      const appends = []
      const ledger = createLedger({
        config: normalizeLedgerConfig({ ledgerPath: pathA, stuckMin: 30 }),
        now: () => T0,
        notify: async (_record, text) => { appends.push(text); return true },
        evidence: async () => null,
      })
      const r = await ledger.sync([item('c1', T0)])
      assert(r.added === 1, `应新增 1 条，实际 ${r.added}`)
      const rec = ledger.snapshot().records.find((x) => x.id === 'c1')
      assert(rec?.status === 'running', `状态应为 running，实际 ${rec?.status}`)
      assert(rec?.start === new Date(T0).toISOString(), `开始时间不对：${rec?.start}`)
      assert(rec?.end === null, 'running 不应有 end')
      const lines = fs.readFileSync(pathA, 'utf8').trim().split(/\r?\n/)
      const last = JSON.parse(lines[lines.length - 1])
      assert(last.id === 'c1' && last.status === 'running', '台账最后一行应是 c1 的 running 记录')
      assert(appends.length === 0, '开跑不应发通知')
    })

    await check('台账：正常跑完补 end 与 done', async () => {
      const pathB = path.join(dir, 'b.jsonl')
      const ledger = createLedger({
        config: normalizeLedgerConfig({ ledgerPath: pathB, stuckMin: 30 }),
        now: () => T0,
        notify: async () => true,
        evidence: async () => null,
      })
      await ledger.sync([item('c2', T0)])
      const t1 = T0 + 5 * MIN
      const ledgerAtEnd = createLedger({
        config: normalizeLedgerConfig({ ledgerPath: pathB, stuckMin: 30 }),
        now: () => t1,
        notify: async () => true,
        evidence: async () => null,
      })
      const r = await ledgerAtEnd.sync([{ ...item('c2', T0), run: { running: false } }])
      assert(r.closed === 1, `应补结束 1 条，实际 ${r.closed}`)
      const rec = ledgerAtEnd.snapshot().records.find((x) => x.id === 'c2')
      assert(rec?.status === 'done', `状态应为 done，实际 ${rec?.status}`)
      assert(typeof rec?.end === 'string' && rec.end !== '', '正常结束应写 end')
      const all = fs.readFileSync(pathB, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
      assert(all.some((x) => x.id === 'c2' && x.status === 'done' && x.end), '台账文件里应有 done + end 的追加行')
    })

    await check('台账：超时未结束 → needs-decision，且只通知一次', async () => {
      const pathC = path.join(dir, 'c.jsonl')
      const notices = []
      let clock = T0
      const ledger = createLedger({
        config: normalizeLedgerConfig({ ledgerPath: pathC, stuckMin: 30 }),
        now: () => clock,
        notify: async (_record, text) => { notices.push(text); return true },
        evidence: async () => ({ failed: false }),
      })
      await ledger.sync([item('c3', T0)])
      clock = T0 + 31 * MIN
      const first = await ledger.sync([], { sweep: true })
      assert(first.decisions === 1, `应标 1 条 needs-decision，实际 ${first.decisions}`)
      const rec = ledger.snapshot().records.find((x) => x.id === 'c3')
      assert(rec?.status === 'needs-decision', `状态应为 needs-decision，实际 ${rec?.status}`)
      assert(String(rec?.reason).startsWith('[timeout]'), `原因应为 timeout：${rec?.reason}`)
      assert(notices.length === 1, `应通知 1 次，实际 ${notices.length}`)
      assert(notices[0].includes('上次原因：timeout'), `通知应带上原因：${notices[0]}`)
      assert(notices[0].includes('是否循环：否'), `通知应写是否循环：${notices[0]}`)
      assert(notices[0].includes('建议改法：'), `通知应带建议改法：${notices[0]}`)
      const second = await ledger.sync([], { sweep: true })
      assert(second.decisions === 0, '第二次不应重复标记')
      assert(notices.length === 1, `同一 run 只通知一次，实际 ${notices.length}`)
    })

    await check('台账：循环中断 → 原因 loop，通知带「是否循环：是」和「建议改法」', async () => {
      const pathD = path.join(dir, 'd.jsonl')
      const notices = []
      let clock = T0
      const ledger = createLedger({
        config: normalizeLedgerConfig({ ledgerPath: pathD, stuckMin: 30, rerunHint: true }),
        now: () => clock,
        notify: async (_record, text) => { notices.push(text); return true },
        evidence: async () => ({ loop: true, errorLines: ['同一命令反复重试 6 次仍失败'] }),
      })
      await ledger.sync([item('c4', T0)])
      clock = T0 + 10 * MIN
      const r = await ledger.sync([], { sweep: true })
      assert(r.decisions === 1, `应标 1 条 needs-decision，实际 ${r.decisions}`)
      const rec = ledger.snapshot().records.find((x) => x.id === 'c4')
      assert(String(rec?.reason).startsWith('[loop]'), `原因应为 loop：${rec?.reason}`)
      assert(notices.length === 1, `应通知 1 次，实际 ${notices.length}`)
      assert(notices[0].includes('是否循环：是'), `循环通知必须写「是否循环：是」：${notices[0]}`)
      assert(notices[0].includes('建议改法：') && notices[0].includes('别原样重跑'), `循环通知必须带建议改法：${notices[0]}`)
      assert(notices[0].includes('反复重试'), `通知应带最后错误行：${notices[0]}`)
    })
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}

async function rulesSourceCase() {
  await check('前五条与 根页补充.md 原文逐字一致，后面依次是空转、告警、接手、验收、久跑、循环、忙就派七条', async () => {
    assert(RULES_BULLETS.length === 14, `应为 14 条（五条＋空转＋告警＋接手＋验收＋久跑＋循环＋忙就派＋卡住别问＋发消息一分钟没动静就停），实际 ${RULES_BULLETS.length}`)
    const idle = RULES_BULLETS[10]
    assert(idle.includes('超过 10 次') && idle.includes('没有任何改动'), '空转条应写明同一文件读超 10 次且无改动')
    assert(idle.includes('10 分钟直接叫停'), '空转条应写明超 10 分钟叫停')
    const alertHook = RULES_BULLETS[11]
    assert(alertHook.includes('费用告警') || alertHook.includes('上下文告警'), '告警条应写明费用/上下文告警')
    assert(alertHook.includes('子代理') && alertHook.includes('叫停'), '告警条应写明先看子代理、空转叫停')
    const stuckNoAsk = RULES_BULLETS[12]
    assert(stuckNoAsk.includes('别先发消息问') && stuckNoAsk.includes('自己接手'), '卡住条应写明别问它、直接看、自己接手')

    const takeover = RULES_BULLETS[5]
    assert(takeover.includes('同一个子代理对同一处问题试了两轮'), '接手条应写清「什么算搞不定」')
    assert(takeover.includes('别再转派给下一个子代理'), '接手条应写明不再往下转派')
    assert(takeover.includes('自己上手改') && takeover.includes('自己验'), '接手条应写明自己改完自己验')

    const acceptance = RULES_BULLETS[6]
    assert(acceptance.includes('自测输出'), '验收条应要求看自测输出')
    assert(acceptance.includes('改了哪些文件（路径+时间）'), '验收条应要求看改了哪些文件（路径+时间）')
    assert(acceptance.includes('有没有把结论落成文件'), '验收条应要求看结论有没有落成文件')
    assert(acceptance.includes('只回一句「已完成」不算数'), '验收条应写明「已完成」不算数')
    assert(acceptance.includes('别凭感觉'), '验收条应写明看完再判断、别凭感觉')

    const slow = RULES_BULLETS[7]
    assert(slow.includes('跑得久不等于卡住'), '第八条应写明「跑得久不等于卡住」')
    assert(slow.includes('mtime'), '第八条应要求看文件 mtime')
    assert(slow.includes('step/start'), '第八条应要求看会话日志最后几条')
    assert(slow.includes('等模型'), '第八条应写明「在等模型」不算卡住')
    assert(slow.includes('报错循环'), '第八条应写明什么算卡住（报错循环）')
    assert(slow.includes('反复回滚'), '第八条应写明什么算卡住（反复回滚）')
    assert(slow.includes('掐掉并接手修'), '第八条应写明判卡住后才掐、并接手修')

    // 不写死绝对路径：优先读 DSH_IM_ROOT，否则按当前用户家目录推。
    const imRoot = process.env.DSH_IM_ROOT ?? path.join(os.homedir(), '.dsh', 'im')
    const source = path.join(imRoot, 'shared', '资料', '根页补充.md')
    if (!fs.existsSync(source)) {
      console.log('      （源文件不在，跳过逐字比对）')
      return
    }
    const text = fs.readFileSync(source, 'utf8')
    const section = text.split('## 能派就派')[1]?.split('## 跨渠道唤醒')[0] ?? ''
    const bullets = section.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim())
      .filter((line) => !line.startsWith('插件先测后装'))
    assert(bullets.length >= 5, `源文件里只找到 ${bullets.length} 条`)
    for (let i = 0; i < 5; i += 1) {
      assert(bullets[i] === RULES_BULLETS[i], `第 ${i + 1} 条不一致：\n  源文：${bullets[i]}\n  插件：${RULES_BULLETS[i]}`)
    }
  })
}

console.log('dsh-agent-watch selftest')
console.log(`rules: ${RULES_BULLETS.length} 条；${RULES_TEXT.length} 字符`)
console.log('')

await rulesSourceCase()
await coreCases()
await wiringCases()
await ledgerCases()

console.log('')
console.log(`结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
