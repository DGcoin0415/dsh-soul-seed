// selftest-evolve-loop.mjs — 自进化因果闭环 ③ + 有界自动改 ④（2026-12-17）
// 全部在临时目录跑，不碰真 causal.jsonl / 真状态。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildCausalEdges, appendCausalEdges } from './lib/causal.mjs'
import { runBoundedEvolution } from './lib/auto-apply.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else fail++; console.log((c ? 'PASS' : 'FAIL') + ' ' + m) }
const mkTmp = (tag) => {
  const d = path.join(os.tmpdir(), `evolve-loop-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
  fs.mkdirSync(d, { recursive: true })
  return d
}
const readLines = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean) : []

// ---------- ③ 边的构造与追加 ----------
ok(buildCausalEdges({ subjectName: '测试', applied: [] }).length === 0, '③ 没应用改动不造边')
const findings = [{ severity: 'P1', kind: 'cmd-fail', title: '命令失败多', evidence: '今天失败 30 次，其中「已经在」0 次', advice: '查去重' }]
const edges = buildCausalEdges({
  subjectName: '测试主体', day: '2026-12-17', findings,
  applied: [{ key: 'gapMin', from: 5, to: 7, why: '今天命令失败 30 次，间隔拉长' }],
  now: Date.parse('2026-12-17T14:30:00.000Z'), source: 'dsh-evolve:测试主体#2026-12-17',
})
ok(edges.length === 1, '③ 应用 1 个改动 → 1 条边')
const e0 = edges[0] || {}
ok(typeof e0.id === 'string' && e0.ts === '2026-12-17T14:30:00.000Z', '③ 边带 id / ts')
ok(String(e0.cause).includes('命令失败多') && String(e0.cause).includes('失败 30 次'), '③ 因 = 哪类失败 + 证据')
ok(String(e0.effect).includes('gapMin 5→7') && String(e0.effect).includes('白名单'), '③ 果 = 改了什么（key 旧→新、白名单）')
ok(e0.source === 'dsh-evolve:测试主体#2026-12-17', '③ 边带 source')
ok(Array.isArray(e0.tags) && e0.tags.includes('自进化') && e0.tags.includes('evolve'), '③ 边带 tags')

const tmpC = mkTmp('causal')
const cf = path.join(tmpC, 'memory-index', 'causal.jsonl')
fs.mkdirSync(path.dirname(cf), { recursive: true })
fs.writeFileSync(cf, JSON.stringify({ id: 'old', cause: '旧因', effect: '旧果' }) + '\n', 'utf8')
const ap = appendCausalEdges(cf, edges)
const cLines = readLines(cf)
ok(ap.ok && ap.written === 1, '③ append 返回 written=1')
ok(cLines.length === 2 && JSON.parse(cLines[0]).id === 'old', '③ 只追加，不改旧边')
ok(JSON.parse(cLines[1]).effect.includes('gapMin 5→7'), '③ 新边是合法 JSON 且内容在')

// ---------- ④ 有界自动改：夹具 ----------
const BOUNDS = { gapMin: [2, 15] }
const makeSubject = (tmp, over = {}) => ({
  name: '测试主体',
  paramBounds: BOUNDS,
  historyKey: 'evolveHistory',
  markerKey: 'lastEvolveDay',
  stateDir: path.join(tmp, 'reports'),
  suggestFile: path.join(tmp, 'suggest.md'),
  collect: () => ({
    logLines: Array.from({ length: 30 }, () => '命令失败：world_go'),
    ledger: [], plan: {}, nowText: '', visited: '', did: '',
  }),
  ...over,
})

function greenRun(tag, stOverride) {
  const tmp = mkTmp(tag)
  const stateFile = path.join(tmp, 'state.json')
  const causalFile = path.join(tmp, 'causal.jsonl')
  const failuresFile = path.join(tmp, 'failures.jsonl')
  const initial = { config: { gapMin: 5, target: 'x' }, keepMe: 1 }
  fs.writeFileSync(stateFile, JSON.stringify(initial, null, 2), 'utf8')
  const state = JSON.parse(JSON.stringify(initial))
  const run = (selftest) => {
    const subject = makeSubject(tmp, selftest === undefined ? {} : { selftest })
    return runBoundedEvolution({
      subject, state, stateFile, day: '2026-12-17', now: 1797500000000,
      save: (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2), 'utf8'),
      causalFile, failuresFile,
    })
  }
  return { tmp, stateFile, causalFile, failuresFile, state, initial, run }
}

// 绿色路径：白名单自动改 → 备份 → selftest 全绿 → 留改动 + 写边
{
  const g = greenRun('green')
  const r = g.run(() => ({ ok: true, output: 'PASS all 29/29' }))
  ok(r.applied.length === 1 && r.applied[0].key === 'gapMin' && r.applied[0].to === 7, '④ 绿：白名单内 gapMin 5→7')
  ok(g.state.config.gapMin === 7 && g.state.config.target === 'x', '④ 绿：只动白名单键，业务键不动')
  const onDisk = JSON.parse(fs.readFileSync(g.stateFile, 'utf8'))
  ok(onDisk.config.gapMin === 7 && onDisk.config.target === 'x', '④ 绿：状态文件已落盘新值')
  const lines = readLines(g.causalFile)
  ok(r.causal?.ok && r.causal.written === 1 && lines.length === 1, '④ 绿：写 1 条因果边')
  const edge = lines.length ? JSON.parse(lines[0]) : {}
  ok(String(edge.cause).includes('命令失败多') && String(edge.effect).includes('gapMin 5→7'), '④ 绿：因果边 因→果 正确')
  ok(String(edge.source).startsWith('dsh-evolve:测试主体#2026-12-17'), '④ 绿：边带 source')
  ok(r.autoApply?.ok === true && r.autoApply.rolledBack === false, '④ 绿：autoApply 标成功')
  ok(Boolean(r.autoApply?.backupFile) && fs.existsSync(r.autoApply.backupFile), '④ 绿：改动前备份文件在')
  ok(!fs.existsSync(g.failuresFile), '④ 绿：不记失败')
}

// 红色路径：selftest 红 → 回滚到备份、不写边、记失败
{
  const g = greenRun('red')
  // 预置待批清单原文，回滚后应恢复原样（不能被这次失败的 run 追加）
  fs.writeFileSync(g.tmp + '/suggest.md', '旧待批内容\n', 'utf8')
  const r = g.run(() => ({ ok: false, output: 'FAIL 命令失败用例红' }))
  ok(r.rolledBack === true && r.autoApply?.ok === false && r.autoApply.stage === 'selftest', '④ 红：标回滚 + 失败阶段 selftest')
  ok(r.applied.length === 0 && r.attempted?.length === 1, '④ 红：applied 清空、attempted 留痕')
  ok(g.state.config.gapMin === 5 && g.state.keepMe === 1, '④ 红：内存状态回滚到备份')
  ok(fs.readFileSync(g.stateFile, 'utf8') === JSON.stringify(g.initial, null, 2), '④ 红：状态文件逐字恢复')
  ok(fs.readFileSync(g.tmp + '/suggest.md', 'utf8') === '旧待批内容\n', '④ 红：待批清单恢复原样')
  ok(!fs.existsSync(g.causalFile) || readLines(g.causalFile).length === 0, '④ 红：不写因果边')
  const fl = readLines(g.failuresFile)
  const row = fl.length ? JSON.parse(fl[0]) : {}
  ok(fl.length === 1 && row.stage === 'selftest' && row.rolledBack === true && String(row.reason).includes('FAIL'), '④ 红：失败记进 failures.jsonl')
  ok(Boolean(row.backupFile) && fs.existsSync(row.backupFile), '④ 红：备份文件留在盘上便于查')
}

// selftest 抛错 → 同样回滚记失败
{
  const g = greenRun('throw')
  const r = g.run(() => { throw new Error('boom-selftest') })
  ok(r.rolledBack === true && g.state.config.gapMin === 5 && readLines(g.causalFile).length === 0, '④ selftest 抛错 → 回滚不写边')
  ok(readLines(g.failuresFile).some((l) => l.includes('boom-selftest')), '④ selftest 抛错 → 失败记原因')
}

// 没配 selftest → 不能证明绿 → 回滚
{
  const g = greenRun('noselftest')
  const r = g.run(undefined)
  ok(r.rolledBack === true && g.state.config.gapMin === 5 && readLines(g.causalFile).length === 0, '④ 没配 selftest → 回滚不写边')
  ok(readLines(g.failuresFile).some((l) => l.includes('没有配置 selftest')), '④ 没配 selftest → 记失败原因')
}

// 写边报错 → 也回滚（不写半截）
{
  const g = greenRun('causalerr')
  fs.mkdirSync(g.causalFile) // 目标是个目录，appendFileSync 必然失败
  const r = g.run(() => ({ ok: true, output: 'green' }))
  ok(r.rolledBack === true && r.autoApply?.stage === 'causal', '④ 写边报错 → 阶段 causal 回滚')
  ok(g.state.config.gapMin === 5 && fs.readFileSync(g.stateFile, 'utf8') === JSON.stringify(g.initial, null, 2), '④ 写边报错 → 状态回滚')
}

// dry 跑：不改、不备份、不写边、不记失败
{
  const g = greenRun('dry')
  const r = runBoundedEvolution({
    subject: makeSubject(g.tmp, { selftest: () => ({ ok: true }) }),
    state: g.state, stateFile: g.stateFile, day: '2026-12-17', now: 1797500000000, dryRun: true,
    save: (s) => fs.writeFileSync(g.stateFile, JSON.stringify(s, null, 2), 'utf8'),
    causalFile: g.causalFile, failuresFile: g.failuresFile,
  })
  ok(r.skipped === 'dry-run' && r.autoApply === null, '④ dry：不改不跑 selftest')
  ok(g.state.config.gapMin === 5 && !fs.existsSync(g.causalFile) && !fs.existsSync(g.failuresFile), '④ dry：无落盘改动/边/失败')
  ok(!fs.readdirSync(g.tmp).some((f) => f.includes('.bak-evolve-')), '④ dry：不留备份垃圾')
}

console.log(`\n${pass}/${pass + fail} PASS`)
process.exit(fail ? 1 : 0)
