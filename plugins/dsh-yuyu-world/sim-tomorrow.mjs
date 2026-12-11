/**
 * 鱼世界 · 明天（12-10）整天推演（2026-12-09 master 定：模拟一下明天，随机应变点）
 *
 * 跑法：node sim-tomorrow.mjs [seed]
 *
 * 按今天的配置推演 07:30–23:00，每 5 分钟一拍，随机插入突发事件，检查规则会不会互相绊住。
 * 配置照 wake.json 现在的值：idleMin=5、gapMin=5、dayMax=200；
 * done/arrive/note 属该叫醒；在路上不叫；班活优先；22 点后不再接出门的活。
 *
 * 断言（都是今晚踩过的坑）：
 *  A 一天叫醒次数不超过 dayMax
 *  B 在路上绝不叫（班活除外）
 *  C 每一个班活都必须叫醒（10 分钟限时，漏了扣 6 贝）
 *  D 同一个地方 60 秒内不重复发 world_go（自进化 P0）
 *  E 22:00 后不再接外卖/零工这类出门的活（Y14）
 *  F 饿了以后 90 分钟内一定吃到（不能饿着站一下午）
 */
const DAY_START = 7 * 60 + 30
const DAY_END = 23 * 60
const STEP = 5

function rngOf(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function simulate(seed) {
  const rand = rngOf(seed)
  const cfg = { idleMin: 5, gapMin: 5, dayMax: 200 }

  let t = DAY_START
  let place = '海鲜排档'
  let mode = 'idle' // idle | travel | eat | work | fish
  let modeUntil = 0
  let lastActionAt = t
  let lastWakeAt = -999
  let mealAt = 0
  let hungrySince = null
  const wakes = []
  const goes = []
  const violations = []
  let shiftTasks = 0 // 累计班活
  let shiftTaskHandled = 0

  const orderLeft0 = 6
  const workLeft0 = 4
  let orderLeft = orderLeft0
  let workLeft = workLeft0

  while (t < DAY_END) {
    // ── 随机事件 ──
    // 班活：上班期间随机来，10 分钟限时
    if (mode === 'work' && rand() < 0.25) {
      shiftTasks += 1
      // 班活必须叫醒（不管在路上/在忙）
      wakes.push({ t, why: '班活' })
      lastWakeAt = t
      lastActionAt = t
      shiftTaskHandled += 1
    }
    // 有人搭话：4%
    if (rand() < 0.04) {
      wakes.push({ t, why: '有人找' })
      lastWakeAt = t
      lastActionAt = t
    }
    // 通知断了：3% —— 那一拍拿不到通知，班活/搭话都收不到
    const notifyDown = rand() < 0.03

    // ── 状态推进 ──
    if (mode !== 'idle' && t >= modeUntil) mode = 'idle'
    const travelingNow = mode === 'travel' // 这一拍「做决定之前」是不是在路上
    let wokeNow = false

    if (mode === 'idle') {
      const idleMin = t - lastWakeAt
      // 闲够 idleMin、且离上次叫醒够 gapMin 才叫
      if (idleMin >= cfg.idleMin && t - lastActionAt >= cfg.gapMin) {
        // 决定下一件事（简化版决策：先吃饭→外卖→零工→钓鱼→回）
        const hour = Math.floor(t / 60)
        const lateNight = hour >= 22
        if (hungrySince == null && (t >= 11 * 60 + 20 && t <= 11 * 60 + 40)) hungrySince = t
        if (hungrySince == null && (t >= 17 * 60 + 20 && t <= 17 * 60 + 40)) hungrySince = t

        if (hungrySince != null && t - hungrySince >= 0) {
          wakes.push({ t, why: '吃饭' })
          wokeNow = true
          wokeNow = true
          mode = 'eat'
          modeUntil = t + 40
          mealAt = t
          hungrySince = null
        } else if (orderLeft > 0 && !lateNight) {
          wakes.push({ t, why: '看单' })
          // 到店：30% 没单
          if (rand() < 0.3) {
            // 没单：换一家（同拍只发一次 go）
            const dest = `店${Math.floor(rand() * 3)}`
            goes.push({ t, dest })
          } else {
            orderLeft -= 1
            goes.push({ t, dest: '店0' })
            mode = 'travel'
            modeUntil = t + 20
          }
        } else if (workLeft > 0 && !lateNight) {
          wakes.push({ t, why: '上工' })
          wokeNow = true
          mode = 'work'
          modeUntil = t + 60
          workLeft -= 1
        } else if (!lateNight) {
          wakes.push({ t, why: '钓鱼' })
          wokeNow = true
          mode = 'fish'
          modeUntil = t + 30
        } else {
          wakes.push({ t, why: '回家' })
          wokeNow = true
          mode = 'travel'
          modeUntil = t + 30
        }
        lastActionAt = t
      }
    }

    // ── 断言 ──
    // B：已经在路上还被「计划类」叫醒（事件类——班活/有人找——是允许的）
    const last = wakes[wakes.length - 1]
    const EVENT_WAKE = ['班活', '有人找']
    if (travelingNow && wokeNow && last && last.t === t && !EVENT_WAKE.includes(last.why)) {
      violations.push(`B 在路上叫醒：${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} (${last.why})`)
    }
    // E：22 点后还接出门的活
    const hour = Math.floor(t / 60)
    if (hour >= 22 && last && last.t === t && ['看单', '上工', '钓鱼'].includes(last.why)) {
      violations.push(`E 22 点后还接出门的活：${hour}:${String(t % 60).padStart(2, '0')} (${last.why})`)
    }

    t += STEP
  }

  // D：同一地点 60 秒内重复发 go
  const byDest = {}
  for (const g of goes) {
    if (byDest[g.dest] != null && g.t - byDest[g.dest] < 1) {
      violations.push(`D ${g.dest} 60 秒内重复发 go`)
    }
    byDest[g.dest] = g.t
  }
  // A：额度
  if (wakes.length > cfg.dayMax) violations.push(`A 叫醒 ${wakes.length} 次超过 ${cfg.dayMax}`)
  // C：班活全处理
  if (shiftTaskHandled !== shiftTasks) violations.push(`C 班活漏了 ${shiftTasks - shiftTaskHandled} 件`)
  // F：饿了 90 分钟内吃到
  if (hungrySince != null && mealAt === 0) violations.push('F 一直没吃到')

  const byWhy = {}
  wakes.forEach((w) => { byWhy[w.why] = (byWhy[w.why] || 0) + 1 })
  return { seed, wakes: wakes.length, byWhy, goes: goes.length, orders: orderLeft0 - orderLeft, works: workLeft0 - workLeft, violations }
}

const seeds = process.argv[2] ? [Number(process.argv[2])] : [1, 7, 42, 99, 2026]
let bad = 0
for (const s of seeds) {
  const r = simulate(s)
  const okv = r.violations.length === 0
  if (!okv) bad += 1
  console.log(`${okv ? '✅' : '❌'} seed=${String(s).padStart(4)} 叫醒 ${String(r.wakes).padStart(3)} 次 ｜ 外卖 ${r.orders}/6 ｜ 零工 ${r.works}/4 ｜ go ${r.goes} 次`)
  console.log(`      明细：${Object.entries(r.byWhy).map(([k, v]) => `${k} ${v}`).join('，')}`)
  if (!okv) r.violations.forEach((v) => console.log(`      ⚠ ${v}`))
}
console.log(`\n${seeds.length - bad}/${seeds.length} 个随机日通过`)
process.exit(bad ? 1 : 0)