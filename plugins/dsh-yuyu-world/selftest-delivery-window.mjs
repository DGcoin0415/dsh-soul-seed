// 2026-12-14 自测：delivery-window.mjs 的 SPOT_WINDOWS 里每个店 id 必须真存在。
// 事故背景：master 抓「店的外卖时间没有分开记吗」——一查发现 SPOT_WINDOWS 里 5 家 id 跟世界对不上
// （cafe-corner/noodle/res-kitchen/qiantan-milktea/bbq），inSpotWindow 找不到 key 就放行，
// 这几家的窗口写了等于白写，白跑好几趟。这条自测就是防它再漂。
//
// 按 A39「清单类硬编码必须有 selfcheck 核对」：自测直接读源码的 SPOT_WINDOWS + 读台账 shops.jsonl /
// state/place-hours.json，逐条验「id 真存在」，跑一条命令就报，不靠人肉核。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SPOT_WINDOWS, inSpotWindow, inDeliveryWindow } from './lib/delivery-window.mjs'

let pass = 0
let fail = 0
function ok(cond, name) {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}`) }
}

const YUYU = path.join(os.homedir(), '.dsh', 'yuyu')

function loadIds(file, pick) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim()
    if (!raw) return new Set()
    if (file.endsWith('.jsonl')) {
      return new Set(raw.split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => r.id).filter(Boolean))
    }
    return new Set(Object.keys(JSON.parse(raw)))
  } catch { return new Set() }
}

// 两个台账里出现过的 id 合起来（有的店只在一边记过）
const shopIds = loadIds(path.join(YUYU, 'ledger', 'shops.jsonl'))
const hoursIds = loadIds(path.join(YUYU, 'state', 'place-hours.json'))
const known = new Set([...shopIds, ...hoursIds])
const has = (id) => shopIds.has(id) || hoursIds.has(id)

console.log(`台账里认得的店：shops.jsonl ${shopIds.size} 家 / place-hours.json ${hoursIds.size} 条`)

// —— 核心：SPOT_WINDOWS 的每个 key 必须真存在 ——
console.log('\nSPOT_WINDOWS 的 id 核对：')
let bad = 0
for (const id of Object.keys(SPOT_WINDOWS)) {
  if (has(id)) { pass++; console.log(`  ok   ${id}`) }
  else { fail++; bad++; console.log(`  FAIL ${id} —— 台账里查无此店（id 漂了）`) }
}
ok(bad === 0, `SPOT_WINDOWS 里 ${Object.keys(SPOT_WINDOWS).length} 家全部能对上台账`)

// —— 事故里那 5 个错 id 不能复活 ——
console.log('\n旧错 id 不能复活：')
for (const ghost of ['cafe-corner', 'noodle', 'res-kitchen', 'qiantan-milktea', 'bbq']) {
  ok(!(ghost in SPOT_WINDOWS), `旧 id「${ghost}」已从 SPOT_WINDOWS 移除`)
}

// —— 改对了的 5 家，窗口值也要对 ——
console.log('\n改过 id 的 5 家，窗口值复核（分钟数）：')
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name)
eq(SPOT_WINDOWS['street-coffee'], [[510, 630], [840, 990]], '街角咖啡 08:30–10:30、14:00–16:30')
eq(SPOT_WINDOWS['oldtown-noodles'], [[660, 810], [1020, 1200]], '老街面馆 11:00–13:30、17:00–20:00')
eq(SPOT_WINDOWS.wanli, [[660, 810], [1020, 1230]], '湾里人家 11:00–13:30、17:00–20:30')
eq(SPOT_WINDOWS['milk-tea'], [[840, 1020], [1140, 1320]], '浅滩奶茶 14:00–17:00、19:00–22:00')
eq(SPOT_WINDOWS.yuhuo, [[1020, 120]], '渔火烧烤 17:00–02:00（跨夜）')

// —— 窗口判断本身 ——
console.log('\ninSpotWindow 行为：')
ok(inSpotWindow('street-coffee', 9 * 60) === true, '街角咖啡 09:00 在窗口内')
ok(inSpotWindow('street-coffee', 11 * 60 + 30) === false, '街角咖啡 11:30 不在窗口内')
ok(inSpotWindow('wanli', 18 * 60) === true, '湾里人家 18:00 在窗口内')
ok(inSpotWindow('yuhuo', 23 * 60) === true, '渔火烧烤 23:00 在窗口内（跨夜）')
ok(inSpotWindow('yuhuo', 1 * 60) === true, '渔火烧烤 01:00 在窗口内（跨夜另一头）')
ok(inSpotWindow('yuhuo', 3 * 60) === false, '渔火烧烤 03:00 不在窗口内')
ok(inSpotWindow('没记过的店', 9 * 60) === true, '没记过窗口的店放行（不拦）')

// —— 全城窗口 ——
console.log('\n全城窗口：')
ok(inDeliveryWindow(9 * 60) === true, '09:00 早餐档在窗口内')
ok(inDeliveryWindow(12 * 60) === true, '12:00 午饭档在窗口内')
ok(inDeliveryWindow(15 * 60) === true, '15:00 下午档在窗口内')
ok(inDeliveryWindow(21 * 60) === true, '21:00 晚饭夜宵档在窗口内')
ok(inDeliveryWindow(3 * 60) === false, '03:00 不在任何窗口')

console.log('')
console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
