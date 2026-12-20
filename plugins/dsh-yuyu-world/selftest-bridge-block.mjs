// P0-4（12-18 清单）：桥条目被拦截库拦住后必须标失效，别让下一拍原样重试。
import { markBridgeBlocked } from './lib/bridge-block.mjs'

let pass = 0, fail = 0
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('PASS ' + name + (detail ? ' · ' + detail : '')) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' · ' + detail : '')) }
}

const args = { id: 'task-1' }
const sig = `world_do|${JSON.stringify(args)}`

// 1) 同一签名命中 → 标 blocked，带 ruleId
{
  const wake = { manualTasks: [{ text: `${sig}`, done: false }] }
  const n = markBridgeBlocked(wake, 'world_do', args, { deny: true, ruleId: 'I1', reason: '同一命令失败两次' })
  ok('同签名条目被标 blocked', n === 1 && wake.manualTasks[0].status === 'blocked', `n=${n} status=${wake.manualTasks[0].status}`)
  ok('ruleId 写进去', wake.manualTasks[0].ruleId === 'I1', wake.manualTasks[0].ruleId)
}

// 2) 只含工具名 + JSON 的条目也认
{
  const wake = { manualTasks: [{ text: '去做 world_go {"place":"beach"}', done: false }] }
  const n = markBridgeBlocked(wake, 'world_go', { place: 'beach' }, { deny: true })
  ok('同一个工具+JSON 的模糊条目也标', n === 1 && wake.manualTasks[0].status === 'blocked', `n=${n}`)
}

// 3) 已 done / 已 expired / 别的命令 → 不动
{
  const wake = { manualTasks: [
    { text: sig, done: true },
    { text: sig, expired: true },
    { text: 'world_go {"place":"market"}', done: false },
  ] }
  const n = markBridgeBlocked(wake, 'world_do', args, { deny: true })
  ok('done/expired/无关条目都不动', n === 0 && !wake.manualTasks.some((t) => t.status === 'blocked'), `n=${n}`)
}

// 4) 没有 manualTasks 也不炸
{
  ok('manualTasks 缺失安全返回 0', markBridgeBlocked({}, 'world_do', args, { deny: true }) === 0)
  ok('wake 为空安全返回 0', markBridgeBlocked(null, 'world_do', args, { deny: true }) === 0)
}

// 5) 已 blocked 的再次进来不重复计数
{
  const wake = { manualTasks: [{ text: sig, status: 'blocked', ruleId: 'I1' }] }
  ok('已 blocked 不重复标', markBridgeBlocked(wake, 'world_do', args, { deny: true }) === 0)
}

console.log(`\n${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
