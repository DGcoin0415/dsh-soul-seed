// 2026-12-13 selftest：兜底动作让路（已排队 ≠ 已出发）
// 覆盖：worldQueueBusy(queueFile) —— 队列里有没有 world_go / world_do
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { worldQueueBusy } from './lib/home-life.mjs'

let pass = 0
let fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-qy-'))
const f = path.join(dir, 'queue.json')

// 1. 没有文件 -> 不忙
ok('无 queue.json 时不拦', worldQueueBusy(f) === false)

// 2. 空队列 -> 不忙
fs.writeFileSync(f, JSON.stringify({ size: 0, items: [] }), 'utf8')
ok('空队列不拦', worldQueueBusy(f) === false)

// 3. 队列里只有生活杂项 -> 不忙
fs.writeFileSync(f, JSON.stringify({ size: 1, items: [{ tool: 'world_do', args: {} }] }), 'utf8')
ok('world_do 在队列里 -> 拦', worldQueueBusy(f) === true)

// 4. 只有 world_go -> 拦
fs.writeFileSync(f, JSON.stringify({ size: 1, items: [{ tool: 'world_go', args: { place: 'seafood' } }] }), 'utf8')
ok('world_go 在队列里 -> 拦', worldQueueBusy(f) === true)

// 5. 非真动作（world_now）-> 不忙
fs.writeFileSync(f, JSON.stringify({ size: 1, items: [{ tool: 'world_now', args: {} }] }), 'utf8')
ok('world_now 在队列里 -> 不拦', worldQueueBusy(f) === false)

// 6. 坏文件 -> 不忙（fail-soft，不抛）
fs.writeFileSync(f, '{bad json', 'utf8')
ok('坏 json -> 不抛、不拦', worldQueueBusy(f) === false)

try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}

console.log(`\n${pass} 过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
