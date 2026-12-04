/**
 * dsh-yuyu-world 自测：唤醒对象落盘 / 重启读回 / 12 小时时效 / 排除子代理 / key 路径不再写死盘符。
 *
 * 不碰真实状态：DSH_YUYU_HOME 和 DSH_YUYU_WORKSPACE 先指到临时目录再 import。
 * 运行：node selftest-wake-target.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = pathToFileURL(path.join(HERE, 'index.js')).href
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-selftest-'))
const YUYU = path.join(TMP, 'yuyu')
const WS = path.join(TMP, 'ws')
process.env.DSH_YUYU_HOME = YUYU
process.env.DSH_YUYU_WORKSPACE = WS
delete process.env.FW_KEY
delete process.env.DSH_YUYU_FW_ENV

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) {
    pass += 1
    console.log(`  ok  ${name}`)
  } else {
    fail += 1
    console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

const loads = []
let seq = 0
/** 每次 import 带不同 query，等价于「重启后重新加载插件」。 */
async function load() {
  seq += 1
  const mod = await import(`${ENTRY}?v=${seq}`)
  loads.push(mod)
  return mod
}

function fakeAgents(specs) {
  const map = new Map()
  const calls = []
  for (const spec of specs) {
    const agent = {
      id: spec.id,
      session: { header: { id: spec.id, origin: spec.origin || 'user' } },
      followup(message) {
        calls.push({ id: spec.id, message })
      },
    }
    if (spec.parent !== undefined) agent.parent = spec.parent
    map.set(spec.id, agent)
  }
  return {
    get: (id) => map.get(id) || null,
    list: () => [...map.values()],
    calls,
  }
}

try {
  fs.mkdirSync(YUYU, { recursive: true })

  console.log('1) 子代理识别')
  const m1 = await load()
  const I1 = m1._internals
  ok('parent 有值 = 子代理', I1.agentIsSubagent({ id: 'a', parent: { id: 'p' } }) === true)
  ok('session.header.origin=subagent = 子代理', I1.agentIsSubagent({ id: 'a', session: { header: { origin: 'subagent' } } }) === true)
  ok('普通会话不是子代理', I1.agentIsSubagent({ id: 'a', session: { header: { origin: 'user' } } }) === false)
  ok('agentIdOf 认 id', I1.agentIdOf({ id: 'x' }) === 'x')
  ok('agentIdOf 兜底 session.header.id', I1.agentIdOf({ session: { header: { id: 'y' } } }) === 'y')

  console.log('2) key 只认工作区，不再写死盘符')
  ok('KEY_FILES 只有工作区下一条', I1.KEY_FILES.length === 1 && I1.KEY_FILES[0] === path.join(WS, 'fw.env'), JSON.stringify(I1.KEY_FILES))
  const src = fs.readFileSync(path.join(HERE, 'index.js'), 'utf8')
  ok('源码里没有 im_out 兜底', !src.includes('im_out'))
  ok('找不到 key 时返回空', I1.readKey() === '')
  const errText = `找不到 FW_KEY：环境变量 FW_KEY，或 ${I1.KEY_FILES.join(' / ')} 里的 FW_KEY=...`
  ok('报错只提示工作区路径', errText.includes(path.join(WS, 'fw.env')) && !/D:/.test(errText))
  // 显式指一个 key 文件（可选，不写死盘符）：重新加载才生效
  const explicitKey = path.join(TMP, 'elsewhere-fw.env')
  fs.writeFileSync(explicitKey, 'FW_KEY=selftest\n', 'utf8')
  process.env.DSH_YUYU_FW_ENV = explicitKey
  const mKey = await load()
  ok('DSH_YUYU_FW_ENV 能显式指定 key 文件', mKey._internals.KEY_FILES[0] === explicitKey && mKey._internals.readKey() === 'selftest')
  delete process.env.DSH_YUYU_FW_ENV

  console.log('3) 真实场景：target 清空 + 多会话，重启后能挑回对象')
  // 用真实 wake.json 做底（只读它，不动它），复制一份到临时目录并把 target 清空，
  // 这样「target 为空」的前提不依赖本机现在的配置（本机 target 可能已经设了唤醒对象）。
  const realWake = path.join(os.homedir(), '.dsh', 'yuyu', 'wake.json')
  let realTargetBefore = null
  if (fs.existsSync(realWake)) {
    const raw = JSON.parse(fs.readFileSync(realWake, 'utf8'))
    realTargetBefore = raw?.config?.target ?? null
    const cleaned = { ...raw, config: { ...(raw.config || {}), target: '' } }
    fs.writeFileSync(path.join(YUYU, 'wake.json'), JSON.stringify(cleaned, null, 2), 'utf8')
    console.log(`  （底稿取自真实 wake.json：${realWake}，临时把 target 清空）`)
  }
  const agents = fakeAgents([
    { id: 'aaaaaaaa-1111-4111-8111-111111111111' },
    { id: 'bbbbbbbb-2222-4222-8222-222222222222' },
  ])
  const before = I1.readWake()
  ok('底稿 target 为空', before.config.target === '', JSON.stringify(before.config.target))
  ok('多会话 + target 空 + 无记忆 → 挑不出来（修复前就是这里静默失效）', I1.resolveWakeAgent(agents, '', before) === null)

  I1.noteWakeTarget(agents.get('aaaaaaaa-1111-4111-8111-111111111111'))
  const onDisk = JSON.parse(fs.readFileSync(path.join(YUYU, 'wake.json'), 'utf8'))
  ok('唤醒对象已落盘 learnedAgentId', onDisk.learnedAgentId === 'aaaaaaaa-1111-4111-8111-111111111111', JSON.stringify(onDisk.learnedAgentId))
  ok('同时记了 learnedAt', Number(onDisk.learnedAt) > 0)
  ok('最近活跃也落了 recentAgents', Number(onDisk.recentAgents?.['aaaaaaaa-1111-4111-8111-111111111111']) > 0)

  const m2 = await load() // 模拟重启：重新加载插件
  const I2 = m2._internals
  const wake2 = I2.readWake()
  ok('重启后先读回 learnedAgentId', wake2.learnedAgentId === 'aaaaaaaa-1111-4111-8111-111111111111')
  const picked2 = I2.pickWakeTarget(agents, wake2)
  ok('重启后 target 空也能挑回对象', picked2.agent?.id === 'aaaaaaaa-1111-4111-8111-111111111111', JSON.stringify(picked2.source))
  ok('挑回来源是 learned', picked2.source === 'learned')

  console.log('4) 12 小时时效：过期的记忆不算，回落按最近活跃挑')
  const stale = JSON.parse(fs.readFileSync(path.join(YUYU, 'wake.json'), 'utf8'))
  stale.learnedAt = Date.now() - 13 * 3600_000
  stale.recentAgents = {
    'aaaaaaaa-1111-4111-8111-111111111111': Date.now() - 13 * 3600_000,
    'bbbbbbbb-2222-4222-8222-222222222222': Date.now() - 5 * 60_000,
  }
  fs.writeFileSync(path.join(YUYU, 'wake.json'), JSON.stringify(stale, null, 2), 'utf8')
  const m3 = await load()
  const I3 = m3._internals
  const picked3 = I3.pickWakeTarget(agents, I3.readWake())
  ok('过期记忆不再用 A', picked3.agent?.id === 'bbbbbbbb-2222-4222-8222-222222222222', JSON.stringify(picked3.source))
  ok('来源是 recent', picked3.source === 'recent')

  console.log('5) 子代理永远不当唤醒对象')
  const withSub = fakeAgents([
    { id: 'cccccccc-3333-4333-8333-333333333333', parent: { id: 'root' } },
    { id: 'bbbbbbbb-2222-4222-8222-222222222222' },
  ])
  const fakeWake = {
    config: { target: '' },
    learnedAgentId: 'cccccccc-3333-4333-8333-333333333333',
    learnedAt: Date.now(),
    recentAgents: { 'cccccccc-3333-4333-8333-333333333333': Date.now() },
  }
  ok('记住的是子代理也不叫它', I3.pickWakeTarget(withSub, fakeWake).agent?.id === 'bbbbbbbb-2222-4222-8222-222222222222')
  const onlySub = fakeAgents([{ id: 'dddddddd-4444-4444-8444-444444444444', origin: 'subagent' }])
  ok('只剩子代理时宁可不叫', I3.pickWakeTarget(onlySub, fakeWake).agent === null)
  const cfgSub = fakeAgents([
    { id: 'eeeeeeee-5555-4555-8555-555555555555', parent: {} },
    { id: 'bbbbbbbb-2222-4222-8222-222222222222' },
  ])
  const targetSubWake = {
    config: { target: 'eeeeeeee-5555-4555-8555-555555555555' },
    learnedAgentId: '',
    learnedAt: 0,
    recentAgents: {},
  }
  ok('配置里指名子代理也不认', I3.pickWakeTarget(cfgSub, targetSubWake).agent?.id !== 'eeeeeeee-5555-4555-8555-555555555555')

  console.log('6) 只剩一个活着的普通会话时直接用；多个且无记录不乱挑')
  const single = fakeAgents([{ id: 'ffffffff-6666-4666-8666-666666666666' }])
  const emptyWake = { config: { target: '' }, learnedAgentId: '', learnedAt: 0, recentAgents: {} }
  const pickedSingle = I3.pickWakeTarget(single, emptyWake)
  ok('单会话直接用', pickedSingle.agent?.id === 'ffffffff-6666-4666-8666-666666666666' && pickedSingle.source === 'single')
  ok('多会话无记录返回 null + ambiguous', I3.pickWakeTarget(agents, emptyWake).agent === null && I3.pickWakeTarget(agents, emptyWake).reason === 'ambiguous')

  console.log('7) 并发写不互相覆盖（saveWake 合并）')
  const now = Date.now()
  fs.writeFileSync(path.join(YUYU, 'wake.json'), JSON.stringify({
    ...I3.readWake(),
    learnedAgentId: 'aaaaaaaa-1111-4111-8111-111111111111',
    learnedAt: now,
    recentAgents: { 'aaaaaaaa-1111-4111-8111-111111111111': now },
  }, null, 2), 'utf8')
  const m4 = await load()
  const I4 = m4._internals
  const staleObj = I4.readWake()
  staleObj.learnedAgentId = 'bbbbbbbb-2222-4222-8222-222222222222'
  staleObj.learnedAt = now - 60_000 // 比盘上的旧
  staleObj.recentAgents = { 'bbbbbbbb-2222-4222-8222-222222222222': now - 60_000 }
  I4.saveWake(staleObj)
  const merged = JSON.parse(fs.readFileSync(path.join(YUYU, 'wake.json'), 'utf8'))
  ok('旧的那份没冲掉新的 learnedAgentId', merged.learnedAgentId === 'aaaaaaaa-1111-4111-8111-111111111111', JSON.stringify(merged.learnedAgentId))
  ok('recentAgents 取并集', Boolean(merged.recentAgents['aaaaaaaa-1111-4111-8111-111111111111']) && Boolean(merged.recentAgents['bbbbbbbb-2222-4222-8222-222222222222']))

  console.log('8) 状态文案能说明叫谁')
  const statusText = I4.wakeStatusMessage(merged, withSub.get('bbbbbbbb-2222-4222-8222-222222222222'))
  ok('状态里有「记住的唤醒对象」', statusText.includes('记住的唤醒对象'))
  ok('状态里说明子代理不叫', statusText.includes('子代理'))
  ok('状态里说明状态全局共享', statusText.includes('全局共享'))

  console.log('9) 唤醒主流程能跑到网络那一步（没有 key 时如实报 notify-failed）')
  const logs = []
  const tickResult = await I4.wakeTick({ agents: agents, log: (m) => logs.push(m), now: Date.now() })
  ok('wakeTick 不抛错、返回 notify-failed', tickResult.action === 'notify-failed', JSON.stringify(tickResult))
  ok('失败原因写进了日志', logs.some((l) => l.includes('拉通知失败')))

  console.log('10) 真实 wake.json 没被改过')
  if (fs.existsSync(realWake)) {
    const realNow = JSON.parse(fs.readFileSync(realWake, 'utf8'))
    ok('真实 wake.json 的 target 没被自测改动', (realNow.config?.target ?? null) === realTargetBefore, JSON.stringify(realNow.config?.target))
  } else {
    console.log('  （本机没有真实 wake.json，跳过）')
  }
} catch (e) {
  fail += 1
  console.log(`FAIL  自测本身抛错：${e?.stack || e}`)
} finally {
  try {
    fs.rmSync(TMP, { recursive: true, force: true })
  } catch {}
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
