/**
 * 鱼世界 · 班活清完自测（2026-12-09 master 定）
 *
 * master：「上满了之后四件事做完才能拿到完整的工资」
 * 说明书：4 件活都处理了再加 10 贝；过时没处理的一件扣 6 贝。
 * 以前代码只发 taskIds[0]，四件活要等四次通知，中间错过就少拿 10 贝还倒扣。
 */
import { shiftTaskBlock, pendingTasks, shiftDone, tasksToHandle, shiftValue, TASKS_PER_SHIFT } from './lib/shift-tasks.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// 上班中，来了 2 件活
const WORK_2 = `12-09 周三 17:20 · 晴
你在：海鲜排档
在做：在海鲜排档打零工（18:15 下班；处理了 2 件活，没顾上 0 件）
班上有活：
· 客人嫌汤咸了 task-1 —— 10 分钟内处理
· 有人打翻饮料 task-2 —— 10 分钟内处理`

// ① 认出班活
{
  const b = shiftTaskBlock(WORK_2)
  ok(/task-1/.test(b) && /task-2/.test(b), '取到「班上有活」那一段')
  const p = pendingTasks(WORK_2)
  ok(p.length === 2, `看到 2 件活（${p.join(',')}）`)
  ok(p[0] === 'task-1', '按出现顺序排')
}

// ② 一次全处理（不是只发第一个）
{
  const todo = tasksToHandle(WORK_2)
  ok(todo.length === 2, '要处理的清单是 2 件（以前只发 task-1）')
  ok(tasksToHandle(WORK_2, 1).length === 1, '限 1 件时只给 1 件')
}

// ③ 去重：同一条 task-N 出现两次只算一件
{
  const dup = WORK_2 + '\n· 再说一遍 task-1'
  ok(pendingTasks(dup).length === 2, '重复的 task-1 不重复算')
}

// ④ 清完判断
{
  const done = shiftDone('在做：在海鲜排档打零工（18:15 下班；处理了 4 件活，没顾上 0 件）')
  ok(done.done === true, '4 件都处理了 → 这班清完')
  ok(done.missed === 0, '没漏')

  const missed = shiftDone('在做：在 X 打零工（18:15 下班；处理了 2 件活，没顾上 2 件）')
  ok(missed.done === false, '漏了 2 件 → 没清完')
  ok(/少拿 12 贝/.test(missed.why), `说清扣了多少（${missed.why}）`)
}

// ⑤ 还没到 4 件、也没漏：不算清完，但别误报
{
  const mid = shiftDone(WORK_2)
  ok(mid.done === false, '才处理 2 件 → 没清完')
}

// ⑥ 钱怎么算：满 4 件 +10 贝，漏一件 −6 贝
{
  const full = shiftValue({ pay: 55, missed: 0 })
  ok(full.total === 65, `55 + 10 = 65（算出 ${full.total}）`)
  const one = shiftValue({ pay: 55, missed: 1 })
  ok(one.total === 49, `55 − 6 = 49（算出 ${one.total}）`)
}

// ⑦ 没有班活段 → 空
ok(pendingTasks('你在：海鲜排档\n身体：没感到饿').length === 0, '没活返回空')
ok(pendingTasks('').length === 0, '空串不炸')
ok(TASKS_PER_SHIFT === 4, '一班 4 件活')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
