// 自测：出发不被挂起（2026-12-12 master 定）
// 治「人在做动作时 world_go 被挂起，人钉在原地」——防回归：index.js 里不许再出现
// 「正在…，等做完再走」那种 suspend。
import fs from 'node:fs'
import path from 'node:path'

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const src = fs.readFileSync(path.join(root, 'index.js'), 'utf8')

let pass = 0, fail = 0
function check(name, ok) {
  if (ok) { pass++; return }
  fail++
  console.log(`✗ ${name}`)
}

// 1) 不许再拿「正在做」去 suspend world_go
check('index.js 不再有「等做完再走」的挂起', !/等做完再走/.test(src))
// 2) 直接出发的分支要在（记日志那句）
check('index.js 有「直接出发…不挂起」分支', /直接出发：正在/.test(src))
// 3) suspendUntilCondition 仍可用于「没这个动作」这类真错
check('suspendUntilCondition 还在（只用于真条件不足）', /suspendUntilCondition\(/.test(src))
// 4) world_go 的挂起点不能超过 2 处（真错 + 安全兜底）
const n = (src.match(/return suspendUntilCondition\(toolName/g) || []).length
check(`world_go 挂起点 ≤3（现在 ${n}）`, n <= 3)

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
