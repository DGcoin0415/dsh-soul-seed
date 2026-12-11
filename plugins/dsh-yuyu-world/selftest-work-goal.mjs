/**
 * 鱼世界 · 去上班的目标自测（2026-12-09 加）
 *
 * 堵的是：目标原来存 wake.json 的 workGoal，同一拍里 wake-tick 拿旧副本存回去，
 * 目标被抹掉 → 每 45 秒重挑一次零工、重发 world_go → 游戏回「已经在去…的路上了」。
 * 14:34 到 14:44 撞了十来次，日志里一半「命令失败」都这么来的。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readWorkGoal, writeWorkGoal, clearWorkGoal } from './lib/work-goal.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const dir = path.join(os.tmpdir(), `wg-test-${Date.now()}`)
fs.mkdirSync(dir, { recursive: true })

ok(readWorkGoal(dir) === null, '没目标时返回 null')

writeWorkGoal(dir, { place: 'shili-sea', name: '拾力健身', pay: 55 })
const g = readWorkGoal(dir)
ok(g && g.place === 'shili-sea', '写完读得回来')
ok(g && g.pay === 55, '工钱也存了')
ok(g && Number(g.at) > 0, '带了时间戳')

// 40 分钟后当过期（人早该到了）
ok(readWorkGoal(dir, Date.now() + 41 * 60_000) === null, '超过 40 分钟算过期')

// 不依赖 wake.json：另存一份，wake 被覆盖也不影响
ok(!fs.existsSync(path.join(dir, 'wake.json')), '目标不在 wake.json 里（单独落盘）')

clearWorkGoal(dir)
ok(readWorkGoal(dir) === null, '清掉后读不到')

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
