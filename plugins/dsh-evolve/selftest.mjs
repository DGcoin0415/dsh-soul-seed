import fs from 'node:fs'
import path from 'node:path'
import { countSignals, diagnose, proposeParams, applyParams, rollbackLast, renderReport, runEvolution } from './lib/engine.mjs'

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + ' ' + m)

const BOUNDS = { idleMin: [5, 30], gapMin: [2, 15], urgentGapMin: [1, 10] }
const subject = {
  name: '测试主体',
  paramBounds: BOUNDS,
  historyKey: 'evolveHistory',
  markerKey: 'lastEvolveDay',
  routines: [{ name: '吃', test: /吃/ }],
}

// 1) 信号计数
const sig = countSignals([
  '自动干活：这一轮没有能直接做的事',
  '跳过重复补发：world_go',
  '命令失败：world_go',
  'master 锁：x',
  '出发：步行',
])
ok(sig.idle === 1 && sig.dupSkip === 1 && sig.cmdFail === 1 && sig.masterLock === 1 && sig.depart === 1, '信号计数')

// 2) 诊断
const diag = diagnose(
  {
    logLines: Array.from({ length: 40 }, (_, i) => (i % 2 ? '命令失败：world_go' : '自动干活：这一轮没有能直接做的事')),
    ledger: [],
    state: { config: { gapMin: 5, urgentGapMin: 2, idleMin: 9 } },
    plan: { items: [] },
    nowText: '',
    visited: '',
    did: '吃两个包子',
  },
  subject,
)
const titles = diag.findings.map((f) => f.title)
ok(titles.includes('空转太多'), '诊断空转')
ok(titles.includes('命令失败多'), '诊断失败')
ok(!titles.includes('固定点漏了'), '固定点做过就不报')

// 3) 参数有界
const props = proposeParams({ state: { config: { gapMin: 5, urgentGapMin: 2, idleMin: 9 } } }, { signals: { idle: 30, cmdFail: 12 }, total: 40 }, subject)
for (const p of props) {
  const [lo, hi] = BOUNDS[p.key]
  ok(p.to >= lo && p.to <= hi, `${p.key} 在界内`)
}

// 4) 应用/回滚/超界/白名单
const st = { config: { gapMin: 5 } }
ok(applyParams(st, [{ key: 'gapMin', from: 5, to: 7, why: 't' }], subject).length === 1 && st.config.gapMin === 7, '应用')
ok(rollbackLast(st, subject) && st.config.gapMin === 5, '回滚')
const st2 = { config: { idleMin: 9 } }
applyParams(st2, [{ key: 'idleMin', from: 9, to: 999, why: 't' }], subject)
ok(st2.config.idleMin === BOUNDS.idleMin[1], '超界夹上限')
const st3 = { config: { target: 'x' } }
applyParams(st3, [{ key: 'target', from: 'x', to: 'y', why: 't' }], subject)
ok(st3.config.target === 'x', '白名单外不动')

// 5) runEvolution 全链路（临时目录）
const tmp = path.join(process.env.TEMP || '/tmp', `evolve-test-${Date.now()}`)
const state = { config: { gapMin: 5, urgentGapMin: 2, idleMin: 9 } }
const r = runEvolution({
  subject: {
    ...subject,
    stateDir: tmp,
    suggestFile: path.join(tmp, 'suggest.md'),
    collect: () => ({
      logLines: Array.from({ length: 30 }, () => '命令失败：world_go'),
      ledger: [],
      plan: { items: [] },
      nowText: '',
      visited: '',
      did: '吃',
    }),
  },
  state,
  now: Date.now(),
})
ok(r.findings.length >= 1, 'run 出问题清单')
ok(r.applied.length >= 1, 'run 调了参数')
ok(fs.existsSync(path.join(tmp, 'suggest.md')), '待批清单落盘')
ok(state.lastEvolveDay, '标记当天已跑')

// 6) 同一天第二次不再调
const state2 = { config: { gapMin: 5 }, lastEvolveDay: r.day }
const r2 = runEvolution({
  subject: { ...subject, collect: () => ({ logLines: Array(30).fill('命令失败：x'), ledger: [], plan: {}, did: '' }) },
  state: state2,
  day: r.day,
})
ok(r2.skipped === 'today-done' && r2.applied.length === 0, '同一天不重复调')
