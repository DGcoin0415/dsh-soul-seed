/**
 * 鱼世界 · 自主决策（2026-12-03 master 定：根据现有条件做决定）
 *
 * 输入：world_now 文本 + 当前时间 + 任务号
 * 按优先级给「下一步该干什么」：身体 → 时间（太晚回家）→ 电量 → 紧急活 → 空闲找活
 *
 * 只给判断，不直接发命令；自动动手的只有 wake-tick 里那三个高置信动作
 * （auto-task / auto-charge / auto-home），别处别乱加。
 */

/** 从 world_now 文本里抠出地点、身体状况、电量、在不在家、带着什么、天气。 */
export function parseWorldNow(text) {
  const s = String(text || '')
  const where = ((s.match(/你在：([^\n]+)/) || [])[1] || '').trim()
  const body = ((s.match(/身体：([^\n]+)/) || [])[1] || '').trim()
  const m = s.match(/电量[^\d]*(\d{1,3})\s*%/)
  const battery = m ? Number(m[1]) : null
  const carrying = ((s.match(/身上带着：([^\n]+)/) || [])[1] || '').trim()
  const weather = ((s.match(/天气：([^\n]+)/) || [])[1] || '').trim()
  const walletM = s.match(/钱包：(\d+)\s*贝/)
  const wallet = walletM ? Number(walletM[1]) : null
  const ebikeLine = ((s.match(/电动车：([^\n]+)/) || [])[1] || '').trim()
  const ebikeCharging = /在充电|充电中/.test(ebikeLine)
  const ebikePct = (() => {
    const m = ebikeLine.match(/电还有\s*(\d+)\s*%/)
    return m ? Number(m[1]) : null
  })()
  const didToday = ((s.match(/做过\s*([^\n]+)/) || [])[1] || '').trim()
  // 戴着的配件（围巾/手套/帽子）：world_now 的「戴着：驼色加绒手套（…）」——摘戴要用它对 id
  const wornLine = ((s.match(/戴着：([^\n]+)/) || [])[1] || '').trim()
  const worn = wornLine ? wornLine.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) : []
  // 当天额度（2026-12-03 按规则书）：零工每天 4 班、钓鱼每天 20 竿，从「做过 ×N」里数
  const workCount = Number((didToday.match(/打零工\s*×\s*(\d+)/) || [])[1] || 0)
  const fishCount = Number((didToday.match(/钓鱼\s*×\s*(\d+)/) || [])[1] || 0)
  const laundryWait = (s.match(/洗衣机（[^）]*?(\d+)\s*套要洗/) || [])[1]
  const hasFish = /鱼/.test(carrying)
  const hasErrand = /寄|还|要买|买菜|要带/.test(s) && !/没要寄|不用/.test(s)
  const someoneTalk = /有人给你发消息|在吗|有人叫你|门铃/.test(s)
  // 身体档位（2026-12-03 按规则书 body 节）：饱/精力/病都分档，别只认一个「饿」字
  const hunger = /吃撑了/.test(body) ? 0 : /很饿/.test(body) ? 3 : /饿了/.test(body) ? 2 : /有点饿/.test(body) ? 1 : 0
  const energy = /困得不行/.test(body) ? 3 : /很累/.test(body) ? 3 : /累了/.test(body) ? 2 : /有点累/.test(body) ? 1 : 0
  const sickTag = body.match(/病[（(]?(轻|中|重)/) || body.match(/(轻|中|重)病/) || []
  const sickLevel = sickTag[1] === '重' ? 3 : sickTag[1] === '中' ? 2 : sickTag[1] === '轻' ? 1 : /生病|感冒|受伤|起泡/.test(body) ? 1 : 0
  // 手上要办的几件事（不限两件）：卖鱼、寄、还、买
  const errands = []
  if (hasFish) errands.push('卖鱼')
  if (/要寄|寄东西/.test(s)) errands.push('寄东西')
  if (/要还|还东西/.test(s)) errands.push('还东西')
  if (/要买|买菜|买.*(菜|药|饵)/.test(s)) errands.push('买东西')
  return {
    where,
    body,
    battery,
    carrying,
    weather,
    wallet,
    ebikeCharging,
    ebikePct,
    didToday,
    worn,
    workCount,
    fishCount,
    laundryWait: laundryWait ? Number(laundryWait) : 0,
    hasFish,
    hasErrand,
    hunger,
    energy,
    sickLevel,
    errands,
    someoneTalk,
    atHome: /家|银杏里/.test(where),
    doing: ((s.match(/在?做：([^\n]+)/) || [])[1] || '').trim(),
  }
}

/** 从 world_find 的返回里解析「地点 + 各种交通方式（时间/费用）」，按最快排好。 */
export function parsePlaces(findText) {
  const out = []
  for (const line of String(findText || '').split(/\r?\n/)) {
    const m = line.match(/·\s*(.+?)\s+([a-z0-9-]+)（[^）]*）/)
    if (!m) continue
    const rest = line.slice(m.index + m[0].length)
    const transports = []
    const bike = rest.match(/骑电动车\s*(\d+)\s*分钟/)
    const walk = rest.match(/步行\s*(\d+)\s*分钟/)
    const bus = rest.match(/公交\s*(\d+)\s*分钟(?:\s*(\d+)\s*贝)?/)
    const subway = rest.match(/地铁\s*(\d+)\s*分钟(?:\s*(\d+)\s*贝)?/)
    const taxi = rest.match(/打车\s*(\d+)\s*分钟(?:\s*(\d+)\s*贝)?/)
    if (bike) transports.push({ by: 'ebike', minutes: Number(bike[1]), cost: 0 })
    if (walk) transports.push({ by: 'walk', minutes: Number(walk[1]), cost: 0 })
    if (bus) transports.push({ by: 'bus', minutes: Number(bus[1]), cost: bus[2] ? Number(bus[2]) : 4 })
    if (subway) transports.push({ by: 'subway', minutes: Number(subway[1]), cost: subway[2] ? Number(subway[2]) : 3 })
    if (taxi) transports.push({ by: 'taxi', minutes: Number(taxi[1]), cost: taxi[2] ? Number(taxi[2]) : 15 })
    if (!transports.length) continue
    const fastest = transports.slice().sort((a, b) => a.minutes - b.minutes)[0]
    // 营业时间（2026-12-04 补）：world_find 行尾会写「营业到 22:00」或「全天开放」。
    // closeMin 是当天分钟数；过零点（营业到 00:30）折算成 24:30 这种。
    const allDay = /全天/.test(rest)
    const closeM = rest.match(/营业到\s*(\d{1,2}):(\d{2})/)
    let closeMin = allDay ? 24 * 60 : null
    if (!allDay && closeM) {
      closeMin = Number(closeM[1]) * 60 + Number(closeM[2])
      if (closeMin < 6 * 60) closeMin += 24 * 60
    }
    out.push({ name: m[1].trim(), id: m[2], minutes: fastest.minutes, transports, closeMin, allDay })
  }
  return out.sort((a, b) => a.minutes - b.minutes)
}

/** 按 时间 → 地点 → 距离 → 紧急 → 身体 给下一步；返回第一条建议。 */
export function decideNext({ now, nowText, taskIds = [], taskCount = 0, places = [], sleepAt = 23 * 60, deliveryLeft = null, gear = {}, forecast = null } = {}) {
  const p = parseWorldNow(nowText)
  const bjH = Number(new Date(now + 8 * 3600e3).getUTCHours())
  const hungry = p.hunger >= 1
  const starving = p.hunger >= 2
  const tired = p.energy >= 1
  const veryTired = p.energy >= 2
  const sick = p.sickLevel >= 1
  const severeSick = p.sickLevel >= 2
  const coldOrHot = /体感(冷|热)/.test(p.body) && !/正合适/.test(p.body)
  const mealTime = (bjH >= 11 && bjH < 13) || (bjH >= 17 && bjH < 19) // 饭点兜底
  const late = bjH >= 22 || bjH < 6 // 22 点后硬回家
  const evening = bjH >= 21 && bjH < 22 // 21–22 点建议往回走，别硬出门

  const list = []
  // 时间预算（2026-12-03 补）：算离睡觉点还剩几分钟，不到一小时就别接远事
  const nowMin = bjH * 60 + new Date(now + 8 * 3600e3).getUTCMinutes()
  const remainMin = sleepAt - nowMin
  // 2026-12-04 补（master 定「距离/营业时间/体力/物价都要算」）：
  // ① 关门前赶不赶得到：到达时间 + 估的办事 15 分钟 要早于关门时间；
  // ② 体力分档能跑多远：有点累 30 分钟、累 20、很累 10（原来一刀切 20）；
  // ③ 一趟「去 + 回 + 办事」的估时，跟离睡觉剩的时间比。
  const SERVICE_MIN = 15
  const placeList = Array.isArray(places) ? places.filter((x) => x && Number.isFinite(x.minutes)) : []
  const reachable = placeList.filter((pl) => pl.closeMin == null || nowMin + pl.minutes + SERVICE_MIN <= pl.closeMin)
  const nearPlace = reachable[0] || null
  const closedSoon = placeList.length > 0 && reachable.length === 0
  // 班次时长（2026-12-04 补，教训来自 12-01 北坡包子铺：10:17 去接 60 分钟的班，店 10:30 关门 →
  // 到了也接不了整班）。能赶上但关门时不够一整班（60 分钟），提示改近的/改天。
  const shifty = placeList[0]
  const shiftShort = !!(shifty && shifty.closeMin != null && nowMin + shifty.minutes + 60 > shifty.closeMin)
  const tripMinutes = nearPlace ? nearPlace.minutes * 2 + SERVICE_MIN : null
  const tiredMax = p.energy >= 3 ? 10 : p.energy >= 2 ? 20 : 30
  const tiredFar = (tired || sick) && nearPlace && nearPlace.minutes > tiredMax
  const tight = remainMin > 0 && (remainMin < 60 || (tripMinutes != null && tripMinutes + 20 > remainMin))
  if (sick) list.push({ kind: 'med', why: severeSick ? '病得中/重了，先吃药或回家睡，别接单' : '有点不舒服，先歇着/吃药', auto: false, urgent: severeSick ? 4 : 2 })
  if (p.someoneTalk) list.push({ kind: 'social', why: '有人找你，先应人', auto: false, urgent: 3 })
  if (hungry) list.push({ kind: 'eat', why: '饿了，先找地方吃', auto: false, urgent: 2 })
  // 卖鱼（2026-12-04 按守则统一）：守则「有鱼就卖」由鱼获自动卖（fishing.autoSell）和 tripQueue
  // 到站 sell-all 执行；这里不再产出 sell 决策，避免三条路径重复卖。
  if (/雨|雪/.test(p.weather)) list.push({ kind: 'indoor', why: `${p.weather || '天不好'}，先进屋躲开`, auto: false, urgent: 2 })
  // 缺装备（2026-12-03 master 定）：下雨没雨衣/伞先找卖的；记着的缺口顺路看
  const raining = /雨|雪/.test(p.weather)
  if (raining && !gear.raincoat && !gear.umbrella) {
    list.push({ kind: 'gear', why: '下雨没雨衣/伞，先找卖的去（坡前小卖部），或者别骑', auto: false, urgent: 2 })
  }
  for (const m of Array.isArray(gear.missing) ? gear.missing : []) {
    list.push({ kind: 'gear', why: `缺 ${m.item}${m.sellAt ? `（${m.sellAt} 有卖）` : ''}，顺路去看看`, auto: false, urgent: 0 })
  }
  // 天气预报（2026-12-03 规则书 time：在家听广播/报纸/酒店电视报今天+明天，报的不会不准）
  const fc = forecast || {}
  const fcText = `${fc.today || ''} ${fc.tomorrow || ''}`.replace(/没有雨雪|无雨雪|没雨|无雨|不下雨/g, '')
  if (/雨|雪/.test(fcText)) {
    list.push({ kind: 'gear', why: `预报有雨雪（${String(fc.today || fcText).slice(0, 36)}），出门带伞/雨衣`, auto: false, urgent: 1 })
  }
  if (mealTime && !hungry) list.push({ kind: 'eat', why: '到饭点了，吃一顿兜底', auto: false, urgent: 1 })
  if (p.hasErrand) list.push({ kind: 'errand', why: '有要办的事（寄/还/买），顺路办了', auto: false, urgent: 1 })
  // 在家能顺手做的事（2026-12-03 补，按 world_now 的「今天做过」和洗衣机状态）
  if (p.atHome && bjH >= 20 && !/洗澡|洗个热水澡|泡澡|泡个澡/.test(p.didToday)) list.push({ kind: 'bath', why: '还没洗澡，先洗再睡', auto: false, urgent: 1 })
  if (p.atHome && p.laundryWait > 0) list.push({ kind: 'laundry', why: `洗衣机有 ${p.laundryWait} 套要洗`, auto: false, urgent: 1 })
  // 尽量攒钱（2026-12-03/04 补）：规则是「留够至少三天饭钱」——一天吃喝按 35 贝估，
  // 三天线 105 贝。低于这条线就省着花（别打车、别下馆子）；低于一天线 35 贝就把赚钱提到 urgent 2。
  // 这是「物价」的粗糙替身（具体菜价查 shop-items.json，还没接进决策）。
  const FOOD_DAY = 35
  const SAVE_LINE = FOOD_DAY * 3
  if (Number.isFinite(p.wallet) && p.wallet < SAVE_LINE) {
    list.push({ kind: 'save', why: `钱包只剩 ${p.wallet} 贝（要留够三天饭钱约 ${SAVE_LINE} 贝）：别打车、别下馆子，吃家里、走路/骑车`, auto: false, urgent: p.wallet < FOOD_DAY ? 2 : 0 })
  }
  // 顺路合并（2026-12-03 补，不限件数）：手上要办的几件事合成一趟，别跑好几趟
  if (p.errands.length >= 2) {
    list.push({ kind: 'trip', why: `手上 ${p.errands.length} 件事，合成一趟：${p.errands.join(' → ')}`, auto: false, urgent: 1 })
  }
  // 时间预算（2026-12-04 补）：离睡觉点不够「去 + 回 + 办事」的估时就别接
  if (tight) {
    const sleepHh = String(Math.floor(sleepAt / 60)).padStart(2, '0')
    const tripText = tripMinutes != null ? `，最近一趟来回约 ${tripMinutes} 分钟` : ''
    list.push({ kind: 'tight', why: `离 ${sleepHh}:00 只剩 ${remainMin} 分钟${tripText}，远事别接，近处办或明天`, auto: false, urgent: 0 })
  }
  // 体力砍远活（2026-12-04 补）：按体力分档算能跑多远（有点累 30 / 累 20 / 很累 10 分钟）
  if (tiredFar) {
    list.push({ kind: 'nearby', why: `累了/不舒服，最近的点也要 ${nearPlace.minutes} 分钟（这档最多跑 ${tiredMax} 分钟），别跑远`, auto: false, urgent: 1 })
  }
  // 关门前赶不到（2026-12-04 补）：到达 + 办事 15 分钟晚于关门时间，就别去
  if (closedSoon) {
    const pl = placeList[0]
    const closeHh = (n) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
    list.push({
      kind: 'closed',
      why: `最近的点（${pl.name} ${pl.minutes} 分钟，${pl.closeMin != null ? `${closeHh(pl.closeMin)} 关门` : '关门时间不明'}）关门前赶不到了，换近的或明天`,
      auto: false,
      urgent: 1,
    })
  } else if (shiftShort && shifty && p.workCount < 4) {
    const closeHh = (n) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
    list.push({ kind: 'shift-short', why: `到了 ${closeHh(shifty.closeMin)} 就关门，接不了一整班（60 分钟），换近的或改天`, auto: false, urgent: 1 })
  }
  if (coldOrHot) list.push({ kind: 'clothes', why: '体感冷/热，先加减衣服', auto: false, urgent: 2 })
  if (late && !p.atHome) list.push({ kind: 'home', why: `${bjH} 点还在外面，回家`, auto: true, urgent: 2 })
  if (evening && !p.atHome && !taskIds.length) list.push({ kind: 'home', why: `${bjH} 点了，该往回走，别接远活`, auto: false, urgent: 1 })
  if (Number.isFinite(p.battery) && p.battery < 20) list.push({ kind: 'charge', why: `电量 ${p.battery}%，先充或改近的`, auto: true, urgent: 1 })
  if (taskIds.length) list.push({ kind: 'task', why: `有 ${taskIds.length} 条活（${taskIds[0]} 起）`, auto: true, urgent: 3 })
  if (taskCount > 0) list.push({ kind: 'plan', why: `今天还有 ${taskCount} 件没做完，挑一件接着做`, auto: false, urgent: 1 })
  // 外卖额度（2026-12-03 规则书 delivery：每天最多 6 单）
  // 钱包低于 300 先赚（2026-12-04 守则）：钱少时把接单/零工提到 urgent 2，别闲着
  const poor = Number.isFinite(p.wallet) && p.wallet < 300
  if (Number.isFinite(deliveryLeft) && deliveryLeft > 0 && !severeSick) {
    list.push({ kind: 'delivery', why: `今天还能接 ${deliveryLeft} 单外卖，去店里看看单`, auto: false, urgent: poor ? 2 : 1 })
  }
  // 当天额度（2026-12-03 规则书 work/fishing：零工 4 班、钓鱼 20 竿）
  const workLeft = Math.max(0, 4 - p.workCount)
  const fishLeft = Math.max(0, 20 - p.fishCount)
  if (workLeft > 0 && !severeSick) list.push({ kind: 'work', why: `今天还能上 ${workLeft} 班零工`, auto: false, urgent: poor ? 2 : 1 })
  if (fishLeft > 0 && !veryTired) list.push({ kind: 'fish', why: `今天还能钓 ${fishLeft} 竿`, auto: false, urgent: 0 })
  // 跨区看电（守则：电不到四成不跨区）
  if (Number.isFinite(p.ebikePct) && p.ebikePct < 40) {
    list.push({ kind: 'charge', why: `电只有 ${p.ebikePct}%，别跨区跑远活`, auto: false, urgent: 1 })
  }
  if (tired && late && p.atHome) list.push({ kind: 'sleep', why: '累了又晚了，准备睡', auto: false, urgent: 1 })
  // 叫醒额度不在这里判：插件层 wake-tick 有 dayMax/urgentGapMin，decide 只看「该干什么」。
  if (!list.length) {
    const near = nearPlace || placeList[0]
    list.push({
      kind: 'idle',
      why: near
        ? `没急事：最近 ${near.name} 骑电动车 ${near.minutes} 分钟，先去看单/找活`
        : '没急事：按外卖 → 零工 → 卖东西 → 钓鱼找活',
      auto: false,
      urgent: 0,
    })
  }
  list.sort((a, b) => b.urgent - a.urgent)
  return { ...p, bjH, decide: list[0], all: list }
}
