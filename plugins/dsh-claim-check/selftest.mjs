/**
 * dsh-claim-check 自测（纯本地，不装 DSH 也能跑）
 *   node selftest.mjs
 */
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderFactSheet, scanPlugins, processStartedAt } from './lib/facts.mjs'
import { textOf, extractClaims, verifyClaims } from './lib/claims.mjs'
import { createHandler, apply } from './index.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log('  ok ' + name)
  } else {
    fail++
    console.log('  FAIL ' + name + (extra ? '  → ' + extra : ''))
  }
}

console.log('dsh-claim-check selftest')

// ---------- 1. 文本提取 ----------
ok('1a 字符串 content', textOf({ content: 'abc' }) === 'abc')
ok('1b 块数组 content', textOf({ content: [{ text: 'x' }, { text: 'y' }] }) === 'x\ny')
ok('1c 空/怪形状不炸', textOf(null) === '' && textOf({}) === '' && textOf({ content: 123 }) === '')

// ---------- 2. 断言提取 ----------
// 只有「说现状」（带 已/现在）才算断言——2026-12-14 master 定的收紧口径
const t1 = '现在已确认，要重载才生效。'
const c1 = extractClaims(t1)
ok('2a 认出重载声明', c1.length === 1 && c1[0].kind === 'reload', JSON.stringify(c1))

const t2 = 'C:\\tmp\\a.mjs 一共 120 行'
const c2 = extractClaims(t2)
ok('2b 认出带盘符的行数声明', c2.length === 1 && c2[0].kind === 'lines' && c2[0].said === 120, JSON.stringify(c2))

ok('2c 普通句子不误判', extractClaims('今天挺好，没什么要说的。').length === 0)
ok('2d 「不用重载」不该被当声明', extractClaims('这个不用重载，直接生效。').length === 0)
ok('2e 多句能抽多条', extractClaims('现在要重载才生效。现在也需要重启才生效。').length >= 2)

// 2026-12-14 收紧：只在「说现状」时才算断言，元讨论/引原文/计划句都放过
ok('2f 引原文不算断言', extractClaims('事实表里写着别说「要重载才生效」').length === 0)
ok('2g 谈机制不算断言', extractClaims('这条规则是：要重载才生效。').length === 0)
ok('2h 计划语气不算断言', extractClaims('这个改完要重载才生效，等你点头再翻。').length === 0)
ok('2i 说现状才算（已/现在）', extractClaims('现在已确认，要重载才生效。').length === 1)
ok('2j 同一段重复只算一次', extractClaims('现在确实要重载才生效。现在确实要重载才生效。').length === 1)

// ---------- 3. 核验 ----------
const noStale = verifyClaims(extractClaims('现在已经确认，要重载才生效'), { stale: [] })
ok('3a 没要重载却说重载 → 不符', noStale.length === 1 && noStale[0].ok === false)
const withStale = verifyClaims(extractClaims('现在已经确认，要重载才生效'), { stale: ['dsh-x'] })
ok('3b 确实有要重载的 → 相符', withStale.length === 1 && withStale[0].ok === true)

const dir = mkdtempSync(join(tmpdir(), 'cc-'))
const f = join(dir, 'n.mjs')
writeFileSync(f, 'a\nb\nc\n', 'utf8')
const hit = verifyClaims(extractClaims(`${f} 一共 3 行`), { stale: [] })
ok('3c 行数对得上 → 相符', hit.length === 1 && hit[0].ok === true, JSON.stringify(hit))
const miss = verifyClaims(extractClaims(`${f} 一共 99 行`), { stale: [] })
ok('3d 行数对不上 → 不符', miss.length === 1 && miss[0].ok === false && /实际 3 行/.test(miss[0].fact), JSON.stringify(miss))
ok('3e 文件不存在 → 核不了（不算相符）', verifyClaims(extractClaims(`${join(dir, 'nope.mjs')} 一共 1 行`), { stale: [] })[0].ok === false)

// ---------- 4. 事实表 ----------
const pluginsDir = join(dir, 'plugins')
mkdirSync(join(pluginsDir, 'dsh-alpha'), { recursive: true })
writeFileSync(join(pluginsDir, 'dsh-alpha', 'index.js'), 'x', 'utf8')
const started = Date.now() - 60_000 // 进程起于 1 分钟前，文件是刚写的 → 比进程新
const sc = scanPlugins(pluginsDir, started)
ok('4a 扫到插件且判出「比进程新」', sc.total === 1 && sc.stale.includes('dsh-alpha'), JSON.stringify(sc))
const sc2 = scanPlugins(pluginsDir, Date.now() + 1000)
ok('4b 进程更晚时判为「全已加载」', sc2.stale.length === 0, JSON.stringify(sc2))

const sheet = renderFactSheet({ now: Date.now(), plugins: { total: 3, stale: [] }, stateDir: dir })
ok('5a 事实表说「没有需要重载的」', /没有需要重载的/.test(sheet), sheet)
const sheet2 = renderFactSheet({ now: Date.now(), plugins: { total: 3, stale: ['dsh-y'] }, stateDir: dir })
ok('5b 事实表点名要重载的插件', /要重载/.test(sheet2) && /dsh-y/.test(sheet2), sheet2)

// 上轮反查条目（按条列，最多 5 条）
const stateDir = join(dir, 'state')
mkdirSync(stateDir, { recursive: true })
const items = [{ claim: 'a', fact: 'f1' }, { claim: 'b', fact: 'f2' }]
writeFileSync(join(stateDir, 'claim-mismatch.jsonl'), JSON.stringify({ items }) + '\n', 'utf8')
const sheet3 = renderFactSheet({ now: Date.now(), plugins: { total: 1, stale: [] }, stateDir })
ok('5c 事实表列出上轮不符', /2 条不符/.test(sheet3) && /「a」/.test(sheet3), sheet3)

// ---------- 6. 处理器：事件 → 日志 + 因果 ----------
// 用一个「没有比进程新的插件」的目录，测的是「没要重载却说重载 → 不符」
const cleanPlugins = join(dir, 'plugins-clean')
mkdirSync(join(cleanPlugins, 'dsh-beta'), { recursive: true })
writeFileSync(join(cleanPlugins, 'dsh-beta', 'index.js'), 'x', 'utf8')
const logs = []
const mism = []
const causals = []
const h = createHandler({
  stateDir,
  pluginsDir: cleanPlugins,
  // 显式注入「进程起于此刻之后」：这样刚写的测试文件都算「旧文件」→ stale 为空，
  // 才是「没要重载却说重载」的用例本意（2026-12-14 修，之前方向弄反了）
  startedAt: Date.now() + 1000,
  log: (m) => logs.push(m),
  appendMismatch: (l) => mism.push(l),
  appendCausal: (l) => causals.push(l),
})
h.onSessionEvent({ id: 'sess-1' }, { type: 'assistant/message', message: { content: '现在已确认，要重载才生效。' } })
ok('6a 不符时写 mismatch', mism.length === 1 && /"ok":false/.test(mism[0]), mism[0])
ok('6b 不符时接因果边', causals.length === 1 && /反查不符/.test(causals[0]), causals[0])
ok('6c 统计记上了', h.stats.mismatches === 1 && h.stats.scanned === 1, JSON.stringify(h.stats))

const logs2 = []
const h2 = createHandler({ stateDir, pluginsDir, log: (m) => logs2.push(m), appendMismatch: () => {}, appendCausal: () => {} })
h2.onSessionEvent({ id: 's' }, { type: 'assistant/message', message: { content: '改好了，你看看。' } })
ok('6d 没有可核断言时不写任何东西', h2.stats.claims === 0)
h2.onSessionEvent({ id: 's' }, { type: 'user/message', message: { content: '要重载才生效' } })
ok('6e 只看 assistant 消息，不看用户消息', h2.stats.claims === 0)
h2.onSessionEvent({ id: 's' }, null)
ok('6f 空事件不炸', true)

// ---------- 7. apply 挂载 ----------
const hooks = []
const injected = []
const fakeCtx = {
  on: (ev) => hooks.push(ev),
  inject: (deps, fn) => {
    // effect(factory) 在真 DSH 里会**调用** factory 去注册；这里必须同样调用，
    // 否则 section() 永远不会被调用，测试就成了假绿（2026-12-14 修）
    fn({ get: () => ({ section: (s) => injected.push(s) }), effect: (factory) => factory && factory() })
  },
}
const r = apply(fakeCtx, { stateDir, pluginsDir, log: () => {} })
ok('7a 挂了 session/event', hooks.includes('session/event'), hooks.join(','))
ok('7b 注册了 claim-facts 段', injected.length === 1 && injected[0].name === 'claim-facts')
ok('7c 段的 order 排最后（≥12000）', injected[0].order >= 12000, String(injected[0].order))
ok('7d apply 返回 handler/stats', !!r.handler && !!r.stats)

// 8 框架闸 F6：到点的动手承诺只回「收到」、没调工具
const { checkFrame } = await import('./lib/frame.mjs')
{
  const hit = checkFrame({ userText: '接着弄吧', text: '收到，接着守到', toolCalls: [], hasTool: false, dueAction: 2 })
  ok('8a 到点动手承诺只回收到 → F6', hit.some((x) => x.id === 'F6'))
  const hit2 = checkFrame({ userText: '接着弄吧', text: '收到', toolCalls: [{ name: 'yuyu' }], hasTool: true, dueAction: 2 })
  ok('8b 真调了工具不报 F6', !hit2.some((x) => x.id === 'F6'))
  const hit3 = checkFrame({ userText: '啥', text: '收到', toolCalls: [], hasTool: false, dueAction: 0 })
  ok('8c 没有到点承诺不报 F6', !hit3.some((x) => x.id === 'F6'))
}

console.log(`\n自测${fail === 0 ? '通过' : '有失败'}：${pass} 条通过 / ${fail} 条失败`)
if (fail) process.exit(1)
