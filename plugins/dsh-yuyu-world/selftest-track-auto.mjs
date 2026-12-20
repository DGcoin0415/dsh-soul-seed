// 2026-12-13 master 定（C 方案）：低风险动作插件自己发，接单/花钱/跑远路交给会话。
// 这条自测就是那道闸：谁被划进「自己发」，必须写在这里，改代码时红一次。
import { isAutoOk, nextTrackCommand } from './lib/track-run.mjs'

let pass = 0
let fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}

console.log('isAutoOk：低风险动作自己发')
ok('睡觉 world_do sleep', isAutoOk({ tool: 'world_do', args: { id: 'sleep' } }) === true)
ok('洗澡 world_do bath', isAutoOk({ tool: 'world_do', args: { id: 'bath' } }) === true)
ok('回家 world_go home', isAutoOk({ tool: 'world_go', args: { place: 'home' } }) === true)
ok('吃饭 world_do eat-dish-xxx', isAutoOk({ tool: 'world_do', args: { id: 'eat-dish-1' } }) === true)
ok('看书 world_do read-x', isAutoOk({ tool: 'world_do', args: { id: 'read-shoudeng-riji' } }) === true)
ok('打扫 world_do clean', isAutoOk({ tool: 'world_do', args: { id: 'clean' } }) === true)

console.log('isAutoOk：要花钱/占额度/出远门的交给会话')
ok('接活 world_do task-1', isAutoOk({ tool: 'world_do', args: { id: 'task-1' } }) === false)
ok('卖鱼 world_do sell-xxx', isAutoOk({ tool: 'world_do', args: { id: 'sell-carp' } }) === false)
ok('钓鱼 world_do cast-bait', isAutoOk({ tool: 'world_do', args: { id: 'cast-bait-worm' } }) === false)
ok('点单 world_do menu', isAutoOk({ tool: 'world_do', args: { id: 'menu' } }) === false)
ok('去海鲜排档 world_go', isAutoOk({ tool: 'world_go', args: { place: 'seafood-stall' } }) === false)
ok('看单 world_do order-x', isAutoOk({ tool: 'world_do', args: { id: 'order-1' } }) === false)
ok('空命令', isAutoOk(null) === false)

console.log('handoff 的步骤不再被重复取')
const track = [
  { i: 1, text: '接活', id: 'task-1', state: 'handoff' },
  { i: 2, text: '洗澡', id: 'bath' },
]
const nx = nextTrackCommand(track)
ok('跳过 handoff，取到洗澡', nx.ok === true && nx.step.i === 2)

console.log(`\n${pass} 通过，${fail} 失败`)
process.exit(fail ? 1 : 0)
