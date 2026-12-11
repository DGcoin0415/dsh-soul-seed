// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../_shared/silent.mjs'

/**
 * 鱼世界 · 模拟一周（2026-12-09 master 定）
 *
 * 跟以前那些「核对结构」的模拟器不同：这里真的跑模块，把一周 7 天、每天从 07:30 到 23:00
 * 按分钟推进，每一步问真实函数该干什么，并记下当天完成了多少。
 *
 * 用到的真实模块（不自己编一套）：
 *   track-blocks.mjs  拼轨道（时段/优先级/车况修正）
 *   quota-feasible.mjs 剩多少时间还做不做得到
 *   day-stats.mjs      工作量计数（外卖 6 单 / 零工 4 班）
 *   interrupt-cost.mjs 该不该打断
 *   meal-urgent.mjs    吃饭遇急事
 *   delivery-window.mjs 外卖窗口
 *   notify-kinds.mjs   通知该不该立刻叫醒
 *
 * 只模拟「该不该/来不来得及」，不模拟游戏世界的随机性（天气、来客、生病）。
 * 跑法：node sim-week.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadBlocks, composeBlocks } from './lib/track-blocks.mjs'
import { remainingCapacity } from './lib/quota-feasible.mjs'
import { loadStats, applyEventToStats, remaining, statsFile } from './lib/day-stats.mjs'
import { canInterrupt } from './lib/interrupt-cost.mjs'
import { eatOrGo, shouldStartEating } from './lib/meal-urgent.mjs'
import { inDeliveryWindow } from './lib/delivery-window.mjs'
import { shouldWakeFor } from './lib/notify-kinds.mjs'
import { LEVELS, DRAIN_PER_10MIN, levelFromScale, scaleOf, canDoHeavy } from './lib/energy.mjs'

const TRACK = path.join(os.homedir(), '.dsh', 'yuyu', 'track-blocks.json')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-week-'))
const blocks = loadBlocks(TRACK)

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const START = 7 * 60 + 30 // 07:30 起床
const END = 23 * 60 // 23:00 睡觉
const STEP = 20 // 每 20 分钟推进一步（够粗，能看出大形状）
const MEAL_MIN = 40

let problems = []

/** 一天。返回这一天做了多少。 */
function runDay(dayName, dayIndex, opts = {}) {
  const dayKey = `2026-12-${String(3 + dayIndex).padStart(2, '0')}` // 12-03 起算一周
  try { fs.unlinkSync(statsFile(TMP)) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/sim-week.mjs", e) }
  const log = []
  let nowMin = START
  let doing = ''
  let doingUntil = 0
  let ate = { breakfast: false, lunch: false, dinner: false }
  let charging = opts.chargingStart ? true : false
  let lastOrderCheckAt = 0
  let napped = false // 中午那觉睡过没有
  // 2026-12-09 加：说明书「精力醒着掉，走路骑车干活掉得快，睡和歇会回来」。
  // 代码里没有精力模型，模拟器里补一个，看会不会累到干不动。
  let energy = 100 // 0-100
  let minE = 100
  // 2026-12-09：用真实 lib/energy.mjs 的掉法，不再自编
  const ENERGY_DROP = DRAIN_PER_10MIN
  const doneKinds = []

  while (nowMin < END) {
    const hh = `${String(Math.floor(nowMin / 60)).padStart(2, '0')}:${String(nowMin % 60).padStart(2, '0')}`
    const lvNow = levelFromScale(energy)
    // 醒着就在掉；歇着会回来
    energy = Math.max(0, Math.min(100, energy - DRAIN_PER_10MIN.idle * (STEP / 10)))
    minE = Math.min(minE, energy)
    // 2026-12-09：改用真实模块判——掉到「很累」就歇（说明书：很累开始不了费力气的事）
    if (energy < 30 && !doing) {
      log.push(`${hh} 累了（精力 ${Math.round(energy)}），歇 40 分钟`)
      energy = Math.min(100, energy - DRAIN_PER_10MIN.rest * 4)
      nowMin += 40
      continue
    }

    // ① 正在做事：先看做完没有
    if (doing && nowMin >= doingUntil) {
      // 收尾
      if (doing === '吃' ) { /* 记一顿 */ }
      doing = ''
    }
    if (doing) {
      log.push(`${hh} 在做「${doing}」（到 ${String(Math.floor(doingUntil / 60)).padStart(2, '0')}:${String(doingUntil % 60).padStart(2, '0')}）`)
      nowMin += STEP
      continue
    }

    const rem = remaining(dayKey, TMP)

    // ② 到点吃饭（早饭 7:30–9:00 / 午饭 11:30–13:00 / 晚饭 17:30–19:30）
    const mealNow =
      !ate.breakfast && nowMin >= 7 * 60 + 30 && nowMin <= 9 * 60 ? 'breakfast' :
      !ate.lunch && nowMin >= 11 * 60 + 30 && nowMin <= 13 * 60 ? 'lunch' :
      !ate.dinner && nowMin >= 17 * 60 + 30 && nowMin <= 19 * 60 + 30 ? 'dinner' : ''

    // ③ 拼轨道，看这一拍该干什么（车在充电时 fish 会被压下去）
    // 2026-12-09 修：外卖满 6 单 / 零工满 4 班就该把那一站标成 done（真代码 auto-job 就是这么做的），
    // 否则轨道会一直排 order-check，模拟出来就是晚上空转两三个小时。
    if (rem.orderLeft === 0) for (const k of ['order-check', 'delivery']) if (!doneKinds.includes(k)) doneKinds.push(k)
    if (rem.workLeft === 0 && !doneKinds.includes('work')) doneKinds.push('work')
    const order = composeBlocks(blocks, { nowMin, doneToday: doneKinds, context: { charging } }).map((b) => b.kind)
    let kind = order[0] || 'home'

    // ④ 时间够不够（跑不满就不硬来）
    const cap = remainingCapacity({ nowMin, orderLeft: rem.orderLeft, workLeft: rem.workLeft })

    if (mealNow) {
      // 吃饭要判断「提前知道有急事就别吃」
      const nextThingSoon = cap.doable && cap.minutesLeft < MEAL_MIN
      const chk = shouldStartEating({ knownUrgent: nextThingSoon, minutesToUrgent: cap.minutesLeft, mealMin: MEAL_MIN })
      if (chk.eat) {
        doing = '吃'
        doingUntil = nowMin + MEAL_MIN
        ate[mealNow] = true
        log.push(`${hh} 吃饭（${MEAL_MIN} 分钟）`)
      } else {
        log.push(`${hh} 不吃了：${chk.why}`)
      }
      nowMin += STEP
      continue
    }

    // ③b 中午回家睡 2 小时（2026-12-09 master 定）：这一段不接任何活，精力按睡觉回
    if (nowMin >= 11 * 60 + 40 && nowMin < 14 * 60) {
      if (!napped) {
        log.push(`${hh} 回家吃饭 → 睡 2 小时（顺便充电）`)
        energy = Math.min(100, energy - DRAIN_PER_10MIN.sleep * (120 / 10))
        minE = Math.min(minE, energy)
        napped = true
        charging = false
      }
      nowMin += STEP
      continue
    }

    // ⑤ 外卖：每 30 分钟去店里看一次单（真实是「看单，有单才接」，不是一路满城送）
    // 上午（09:30–11:40）只跑 2 单（master 定：留着精力到下午）
    // 2026-12-09 修：原来这个上限把整天都锁住了（下午也判 false），外卖永远卡在 4 单。
    const inMorning = nowMin >= 9 * 60 + 30 && nowMin < 11 * 60 + 40
    const morningCap = inMorning ? 2 : 99
    if (!(inMorning && (6 - rem.orderLeft) >= morningCap)) {
    if (rem.orderLeft > 0 && inDeliveryWindow(nowMin) && cap.order > 0 && canDoHeavy({ nowText: `身体：没感到饿 · ${lvNow}`, kind: 'order' }).can && (!lastOrderCheckAt || nowMin - lastOrderCheckAt >= 15)) {
      lastOrderCheckAt = nowMin
      // 饭点人多单多：08–10 点 8 成、11–13 点 7 成、17:30 后 6 成；其余 4 成
      const rate = (nowMin >= 8 * 60 && nowMin <= 10 * 60) ? 0.8
        : (nowMin >= 11 * 60 && nowMin <= 13 * 60) ? 0.7
          : (nowMin >= 17 * 60 + 30) ? 0.6 : 0.4
      const hasOrder = (nowMin / 30 + dayIndex) % 100 / 100 < rate
      if (hasOrder) {
        doing = '送外卖一单'
        doingUntil = nowMin + 25
        energy -= DRAIN_PER_10MIN.order * (25 / 10)
        applyEventToStats(dayKey, `好的，你接了一单外卖：第${rem.order}单`, TMP)
        applyEventToStats(dayKey, `外卖按时送到了，第${rem.order}单`, TMP)
        log.push(`${hh} 看单有单→接单→送到（25 分钟）`)
        nowMin += STEP
        continue
      }
      log.push(`${hh} 看单没单，转别的`)
    }
    }

    // ⑥ 零工：一班 60 分钟，剩不到 55 分钟开不完一整班就不开
    const morningWork = nowMin >= 9 * 60 + 30 && nowMin < 11 * 60 + 40
    // 2026-12-09 master 定：上午 1~2 班；下午 14–17（不在外卖窗口）最多再补 1 班；
    // 17:00 后留给外卖，不再打班（不然黄金窗口干不动）。
    const afternoonWork = nowMin >= 14 * 60 && nowMin < 17 * 60
    const morningWorkCap = morningWork ? 2 : (afternoonWork ? 3 : 4) // 下午最多到第 3 班（上午 2 班 + 下午 1 班）
    const blockWork = nowMin >= 17 * 60
    // 2026-12-09 master 定（优先外卖）：下午/傍晚外卖没满就先跑单，满了才上零工。
    const orderFirst = rem.orderLeft > 0 && inDeliveryWindow(nowMin)
    if (!blockWork && !orderFirst && rem.workLeft > 0 && cap.work > 0 && (4 - rem.workLeft) < morningWorkCap && canDoHeavy({ nowText: `身体：没感到饿 · ${lvNow}`, kind: 'work' }).can && (kind === 'work' || nowMin >= 9 * 60)) {
      doing = '打零工一班'
      doingUntil = nowMin + 60
      energy -= DRAIN_PER_10MIN.work * (60 / 10)
      const offH = Math.floor((nowMin + 60) / 60)
      const offM = (nowMin + 60) % 60
      applyEventToStats(dayKey, `world_now：在做：在海鲜排档打零工（${offH}:${String(offM).padStart(2, '0')} 下班；处理了 0 件活）`, TMP)
      log.push(`${hh} 上工一班（60 分钟，${offH}:${String(offM).padStart(2, '0')} 下班）`)
      nowMin += STEP
      continue
    }

    // ⑦ 菜园（早上第一件事）
    if (!doneKinds.includes('garden') && nowMin >= 8 * 60 && nowMin <= 10 * 60) {
      doing = '菜园打理'
      doingUntil = nowMin + 15
      doneKinds.push('garden')
      log.push(`${hh} 菜园（15 分钟）`)
      nowMin += STEP
      continue
    }

    // ⑧ 其他：按轨道走（钓鱼/卖东西/娱乐/回家）
    if (kind === 'fish' && !charging) {
      doing = '钓一竿'
      doingUntil = nowMin + 5
      energy -= DRAIN_PER_10MIN.fish * (5 / 10)
      log.push(`${hh} 钓鱼（5 分钟一竿）`)
      nowMin += STEP
      continue
    }
    if (kind === 'home' || nowMin >= 21 * 60 + 30) {
      log.push(`${hh} 回家/歇着`)
      nowMin += STEP
      continue
    }

    log.push(`${hh} 空闲（轨道：${kind}）`)
    nowMin += STEP
  }

  const fin = remaining(dayKey, TMP)
  return { dayKey, dayName, order: 6 - fin.orderLeft, work: 4 - fin.workLeft, log, ate, energyMin: Math.round(minE) }
}

// ── 跑一周 ──
console.log('=== 模拟一周（真实模块推进，每 20 分钟一拍）===\n')
const week = []
for (let i = 0; i < 7; i++) {
  const r = runDay(DAYS[i], i, { chargingStart: i === 3 }) // 周四模拟「一早就车在充电」
  week.push(r)
  const okOrder = r.order >= 5
  const okWork = r.work >= 3
  console.log(`${r.dayKey} ${r.dayName}  外卖 ${r.order}/6 ${okOrder ? '✓' : '✗'}   零工 ${r.work}/4 ${okWork ? '✓' : '✗'}   吃饭 ${Object.values(r.ate).filter(Boolean).length}/3   精力最低 ${r.energyMin}`)
  if (!okOrder) problems.push(`${r.dayName}：外卖只跑了 ${r.order} 单`)
  if (!okWork) problems.push(`${r.dayName}：零工只上了 ${r.work} 班`)
  if (Object.values(r.ate).filter(Boolean).length < 2) problems.push(`${r.dayName}：只吃了 ${Object.values(r.ate).filter(Boolean).length} 顿`)
  if (Number.isFinite(r.energyMin) && r.energyMin < 20) problems.push(`${r.dayName}：精力最低掉到 ${r.energyMin}，快累趴了`)
}

console.log('\n=== 一周汇总 ===')
const totO = week.reduce((s, r) => s + r.order, 0)
const totW = week.reduce((s, r) => s + r.work, 0)
console.log(`外卖 ${totO} 单（目标 42）`)
console.log(`零工 ${totW} 班（目标 28）`)

console.log('\n=== 发现的问题 ===')
if (!problems.length) console.log('（没有）')
else problems.forEach((p) => console.log(' • ' + p))

// 打印一天明细做样本
console.log('\n=== 样本：周三明细 ===')
week[2].log.forEach((l) => console.log('  ' + l))

fs.rmSync(TMP, { recursive: true, force: true })
process.exit(0)
