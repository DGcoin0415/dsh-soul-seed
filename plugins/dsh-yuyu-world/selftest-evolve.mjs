import { countSignals, diagnose, proposeParams, applyParams, PARAM_BOUNDS, ROUTINES, makeSubject } from './lib/evolve.mjs'
import { rollbackLast } from '../dsh-evolve/lib/engine.mjs'

const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + ' ' + m)

// 1) 信号计数（通用引擎，鱼世界用默认 patterns）
const sig = countSignals([
  '自动干活：这一轮没有能直接做的事（去哪由轨道定）',
  '跳过重复补发：world_go',
  '世界命令失败：world_go',
  'master 锁：x 是 master 定的目的地',
  '出发：步行到某地',
])
ok(sig.idle === 1 && sig.dupSkip === 1 && sig.cmdFail === 1 && sig.masterLock === 1 && sig.depart === 1, '信号计数')

// 2) 诊断：空转多 + 命令失败多 → 出 P0/P1
const subject = makeSubject('C:/Users/Administrator/.dsh/yuyu')
const diag = diagnose(
  {
    day: '2026-12-09',
    logLines: Array.from({ length: 40 }, (_, i) => (i % 2 ? '世界命令失败：world_go' : '自动干活：这一轮没有能直接做的事')),
    ledger: [],
    state: { config: { gapMin: 5, urgentGapMin: 2, idleMin: 9 } },
    plan: { items: [] },
    incidents: [],
    nowText: '今天做过：吃两个肉包',
    visited: '家',
    did: '吃两个肉包',
  },
  subject,
)
const titles = diag.findings.map((f) => f.title)
ok(titles.includes('空转太多'), '诊断出空转')
ok(titles.includes('命令失败多'), '诊断出命令失败')
ok(titles.includes('固定点漏了'), '诊断出固定点漏（菜园/洗漱）')

// 3) 参数建议有界
const props = proposeParams(
  { state: { config: { gapMin: 5, urgentGapMin: 2, idleMin: 9 } } },
  { signals: { idle: 30, cmdFail: 12, paused: 0 }, total: 40 },
  subject,
)
for (const p of props) {
  const [lo, hi] = PARAM_BOUNDS[p.key]
  ok(p.to >= lo && p.to <= hi, `参数 ${p.key} 在界内（${lo}-${hi}）`)
}

// 4) 应用 + 回滚
const state = { config: { gapMin: 5, urgentGapMin: 2 } }
const applied = applyParams(state, [{ key: 'gapMin', from: 5, to: 7, why: 'test' }], subject)
ok(applied.length === 1 && state.config.gapMin === 7, '应用参数')
const rb = rollbackLast(state, subject)
ok(rb && state.config.gapMin === 5, '回滚参数')

// 5) 超界被夹住
const state2 = { config: { idleMin: 9 } }
applyParams(state2, [{ key: 'idleMin', from: 9, to: 999, why: 'test' }], subject)
ok(state2.config.idleMin === PARAM_BOUNDS.idleMin[1], '超界夹到上限')

// 6) 白名单外的不动
const state3 = { config: { target: 'x' } }
applyParams(state3, [{ key: 'target', from: 'x', to: 'y', why: 'test' }], subject)
ok(state3.config.target === 'x', '白名单外的参数不动')

// 7) 固定点表在
ok(ROUTINES.length === 3 && ROUTINES.some((r) => r.name === '吃'), '固定点表')
