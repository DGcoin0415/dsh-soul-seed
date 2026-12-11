/**
 * 鱼世界 · 班活不重复发自测（2026-12-09 定）
 *
 * 21:03 实录：同一秒把 task-1 连发 4 次，世界回三次
 *   [E_RULE] 班上现在没有要处理的活
 * 原因：pendingTasks 从 world_now 抽 task-N，但世界处理完一件后状态不会立刻刷新，
 * 第 2 轮拿到的还是旧快照 → 同一个 task-1 反复发。
 * 修法：本次 tick 发过的 id 记进 sentIds，再拿到就不再发。
 */
import { pendingTasks } from './lib/shift-tasks.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// 模拟 tick 内的去重逻辑（和 wake-tick 里那段一致）
function runTick(snapshots) {
  const sentIds = new Set()
  const sent = []
  for (let round = 0; round < 4; round += 1) {
    const freshT = snapshots[Math.min(round, snapshots.length - 1)]
    const todo = pendingTasks(freshT).filter((x) => !sentIds.has(x))
    if (!todo.length) break
    const tid = todo[0]
    sentIds.add(tid)
    sent.push(tid)
  }
  return sent
}

// ① 状态一直不刷新（世界还没更新）→ 只发一次，不重复
{
  const same = '在做：在海鲜排档打零工（21:29 下班）\n班上来活：task-1 送一份炒饭'
  const sent = runTick([same, same, same, same])
  ok(sent.length === 1, `状态不刷新时只发 1 次（实际 ${sent.length}）`)
  ok(sent[0] === 'task-1', '发的是 task-1')
}

// ② 状态陆续刷新出新的 → 各发一次
{
  const s1 = '班上来活：task-1'
  const s2 = '班上来活：task-1\ntask-2 擦桌子'
  const s3 = '班上来活：task-1\ntask-2 擦桌子\ntask-3 拖地'
  const sent = runTick([s1, s2, s3, s3])
  ok(sent.length === 3, `刷新三次就发三件（实际 ${sent.length}）`)
  ok(JSON.stringify(sent) === JSON.stringify(['task-1', 'task-2', 'task-3']), '按顺序发、不重复')
}

// ③ 完全没有班活 → 一件都不发
{
  const sent = runTick(['在做：在海鲜排档打零工', '在做：在海鲜排档打零工'])
  ok(sent.length === 0, '没班活 → 一件不发')
}

// ④ 最多 4 件（一班就 4 件）
{
  const many = 'task-1\ntask-2\ntask-3\ntask-4\ntask-5\ntask-6'
  const sent = runTick([many, many, many, many])
  ok(sent.length <= 4, `最多发 4 件（实际 ${sent.length}）`)
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)