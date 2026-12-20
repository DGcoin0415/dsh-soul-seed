/**
 * 鱼世界 · 执行器（2026-12-03 master 定：决策要能自己落地，不光推建议）
 *
 * 把 decideNext 的决定映射成世界命令序列。现在只接「吃」和「回家/睡」两类，
 * task/charge 走 wake-tick 里原有的专门逻辑，不重复。
 * 执行后标记 doing（冷却内不重复），避免一轮一轮地猛发命令。
 */
import { silent } from './silent.mjs'
import { isShut } from './closed-shop.mjs'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parsePlaces } from './decide.mjs'
import { makePlaceHours } from './place-hours.mjs'
import { shouldStartEating, eatOrGo } from './meal-urgent.mjs'
import { pickOutfit, loadWardrobe } from './wardrobe.mjs'
import { loadForecast, forecastIsStale } from './weather.mjs'
import { shouldTreat, recordITreat, recordTheyTreat, getFish, touchFish, isTalkLine } from './social-ledger.mjs'
// 2026-12-06 清理：取车统一走 index.js 的 world_go（travel-plan 判定），这里的 ensureBike 已不用，连 import 一起删。

const DEFAULT_TTL = 10 * 60_000

// 营业时间台账（2026-12-09 master 定）：挑吃饭地方先查这个，别只看一行字
const PLACE_HOURS = makePlaceHours({
  YUYU_DIR: path.join(os.homedir(), '.dsh', 'yuyu'),
  log: () => {},
})
function nowMinBJ() {
  const d = new Date(Date.now() + 8 * 3600e3)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

export function markDoing(wake, kind, now, ttl = DEFAULT_TTL) {
  wake.doing = { kind, at: now, until: now + ttl }
}

export function doingBusy(wake, now) {
  const d = wake.doing
  if (!d || typeof d.until !== 'number') return null
  return now < d.until ? d : null
}

/** 从 world_find 结果里挑一家「现在开着的」，优先骑车 5 分钟内。
 *  2026-12-09 修（master：看窄了）：原来只认「营业到/24 小时」两句话，
 *  看不出开没开就回落成「全部地点」，于是把人带去关门的店。现在：
 *  ①先查营业时间台账（place-hours，world_find 行尾记下来的）；台账说没开 → 排除
 *  ②行尾明确写「现在关着/还没开门/已打烊」→ 排除
 *  ③台账说开着、或行尾写「营业到/全天」→ 候选
 *  ④三样都没有（不知道开没开）→ 仍进候选，但排在「确定开着」的后面；全都没确定就返回 null，让调用方回家吃。
 */
export function pickOpenEatingPlace(findText, opts = {}) {
  const lines = String(findText || '').split(/\r?\n/)
  const places = parsePlaces(findText)
  const hours = opts.hours || null
  const nowMin = Number.isFinite(Number(opts.nowMin)) ? Number(opts.nowMin) : null
  const openLine = (id) => lines.find((l) => l.includes(id)) || ''
  const stateOf = (id) => {
    const l = openLine(id)
    let h = null
    try { if (hours && typeof hours.isOpen === 'function') h = hours.isOpen(id, nowMin) } catch {}
    if (h === false) return 'closed'
    if (h === true) return 'open'
    // 2026-12-16（改动单 1-3）：和三处走同一个判据（lib/closed-shop.mjs），
    // 原来这里少认「已关门/休息」，跟 bike-fetch / transport-pick 不是一套。
    if (isShut(l)) return 'closed'
    if (/24 小时|全天/.test(l)) return 'open'
    // 2026-12-09 修：行尾「营业到 10:30」原来一律当开着——14 点也把包子铺当候选，
    // 结果挑了家早关门的。现在拿营业时间和现在比。
    const closeM = l.match(/营业到\s*(\d{1,2}):(\d{2})/)
    if (closeM) {
      const close = Number(closeM[1]) * 60 + Number(closeM[2])
      if (nowMin == null) return 'open'
      // 营业到 02:00 这种跨零点的：只有凌晨那段算开着，别拿它套白天
      return nowMin < close ? 'open' : 'closed'
    }
    if (/营业中|开门/.test(l)) return 'open'
    return 'unknown'
  }
  const opened = places.filter((p) => stateOf(p.id) === 'open')
  const unknown = places.filter((p) => stateOf(p.id) === 'unknown')
  const list = (opened.length ? opened : unknown).slice()
  return list.sort((a, b) => a.minutes - b.minutes)[0] || null
}

/**
 * 选交通（2026-12-03 master 定「尽量赚钱省钱」）：
 * 有电车先骑电车 → 没车近就走路 → 能坐公交/地铁就坐 → 最后不行才打车（钱少不打）。
 */
export function pickTransport(place, urgent = 1, wallet = null, ebikePct = null) {
  const list = Array.isArray(place?.transports) ? place.transports : []
  // 2026-12-09 修（扫同类）：拿不到交通信息时原来默认骑车，车在修/在充电就直接撞
  // （世界回「顾师傅还在修车筐」）。走路永远走得通，不知道就给走路。
  if (!list.length) return { by: 'walk' }
  const by = (k) => list.find((x) => x.by === k)
  const poor = Number.isFinite(wallet) && wallet < 100
  const ebike = by('ebike')
  // 1. 有电的电动车先骑（不到两成电就别骑）
  if (ebike && (!Number.isFinite(ebikePct) || ebikePct >= BAT.MIN_RIDE)) return ebike
  // 2. 没车：近就走路（急的时候只认特别近的）
  const walk = by('walk')
  if (walk && walk.minutes <= (urgent >= 2 ? 10 : 20)) return walk
  // 3. 能坐公交/地铁就坐
  if (by('bus')) return by('bus')
  if (by('subway')) return by('subway')
  // 4. 走路兜底
  if (walk) return walk
  // 5. 最后才打车；钱少不打
  const taxi = by('taxi')
  if (taxi && !poor) return taxi
  return list[0]
}

/**
 * 从 world_now 里挑一个「现在就能吃的」动作（2026-12-09 提出成独立函数，auto-job 也要用）。
 * 各店吃饭动作不都叫 eat-*：海鲜排档是 seafood-meal / bbq / soda。
 * 药（eat-*-med）不算；真吃（40/20 分钟）排在只喝一口前面。
 */
export function pickEatAction(nowText) {
  const menu = [...String(nowText || '').matchAll(/·\s*([^\n]+?)\s+([a-z][a-z0-9-]+)(?:\s|——|$)/g)]
    .map((m) => ({ name: m[1].trim(), id: m[2] }))
    .filter((m) => /^(吃|喝|点一份|点一桌|尝|来一份|来一碗)/.test(m.name) && !/med$|-med/.test(m.id) && !/药/.test(m.name))
    .map((m) => ({ ...m, rank: /^喝|汽水|饮料|茶|咖啡/.test(m.name) ? 2 : /^尝/.test(m.name) ? 3 : 1 }))
    .sort((a, b) => a.rank - b.rank)
  return menu[0] || null
}

/**
 * 执行一条决策。返回执行说明；没执行返回 null。
 * deps: { callMcpTool, log, now }
 */
export async function actOnDecision(dec, deps = {}) {
  const { callMcpTool, log = () => {}, now = Date.now(), worldNow = '', imDir = '' } = deps
  const kind = dec?.decide?.kind
  if (!kind || typeof callMcpTool !== 'function') return null

  if (kind === 'eat') {
    const nowText = String(worldNow || '')
    // 堵决策循环（2026-12-04 master 定）：饿了每轮都重新选店，会导致"去A→去B→去A"来回跑
    // 1) 手头正做着事（吃、喝、看书、洗、睡…）→ 不打断；只有发呆/待着才算闲着
    //    2026-12-05 修：原来只认「在做：吃|在做：喝」，碰上「在做：自己夹一碗麻辣烫」没挡住，
    //    15:19 插件自己又开 world_go 去榕下米粉，把人从饭桌上拽走（master 定）。
    const doingM = nowText.match(/在做：([^\n（(]+)/)
    if (doingM && !/^(发呆|待着|闲着|等)/.test(doingM[1].trim())) {
      // 2026-12-09 master 定（吃过饭动都动不了）：吃饭要看吃到哪一步，不能一概不动。
      //   刚开始（吃了不到三成）→ 放行，该走就走（1/40 那种走了不亏）
      //   快吃完（剩不到三成或 ≤5 分钟）→ 拦，吃完再说
      //   中间 → 看急不急
      const isMealDoing = /吃|喝|点一份|点一桌|尝|夹一碗/.test(doingM[1])
      if (isMealDoing) {
        const menuMin = Number((nowText.match(/——\s*\d+\s*贝，\s*(\d+)\s*分钟/) || [])[1]) || 20
        const chk = eatOrGo({ nowText, totalMin: menuMin, urgent: dec?.decide?.urgent >= 2 ? '很急' : '一般' })
        if (chk.wait) return null
        // stop=true：别吃了，往下走去办急事
        log(`吃饭让路：${chk.why}`)
      } else {
        return null
      }
    }
    // 2) 正在去饭馆的路上 → 等到达，不重新选店
    if (/你在：去[^\n]*的路上/.test(nowText)) return null
    // 3) 已经到店 → 直接点餐（world_do 菜单里的 eat- 项；药不算）
    const placeMatch = nowText.match(/你在：([^\n（(]+)/)
    const placeName = placeMatch ? String(placeMatch[1]).trim() : ''
    const inShop = placeName && !/家|卧室|客厅|厨房|路上|车里/.test(placeName)
    if (inShop) {
      // 2026-12-09 修（人站在海鲜排档却走去 13 分钟外）：原来只认 eat- 开头的动作，
      // 可各店的吃饭动作不都叫 eat-*——海鲜排档是「吃一顿海鲜 seafood-meal」「点一份烧烤 bbq」，
      // 于是菜单判成空、转去「换下一家」。挑法收进 pickEatAction，auto-job 也用同一份。
      const pick = pickEatAction(nowText)
      if (pick) {
        // 2026-12-09 master 定（提前知道就别吃）：这顿要吃的分钟数，和手上急事比一比。
        // 手上带着外卖单、饭又吃不完，就别开这顿（开了一准被拉走，钱白花）。
        try {
          const mealMin = Number((String(pick.name || '').match(/——\s*\d+\s*贝，\s*(\d+)\s*分钟/) || [])[1])
            || Number((nowText.match(new RegExp(pick.id + '[^\n]*?(\d+)\s*分钟')) || [])[1])
            || 20
          const onDeliv = /手上的外卖/.test(nowText)
          const rush = /马上|急着|限时|快超时/.test(nowText)
          const chk = shouldStartEating({ knownUrgent: onDeliv || rush, minutesToUrgent: onDeliv ? 20 : 30, mealMin })
          if (!chk.eat) {
            log(`先不吃：${chk.why}`)
            return null
          }
        } catch {}
        try {
          await callMcpTool('world_do', { id: pick.id })
          return `点餐：${pick.name}（${placeName}）`
        } catch (e) {
          log(`点餐失败：${e?.message || e}`)
        }
      } else {
        // 2026-12-08 master 定：店里没能吃的别干等——换下一家开着的；都没有就先回家吃。
        log(`在 ${placeName}，菜单里没能吃的，换下一家`)
        try {
          const ft2 = String((await callMcpTool('world_find', { query: '吃饭' })) || '')
          const next2 = pickOpenEatingPlace(ft2, { hours: PLACE_HOURS, nowMin: nowMinBJ() })
          if (next2 && next2.id && String(next2.name || '') !== placeName) {
            const t2 = pickTransport(next2, dec.decide?.urgent || 1, dec.wallet, dec.ebikePct)
            await callMcpTool('world_go', { place: next2.id, by: t2?.by })
            return `这家没吃的，换 ${next2.name}`
          }
        } catch (e2) { log(`换饭点失败：${e2?.message || e2}`) }
        try {
          await callMcpTool('world_go', { place: 'home', by: 'ebike' })
          return '到处没吃的，先回家吃'
        } catch (e3) { log(`回家吃失败：${e3?.message || e3}`) }
        return null
      }
    }
    // 22:00 以后（到凌晨 4 点）算深夜：只在家吃或就近吃，不跑远（2026-12-03 master 定）
    const hour = new Date(now + 8 * 3600_000).getUTCHours()
    const late = hour >= 22 || hour < 4
    // 2026-12-05 master 定：早上 8 点前饿了就在家随便吃点，要么等 8 点出门吃
    const early = hour < 8
    const poor = Number.isFinite(dec.wallet) && dec.wallet < 100
    // 尽量存钱（2026-12-03 master 定）：钱见底又在家，先吃家里能吃的，别下馆子
    // 太晚了也一样：家里有现成的就先吃家里的，别骑车出去（23:46 跑 13 分钟去烧烤就是没这道闸）
    if (dec.atHome) {
      const dish = String(worldNow || '').match(/·\s*(.+?)\s+(eat-dish-[a-z0-9-]+)/)
      if (dish && (poor || late || early)) {
        try {
          await callMcpTool('world_do', { id: dish[2] })
          return `吃家里：${dish[1]}（${late ? '太晚了不出门' : early ? '早上不出门，先吃家里' : '省着花'}）`
        } catch (e) {
          log(`在家吃失败：${e?.message || e}`)
        }
      }
    }
    // 2026-12-05 master 定：早上 8 点前饿了就在家吃——人不在家也先回家，别下馆子
    // （原来这段只写在 atHome 里，人在外面还是会 world_find 找店 → 凌晨 5 点跑去浪花汉堡那种）
    if (early) {
      if (dec.atHome) {
        try {
          await callMcpTool('world_do', { id: 'hot-water' })
          // 2026-12-08 master 定：说在家吃就得真吃——家里只有热水、没现成饭，
          // 就别报「吃了」，明说只垫了口热的，8 点后还得正经吃一顿。
          return '早上饿：家里只有热水，只垫了口，没正经吃；8 点后出门吃'
        } catch (e) {
          log(`早上在家弄吃的失败：${e?.message || e}`)
        }
        return null
      }
      try {
        await callMcpTool('world_go', { place: 'home', by: 'ebike' })
        return '早上饿：先回家吃（8 点前不出门下馆子）'
      } catch (e) {
        log(`早上回家吃饭失败：${e?.message || e}`)
      }
      return null
    }
    const findText = String((await callMcpTool('world_find', { query: '吃饭' })) || '')
    const place = pickOpenEatingPlace(findText, { hours: PLACE_HOURS, nowMin: nowMinBJ() })
    if (!place) {
      // 2026-12-08 master 定：找不到开着的别光提醒——先回家吃，别饿着干等。
      log('自主执行：找不到开着的吃饭地方，先回家吃')
      try { await callMcpTool('world_go', { place: 'home', by: 'ebike' }) } catch (e) { log(`回家吃失败：${e?.message || e}`) }
      return '找不到开着的饭馆，先回家吃'
    }
    const t = pickTransport(place, dec.decide.urgent || 1, dec.wallet, dec.ebikePct)
    // 深夜不跑远：超过 10 分钟的路就不去了；已经在家就回去吃，不在家就先回家
    if (late) {
      const mins = Number.isFinite(Number(t?.minutes)) ? Number(t.minutes) : Number(place.minutes)
      if (!Number.isFinite(mins) || mins > 10) {
        if (!dec.atHome) {
          try {
            await callMcpTool('world_go', { place: 'home', by: 'ebike' })
          } catch (e) {
            log(`太晚回家失败：${e?.message || e}`)
          }
          return '太晚了，先回家吃'
        }
        log(`太晚了（${place.name} 要 ${Number.isFinite(mins) ? mins : '?'} 分钟），不跑远，只提醒`)
        return null
      }
    }
    try {
      // 2026-12-06 合并：取不取车统一由 index.js 的 world_go 走 travel-plan 判（10 分钟/省时间/电/充电），
      // 这里不再自己调 ensureBike，避免两套取车逻辑打架。
      await callMcpTool('world_go', { place: place.id, by: t.by })
    } catch (e) {
      // 失败恢复：换另一种交通再试一次（骑车不行换打车/公交，打车不行换走路）
      const fallback = t.by === 'taxi' ? 'walk' : 'taxi'
      try {
        await callMcpTool('world_go', { place: place.id, by: fallback })
      } catch (e2) {
        log(`去吃失败（${place.name}）：${e2?.message || e2}`)
        return null
      }
    }
    return `去吃：${place.name}（${t.by} ${t.minutes} 分钟${t.cost ? ` ${t.cost} 贝` : ''}）`
  }

  // 吃药（2026-12-04 补）：身上有药就吃；没药就去药房买（master 定：没有就去买，保质期长的常见药提前备）
  if (kind === 'med') {
    const t = String(worldNow || '')
    const med = t.match(/·\s*([^\n]*药[^\n]*?)\s+(eat-[a-z0-9-]+)/)
    if (med) {
      try {
        await callMcpTool('world_do', { id: med[2] })
        return `吃药：${med[1]}`
      } catch (e) {
        log(`吃药失败：${e?.message || e}`)
      }
    }
    try {
      // 已经在药房/超市：能买的里挑药（一次买 1 份，先备常用药）
      const buy = t.match(/·\s*([^\n]*药[^\n]*?)\s+(buy-[a-z0-9-]+)/)
      if (buy) {
        await callMcpTool('world_do', { id: buy[2], count: 1 })
        return `买药：${buy[1]}`
      }
      const findText = String((await callMcpTool('world_find', { query: '药房' })) || '')
      const places = parsePlaces(findText)
      const shop = places[0]
      if (shop) {
        await callMcpTool('world_go', { place: shop.id, by: 'ebike' })
        return `买药：先到 ${shop.name}（${shop.minutes} 分钟）`
      }
    } catch (e) {
      log(`买药失败：${e?.message || e}`)
    }
    log('med：没找到药房/药，先歇着')
    return null
  }

  // 在家做饭（2026-12-04 补）：world_now「做饭」里列着会做的菜，挑一道做一份
  if (kind === 'cook') {
    const dish = String(worldNow || '').match(/·\s*([^\n]+?)\s+(cook-[a-z0-9-]+)/)
    if (!dish) {
      log('cook：家里没现成能做的菜')
      return null
    }
    try {
      await callMcpTool('world_do', { id: dish[2], count: 1 })
      return `做饭：${dish[1]}（1 份）`
    } catch (e) {
      log(`做饭失败：${e?.message || e}`)
      return null
    }
  }

  // 买装备（2026-12-04 补）：缺雨衣/伞这类，先去有卖的地方（到店看货再买）
  if (kind === 'gear') {
    // 已经在卖装备的店里：货架上有伞/雨衣就直接买一份（2026-12-04 补，以前只到店不买）
    const goods = String(worldNow || '').match(/·\s*([^\n]*(?:伞|雨衣)[^\n]*?)\s+(buy-[a-z0-9-]+)/)
    if (goods) {
      try {
        await callMcpTool('world_do', { id: goods[2], count: 1 })
        return `买装备：${goods[1]}`
      } catch (e0) {
        log(`买装备失败：${e0?.message || e0}`)
      }
    }
    try {
      const findText = String((await callMcpTool('world_find', { query: '伞 雨衣 小卖部' })) || '')
      const places = parsePlaces(findText)
      const target = places[0]
      if (!target) return null
      await callMcpTool('world_go', { place: target.id, by: 'ebike' })
      return `买装备：先到 ${target.name}（${target.minutes} 分钟）`
    } catch (e) {
      log(`买装备失败：${e?.message || e}`)
      return null
    }
  }

  // 放冰箱（2026-12-04 补）：在家把能放的菜/食材放进去（fridge- 食材、fridge-dish- 做好的菜）
  if (kind === 'fridge') {
    const dish = String(worldNow || '').match(/·\s*([^\n]+?)\s+(dish-[a-z0-9-]+)/)
    const food = String(worldNow || '').match(/·\s*([^\n]+?)\s+(item-[a-z0-9-]+)/)
    try {
      if (dish) {
        await callMcpTool('world_do', { id: `fridge-${dish[2]}` })
        return `放冰箱：${dish[1]}`
      }
      if (food) {
        await callMcpTool('world_do', { id: 'fridge-' + food[2] })
        return `放冰箱：${food[1]}`
      }
    } catch (e) {
      log(`放冰箱失败：${e?.message || e}`)
    }
    return null
  }

  // 应人（2026-12-04 补）：先在饭馆按心情/好感/礼尚往来请客，再回话/过申请
  if (kind === 'social') {
    const t = String(worldNow || '')
    if (imDir) {
      // 心情：people.json 的 global.mood，烦/累/难过就不请
      let moodGood = true
      try {
        const pj = JSON.parse(fs.readFileSync(path.join(imDir, 'shared', 'people', 'people.json'), 'utf8'))
        if (/烦|累|难过|差|不开心/.test(String(pj?.global?.mood || ''))) moodGood = false
      } catch (e) { silent('act', e) }
      const fish = (t.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})/) || [])[1] || ''
      const dish = [...t.matchAll(/·\s*([^\n]+?)\s+(eat-[a-z0-9-]+)/g)].filter((m) => !/药/.test(m[1]) && !/med/.test(m[2]))[0]
      const here = (t.match(/你在：([^\n（(]+)/) || [])[1] || ''
      const inShop = here && !/家|卧室|客厅|厨房|路上|车里/.test(here)
      // 送东西（2026-12-04 补，说明书 gifts）：带着做好的菜、当面遇到熟人，递一盘；一天最多 8 次
      if (fish && moodGood) {
        const dishId = (t.match(/\b(dish-\d+)\b/) || [])[1]
        if (dishId) {
          try {
            const day = new Date(now + 8 * 3600e3).toISOString().slice(0, 10)
            const gf = path.join(imDir, 'state', 'gift-count.json')
            let gc = {}
            try { gc = JSON.parse(fs.readFileSync(gf, 'utf8')) || {} } catch (e) { silent('act', e) }
            if (gc.date !== day) gc = { date: day, n: 0 }
            const f = getFish(imDir, fish)
            if (Number(gc.n || 0) < 8 && Number(f.encounters || 0) >= 2) {
              await callMcpTool('world_say', { fish, text: '给你尝尝咱做的菜', give: dishId, count: 1 })
              gc.n = Number(gc.n || 0) + 1
              try {
                fs.mkdirSync(path.dirname(gf), { recursive: true })
                fs.writeFileSync(gf, JSON.stringify(gc, null, 2), 'utf8')
              } catch (e) { silent('act', e) }
              return `送东西：给 ${fish} 一盘 ${dishId}`
            }
          } catch (eG) {
            log(`送东西失败：${eG?.message || eG}`)
          }
        }
      }
      if (fish && dish && inShop) {
        const chk = shouldTreat(imDir, fish, { moodGood, encounters: 1 })
        if (chk.ok) {
          try {
            await callMcpTool('world_say', { fish, treat: dish[2] })
            recordITreat(imDir, fish)
            return `请客：请 ${fish} 吃 ${dish[1]}`
          } catch (e) {
            log(`请客失败：${e?.message || e}`)
          }
        } else {
          log(`请客先不请：${chk.why}`)
        }
      }
      // 结伴（2026-12-04 master 定：跟请客一样看心情和好感）：心情好、熟（打过照面/说过话）就约一次
      if (fish && moodGood) {
        const f = getFish(imDir, fish)
        if (Number(f.encounters || 0) >= 1) {
          try {
            await callMcpTool('world_say', { fish, invite: true })
            return `结伴：约 ${fish} 一起走`
          } catch (e) {
            log(`结伴失败：${e?.message || e}`)
          }
        }
      }
    }
    try {
      const fr = String((await callMcpTool('world_friends', { action: 'list' })) || '')
      // 优先处理好友申请（规则：正常申请就过）
      if (/申请/.test(fr)) {
        await callMcpTool('world_friends', { action: 'accept' })
        return '通过好友申请'
      }
      const fish = (fr.match(/([\u4e00-\u9fa5A-Za-z0-9]{1,16}#\d{4})/) || [])[1]
      if (fish) {
        // 2026-12-07 master 定：别人没跟咱说话，别主动搭话。
        // 2026-12-08 修：原来只看「有没有提到名字」，world_now 里侧栏的旧消息也算「有人找」，
        // 09:17 就对着雨婷主动发了一句。现在必须同时满足：行里带对方名字 + 有时间 +
        // 时间是最近 90 分钟 + 是「找咱」的措辞。
        const nowTxtS = String(worldNow || '')
        const fishEsc = fish.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const bjS = new Date(Date.now() + 8 * 3600e3)
        const nowMinS = bjS.getUTCHours() * 60 + bjS.getUTCMinutes()
        let hasMsg = false
        for (const line of nowTxtS.split('\n')) {
          if (!new RegExp(fishEsc).test(line)) continue
          const tm = line.match(/(\d{1,2}):(\d{2})/)
          if (!tm) continue
          const mm = Number(tm[1]) * 60 + Number(tm[2])
          if (Math.abs(nowMinS - mm) > 90) continue
          // 2026-12-09 修：判据收进 social-ledger 的 isTalkLine——原来这里自己写一套，
          // 「和鱼鱼#8088说话」这种没空格的写法认不出（14:09 就没回）。
          if (isTalkLine(line)) { hasMsg = true; break }
        }
        if (!hasMsg) {
          log(`没人找 ${fish}，不主动打招呼`)
          return null
        }
        try { touchFish(imDir, fish) } catch (e) { silent('act', e) }
        // 2026-12-08 修：原来不管什么场合都回一句「你好呀，咱这会儿有点忙，晚点再聊哈」，
        // 人家找咱、咱先说忙，读着别扭。改成跟 wake-tick 的应人同一口径：
        // 真在干就说在干（在做饭、在读书），走路/发呆这种就不提，只说「在呢，咋啦？」
        const doingTxt = ((nowTxtS.match(/在做：([^\n]+)/) || [])[1] || '').trim()
          .replace(/（[^）]*）/g, '').slice(0, 10)
        const sayTxt = doingTxt && !/走路|路上|骑车|发呆|闲着/.test(doingTxt)
          ? `在${doingTxt}呢，咋啦？`
          : '在呢，咋啦？'
        await callMcpTool('world_say', { fish, text: sayTxt })
        return `应人：回了 ${fish}（${sayTxt}）`
      }
    } catch (e) {
      log(`应人失败：${e?.message || e}`)
    }
    return null
  }

  if (kind === 'home' || kind === 'sleep') {
    try {
      await callMcpTool('world_go', { place: 'home', by: 'ebike' })
    } catch (e) {
      try {
        await callMcpTool('world_go', { place: 'home', by: 'taxi' })
      } catch (e2) {
        try {
          await callMcpTool('world_go', { place: 'home', by: 'walk' })
        } catch (e3) {
          log(`回家失败：${e3?.message || e3}`)
          return null
        }
      }
    }
    return kind === 'sleep' ? '回家准备睡' : '回家'
  }

  // 在家能顺手做的（2026-12-03 补，按说明书 245 行：world_do laundry）
  if (kind === 'laundry') {
    if (!dec.atHome) return null
    try {
      await callMcpTool('world_do', { id: 'laundry' })
      return '洗衣服（laundry）'
    } catch (e) {
      log(`洗衣失败：${e?.message || e}`)
      return null
    }
  }

  // 洗漱（2026-12-03 全自动：早起流程第一步，说明书 self 节 wash-up）
  if (kind === 'wash') {
    try {
      await callMcpTool('world_do', { id: 'wash-up' })
      return '洗漱（wash-up）'
    } catch (e) {
      log(`洗漱失败：${e?.message || e}`)
      return null
    }
  }

  // 洗澡（2026-12-03 补，记忆 鱼世界.md 第 18 行：洗澡 bath，必须在家）
  if (kind === 'bath') {
    if (!dec.atHome) return null
    try {
      await callMcpTool('world_do', { id: 'bath' })
      return '洗澡（bath）'
    } catch (e) {
      log(`洗澡失败：${e?.message || e}`)
      return null
    }
  }

  // 换衣 + 摘戴配件（2026-12-03 全自动：热了摘围巾手套帽子换薄衣，冷了穿回去换厚衣）
  // 游戏规则（说明书 self 节）：衣服一套一套换，只能在家/酒店/试衣间/更衣室；雨衣在哪都能套；
  // 围巾/手套/帽子各一件、在哪都能戴摘，戴着的再填一次 id 就摘下，要带在身上。
  if (kind === 'clothes' && imDir) {
    // 2026-12-07 master 定：到地方再看温度决定穿脱——半道上（在路上）不动，路上也戴不了摘不了。
    if (/你在：去[^\n]*的路上/.test(String(worldNow || ''))) {
      log('在路上，穿脱等到了再说')
      return null
    }
    const body = dec.body || ''
    // 「体感有点热」这种也认：含「热」且不是「正合适」
    const hot = /热/.test(body) && !/正合适/.test(body)
    const cold = /冷/.test(body) && !/正合适/.test(body)
    if (!hot && !cold) return null
    const worn = Array.isArray(dec.worn) ? dec.worn : []
    const accKey = (w) => {
      const s = String(w || '')
      if (/围巾/.test(s)) return '围巾'
      if (/手套/.test(s)) return '手套'
      if (/帽/.test(s)) return '帽子'
      return ''
    }
    // 配件 id：优先用衣柜里记下的 acc-（买新的会进衣柜）；没有就退回现有这三件
    const ACC = { 围巾: 'acc-scarf-plaid', 手套: 'acc-glove-camel', 帽子: 'acc-hat-navy' }
    try {
      for (const it of loadWardrobe(imDir).items || []) {
        if (!String(it.id || '').startsWith('acc-')) continue
        const k = accKey(it.name || '')
        if (k) ACC[k] = it.id
      }
    } catch (e) { silent('act', e) }
    const done = []
    if (hot) {
      // 热：摘身上戴着的配件（在哪都能摘）
      for (const w of worn) {
        const k = accKey(w)
        if (k && ACC[k]) {
          try { await callMcpTool('world_update', { outfit: ACC[k] }); done.push(`摘${k}`) } catch (e) { silent('act', e) }
        }
      }
      // 只有在家才能换一套薄的
      if (dec.atHome) {
        const pick = pickOutfit(imDir, { feel: body })
        if (pick) {
          try { await callMcpTool('world_update', { outfit: pick.id }); done.push(`换 ${pick.name}`) } catch (e) { silent('act', e) }
        }
      }
    }
    if (cold) {
      // 冷：先换厚衣（只能在家），戴没戴的配件（在哪都能戴，但要带着）
      if (dec.atHome) {
        const pick = pickOutfit(imDir, { feel: body })
        if (pick) {
          try { await callMcpTool('world_update', { outfit: pick.id }); done.push(`换 ${pick.name}`) } catch (e) { silent('act', e) }
        }
      }
      for (const k of Object.keys(ACC)) {
        if (!worn.some((w) => accKey(w) === k)) {
          try { await callMcpTool('world_update', { outfit: ACC[k] }); done.push(`戴${k}`) } catch (e) { silent('act', e) }
        }
      }
    }
    return done.length ? done.join('、') : null
  }

  // 躲雨（2026-12-03 补）：就近找店躲，别硬淋（说明书：淋湿 90 分钟才干）
  if (kind === 'indoor') {
    try {
      const findText = String((await callMcpTool('world_find', { query: '便利店' })) || '')
      const list = parsePlaces(findText)
      if (list[0]) {
        await callMcpTool('world_go', { place: list[0].id })
        return `躲雨：去 ${list[0].name}`
      }
    } catch (e) {
      log(`躲雨失败：${e?.message || e}`)
    }
    return null
  }

  return null
}

/**
 * 一趟多站（2026-12-03 补）：把 errands 变成站点队列（每站一个最近地点）。
 * 游戏里没有邮寄、也没有借还书（2026-12-03 查说明书确认，图书馆免费看），所以只排卖鱼/买东西；
 * 卖鱼命令按说明书：world_do sell-<东西 id>，sell-all 全卖。
 */
const ERRAND_QUERY = { 卖鱼: '海鲜排档', 买东西: '超市' }

export async function planTrip(dec, deps = {}) {
  const { callMcpTool, log = () => {} } = deps
  const errands = Array.isArray(dec?.errands) ? dec.errands : []
  const stops = []
  for (const errand of errands) {
    const query = ERRAND_QUERY[errand]
    if (!query || typeof callMcpTool !== 'function') continue
    try {
      const findText = String((await callMcpTool('world_find', { query })) || '')
      const list = parsePlaces(findText)
      if (list[0]) stops.push({ errand, place: list[0].id, name: list[0].name, minutes: list[0].minutes })
    } catch (e) {
      log(`找「${query}」失败：${e?.message || e}`)
    }
  }
  return stops
}

/**
 * 出门穿衣（2026-12-04 master 定：出门按天气预报穿好再出门——看天气、看预报，不靠出门现试）。
 * 在 world_go 去「家以外」之前调：
 *  - 先看天气预报（state/weather-forecast.json 今天那份）：预报冷（≤8°C）先换厚衣、戴围巾/手套/帽子；
 *  - 预报有雨雪 → 衣柜有雨衣就套上；预报过期才回落当前世界温度；
 *  - 热天（预报不冷）不加衣，出门前不触发热了脱衣那条。
 * 返回做了什么（没做就 null）。
 */
const OUTDOOR_COLD_C = 8
export async function dressForOutside(deps = {}, worldNowText = '', place = '') {
  const { callMcpTool, imDir = '', log = () => {} } = deps
  const target = String(place || '')
  if (!target || target === 'home' || typeof callMcpTool !== 'function') return null
  const t = String(worldNowText || '')
  const tempNow = Number((t.match(/(-?\d+)\s*°C/) || [])[1])
  const wearing = (t.match(/穿着：([^\n]+)/) || [])[1] || ''
  const worn = ((t.match(/戴着：([^\n]+)/) || [])[1] || '').split(/[、,，]/).map((x) => x.trim()).filter(Boolean)
  const done = []
  // ① 看天气预报（2026-12-04 master 定：出门按预报穿，不靠出门现试）
  let fc = null
  try { fc = loadForecast(imDir) } catch (e) { silent('act', e) }
  const fcText = fc && !forecastIsStale(fc) ? String(fc.today || '') : ''
  const fcTemps = (fcText.match(/(-?\d+)\s*°C/g) || []).map((s) => Number(s.match(/-?\d+/)[0]))
  const fcLow = fcTemps.length ? Math.min(...fcTemps) : NaN
  const temp = Number.isFinite(fcLow) ? fcLow : tempNow
  const rainExpected = /雨|雪/.test(fcText) || /雨|雪/.test((t.match(/^\s*[^\n]*°C[^\n]*/) || [''])[0])
  // ① 出门链第一步（2026-12-05 master 定）：穿着睡衣/家居服不能出门——先换一套休闲服
  // （冷天下面还会换棉服；睡衣换休闲服只换一次，不是反复来回）
  if (/睡衣|家居/.test(wearing)) {
    try {
      const casual = (loadWardrobe(imDir).items || []).find((it) => String(it.id || '').startsWith('wear-') && !/睡衣|家居/.test(String(it.name || '')))
      if (casual) {
        await callMcpTool('world_update', { outfit: casual.id })
        done.push(`换 ${casual.name}`)
        // 2026-12-05 master 定：不带备用衣服出门——穿两件（打底+外套），热了脱一层 carry- 放包就行。
      }
    } catch (e) {
      log(`换休闲服失败：${e?.message || e}`)
    }
  }
  // ② 雨雪：衣柜里有雨衣就套（雨衣在哪都能穿，不看室内外）
  if (rainExpected) {
    try {
      const rain = (loadWardrobe(imDir).items || []).find((it) => /雨衣/.test(String(it.name || '')))
      if (rain && !/雨衣/.test(wearing)) {
        await callMcpTool('world_update', { outfit: rain.id })
        done.push('套雨衣')
      }
    } catch (e) {
      log(`套雨衣失败：${e?.message || e}`)
    }
  }
  if (!Number.isFinite(temp) || temp > OUTDOOR_COLD_C) return done.length ? done.join('、') : null
  // 外面冷：没穿棉服就先换厚衣
  if (!/棉服/.test(wearing)) {
    const coat = pickOutfit(imDir, { feel: '冷', wearing })
    if (coat) {
      try { await callMcpTool('world_update', { outfit: coat.id }); done.push(`换 ${coat.name}`) } catch (e) { log(`换厚衣失败：${e?.message || e}`) }
    }
  }
  // 补戴配件（id 优先用衣柜里记的 acc-）
  const ACC = { 围巾: 'acc-scarf-plaid', 手套: 'acc-glove-camel', 帽子: 'acc-hat-navy' }
  try {
    for (const it of loadWardrobe(imDir).items || []) {
      if (!String(it.id || '').startsWith('acc-')) continue
      const n = String(it.name || '')
      if (/围巾/.test(n)) ACC.围巾 = it.id
      else if (/手套/.test(n)) ACC.手套 = it.id
      else if (/帽/.test(n)) ACC.帽子 = it.id
    }
  } catch (e) { silent('act', e) }
  for (const [k, id] of Object.entries(ACC)) {
    const re = k === '围巾' ? /围巾/ : k === '手套' ? /手套/ : /帽/
    if (worn.some((w) => re.test(w))) continue
    try { await callMcpTool('world_update', { outfit: id }); done.push(`戴${k}`) } catch (e) { log(`戴${k}失败：${e?.message || e}`) }
  }
  return done.length ? done.join('、') : null
}
