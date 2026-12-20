// 2026-12-15 扫同类：车「在充电」不等于不能骑——电量 ≥60% 拔电骑走，只有 <60% 或在修才算没车。
// 所有判「车能不能用」的地方必须走 lib/travel-by.mjs 的 chargeState；用源码检查钉死，改坏了默认红。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chargeState } from './lib/travel-by.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const read = (p) => fs.readFileSync(path.join(dir, p), 'utf8')
let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok  ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

// 1) 纯函数口径：在充电电够能骑；不到六成/在修不能骑
ok(chargeState('电动车：停在家楼下（电还有 96%，在充电）').canRideCharging === true, '在充电 96% → 能骑')
ok(chargeState('电动车：停在家楼下（电还有 59%，在充电）').canRideCharging === false, '在充电 59% → 不能骑')
ok(chargeState('电动车：停在车行（电还有 80%，在修）').canRideCharging === false, '在修 80% → 不能骑')

// 2) 五个消费点都走同口径（别再各写一条 /在充电/ 正则）
const decide = read('lib/decide.mjs')
ok(/chargeState\(tNow\)/.test(decide) && /canRideCharging/.test(decide), 'decide.mjs 用 chargeState')
const autoJob = read('lib/auto-job.mjs')
ok(/chargeState\(text\)/.test(autoJob) && /canRideCharging/.test(autoJob), 'auto-job.mjs 用 chargeState')
const wakeTick = read('lib/wake-tick.mjs')
ok(/chargeState\(nowTxtT\)/.test(wakeTick) && /canRideCharging/.test(wakeTick), 'wake-tick.mjs 用 chargeState')
const guard = read('lib/guard.mjs')
ok(/import \{[^}]*chargeState[^}]*\} from '\.\/travel-by\.mjs'/.test(guard) && /isBlockedForCharging|canRideCharging|chargeState\(/.test(guard), 'guard.mjs 用 chargeState')
const index = read('index.js')
ok(/pctW\s*>=\s*60/.test(index) && /brokenW/.test(index), 'index.js 在充电判不能骑前先看电量和在修')

// 3) 旧的裸判写法不能回来（在非自测代码里）
const files = ['lib/decide.mjs', 'lib/auto-job.mjs', 'lib/wake-tick.mjs', 'lib/guard.mjs', 'index.js', 'lib/act.mjs', 'lib/mcp-call.mjs']
const bad = []
for (const f of files) {
  const src = read(f)
  for (const [i, line] of src.split('\n').entries()) {
    if (/bikeCharging|chargingW|bikeChargingT|charging\s*=/.test(line) && /\/在充电/.test(line) && !/chargeState|canRideCharging|pctW/.test(line)) {
      bad.push(`${f}:${i + 1}`)
    }
  }
}
ok(bad.length === 0, `没有旧的裸「在充电=不能骑」判法（${bad.join(', ') || '无'}）`)

console.log(`\n全过：${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
