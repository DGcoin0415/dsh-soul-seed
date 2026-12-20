// 自测：预排写盘前的硬校验（2026-12-13 master 定「track-vars 预排写入必须带 id，不合法的不写」）
import { validStep, sanitizePlan } from './lib/track-vars.mjs'
import { nextTrackCommand } from './lib/track-run.mjs'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }

// 一、单步校验
ok(validStep({ action: 'go', place: 'home' }), 'go 带 place → 合法')
ok(!validStep({ action: 'go' }), 'go 没 place → 不合法')
ok(validStep({ action: 'do', id: 'task-1' }), 'do 带 id → 合法')
ok(!validStep({ action: 'do', text: '在海鲜排档打零工' }), 'do 只有文字没 id → 不合法（就是卡死那条）')
ok(!validStep({ action: 'do', id: '<饵>' }), 'do 里是占位符 → 不合法')
ok(!validStep(null), 'null → 不合法')

// 二、整份预排过滤
const bad = {
  date: '2026-12-14',
  blocks: [
    { id: 'b1', label: '晚段', steps: [{ action: 'go', place: 'order-near' }, { action: 'do', text: '在海鲜排档打零工' }] },
    { id: 'b2', label: '收尾', steps: [{ action: 'do', id: 'clean' }] },
  ],
}
const { plan, dropped } = sanitizePlan(bad)
ok(dropped.length === 1, '只有文字那一步被丢掉，别的保留')
ok(plan.dropped === 1, '丢掉几条记在 plan.dropped 里（不静默）')
ok(plan.blocks[0].steps.length === 1 && plan.blocks[1].steps.length === 1, '两块的合法步骤都留着')
ok(plan.blocks[0].steps.every((s) => (s.action === 'go' ? !!s.place : !!s.id)), '写出去之后每一步都能变成命令')

// 三、执行器对坏步骤不再卡死（配合上面的过滤，双保险）
const track = [{ i: 1, action: 'do', text: '只有文字' }, { i: 2, action: 'go', place: 'home' }]
const nx = nextTrackCommand(track)
ok(nx.ok && nx.step.i === 2, '执行器跳过坏步骤，直接发第 2 步（不卡死）')
ok(track[0].state === 'failed', '坏步骤被标 failed')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
