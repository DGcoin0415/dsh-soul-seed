// 自测：命令被拒只记内部状态、不进唤醒队列（2026-12-13 master 定）
// 根因：noteGuideHint 原来往 wake.news 塞「命令被拒…工具执行失败」，
// 被 URGENT_RE 匹配「失败」→ 当限时活叫醒主会话 → master 收到「命令被拒」噪音。
import fs from 'node:fs'
import path from 'node:path'
import './lib/world-queue.mjs' // 能载入 = 语法/依赖 OK

let pass = 0, fail = 0
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}

const src = fs.readFileSync(path.resolve('lib/world-queue.mjs'), 'utf8')

// ① noteGuideHint 函数体不再碰 wake.news，改走 noteRejectState
const fnStart = src.indexOf('function noteGuideHint')
const fnEnd = src.indexOf('\n}', fnStart)
const fnSrc = src.slice(fnStart, fnEnd)
ok(fnStart > 0 && !/\.news/.test(fnSrc), 'noteGuideHint 里不再碰 wake.news')
ok(/noteRejectState\(toolName, argumentsObj, msg\)/.test(fnSrc), 'noteGuideHint 改走 noteRejectState')

// ② 重试第 2 次失败也不再 remind 进 news
const dupAt = src.indexOf('同一动作第 2 次失败（先停手查说明书')
ok(dupAt > 0 && !/remind\(w,/.test(src.slice(dupAt - 200, dupAt + 200)), '重试第 2 次失败不再 remind 进 news')

// ③ 旧的「命令被拒…按 Y41 先查说明书」news 模板已删
ok(!/命令被拒：\$\{toolName\}/.test(src), '旧的「命令被拒」news 模板已删')

// ④ 拒绝记录落到 command-rejects.jsonl
ok(/command-rejects\.jsonl/.test(src), '拒绝记到 state/command-rejects.jsonl')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
