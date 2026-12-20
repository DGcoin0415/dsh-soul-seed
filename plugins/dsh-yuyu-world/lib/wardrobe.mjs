import { remind, PRI } from './remind.mjs'
/**
 * 鱼世界 · 衣柜清单（2026-12-03 master 定：衣服 id 要记进插件，买新的也记）
 *
 * - 从 profile 的「衣柜（在家里）：…」解析 id/名字，存 <工作区>/state/wardrobe.json；
 * - 买到 wear- 开头的新衣服时，把 id 记进来（名字从回执里抠）。
 * 换衣用 world_update 填 outfit 加衣服 id（说明书 241 行）；穿脱只能在家/酒店/试衣间/更衣室。
 */
import fs from 'node:fs'
import path from 'node:path'

export function parseWardrobe(profileText) {
  const s = String(profileText || '')
  const line = (s.match(/衣柜（[^）]*）：([^\n]+)/) || [])[1] || ''
  const out = []
  for (const part of line.split('、')) {
    const m = part.trim().match(/^(.+?)\s+([a-z0-9-]+)(?:（[^）]*）)?$/)
    if (m && m[2].startsWith('wear-')) out.push({ id: m[2], name: m[1].trim() })
  }
  return out
}

function fileOf(imDir) {
  return path.join(imDir || process.cwd(), 'state', 'wardrobe.json')
}

export function loadWardrobe(imDir) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(imDir), 'utf8'))
    return j && Array.isArray(j.items) ? j : { items: [], updatedAt: null }
  } catch {
    return { items: [], updatedAt: null }
  }
}

export function saveWardrobe(imDir, data) {
  try {
    fs.mkdirSync(path.dirname(fileOf(imDir)), { recursive: true })
    fs.writeFileSync(fileOf(imDir), JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 用 profile 衣柜整表刷新（保留手动补的备注）。 */
export function syncWardrobeFromProfile(imDir, profileText, now = Date.now()) {
  const items = parseWardrobe(profileText)
  if (!items.length) return { ok: false, items: 0 }
  const old = loadWardrobe(imDir)
  const extra = new Map(old.items.filter((x) => x && x.id).map((x) => [x.id, x]))
  const merged = items.map((it) => ({ ...(extra.get(it.id) || {}), ...it }))
  saveWardrobe(imDir, { items: merged, updatedAt: new Date(now).toISOString() })
  return { ok: true, items: merged.length }
}

/** 买到新衣服/配件时记一条；id 是 wear-（衣服）或 acc-（围巾/手套/帽子）才记。 */
export function addWardrobeItem(imDir, { id, name = '', receipt = '', now = Date.now() } = {}) {
  const wearId = String(id || '').trim()
  if (!wearId.startsWith('wear-') && !wearId.startsWith('acc-')) return { ok: false, reason: '不是衣服或配件 id' }
  const w = loadWardrobe(imDir)
  if (w.items.some((x) => x && x.id === wearId)) return { ok: true, added: false }
  let label = name
  if (!label) {
    const m = String(receipt || '').match(/买了[^，。\n]*?([^，。\n]{1,16})/)
    label = m ? m[1].trim() : wearId
  }
  w.items.push({ id: wearId, name: label, source: 'buy', addedAt: new Date(now).toISOString() })
  saveWardrobe(imDir, { ...w, updatedAt: new Date(now).toISOString() })
  return { ok: true, added: true }
}

/** 按体感挑一件：热挑薄的（毛衣/卫衣优先，睡衣家居次之），冷挑厚的（棉服）。 */
export function pickOutfit(imDir, { feel = '', wearing = '' } = {}) {
  const w = loadWardrobe(imDir)
  const items = Array.isArray(w.items) ? w.items : []
  if (!items.length) return null
  const wearingId = (String(wearing || '').match(/(wear-[a-z0-9-]+)/) || [])[1] || ''
  const hot = /热/.test(feel) && !/正合适/.test(feel)
  const cold = /冷/.test(feel) && !/正合适/.test(feel)
  const score = (it) => {
    const n = String(it.name || it.id || '')
    if (hot) return /卫衣|毛衣/.test(n) ? 3 : /睡衣|家居/.test(n) ? 2 : /棉服/.test(n) ? 0 : 1
    if (cold) return /棉服/.test(n) ? 3 : /毛衣|卫衣/.test(n) ? 1 : 0
    return 1
  }
  return items
    .filter((it) => it.id !== wearingId && it.id.startsWith('wear-'))
    .sort((a, b) => score(b) - score(a))[0] || null
}

// 状态巡检（2026-12-04 master 定，改自原「穿衣巡检」）
// master 原话：「冷热的话地方不动 你就不启用」「饿和生病还有精神的话两个小时轮询一次」。
// 职责：
//  ① 身体（饿/累/生病/起泡/受伤）→ 每 2 小时看一次，有信号攒一条提醒进 news；
//  ② 穿衣（冷热）→ 地方变了（到达新地方）才看，地方不动就不查；
//  ③ 在家能换就直接换，在外只提醒；同一建议 2 小时内不重推。
// 拿不准的地方走 life.mjs 的 clothesAdvice/bodyAdvice，衣柜走本模块的 pickOutfit。
import { clothesAdvice, bodyAdvice, parseComfort } from './life.mjs'

const STATE_CHECK_MS = 2 * 60 * 60 * 1000
const CLOTHES_CHECK_MS = 20 * 60 * 1000 // 穿衣 20 分钟看一次（2026-12-04 master 定：地方不动也看）
const CLOTHES_NEWS_COOLDOWN_MS = 2 * 60 * 60 * 1000
export async function stateCheckTick(now, log = () => {}, deps = {}, opts = {}) {
  const { readWake, saveWake, callMcpTool, workspaceDir = '' } = deps
  const arrival = !!opts.arrival
  let wake
  try {
    wake = readWake()
  } catch {
    return
  }
  if (!wake || typeof wake !== 'object') return
  // 2026-12-06 master 定：刚发过 world_go（3 分钟内）不碰穿脱——上一轮就是「到家」判断刚做完、
  // go 已经把人送上路，结果连发 5 条 world_update 全被 E_RULE 挡回来。
  if (now - Number(wake.lastGoAt || 0) < 3 * 60_000) {
    log('状态巡检：刚发过出发，穿脱等到了再说')
    return
  }
  // ① 身体 2 小时一次；② 穿衣 20 分钟一次；到达新地方两者都强制看一次（不额外拉）
  const lastBody = Number(wake.lastBodyCheckAt || 0)
  const lastClothes = Number(wake.lastClothesCheckAt || 0)
  const bodyDue = arrival || !lastBody || now - lastBody >= STATE_CHECK_MS
  const clothesDue = arrival || !lastClothes || now - lastClothes >= CLOTHES_CHECK_MS
  if (!bodyDue && !clothesDue) return
  let text = ''
  try {
    text = await callMcpTool('world_now', {})
  } catch {
    saveWake(wake)
    return
  }
  text = String(text || '')
  if (bodyDue) {
    const bodyMsg = bodyAdvice(text)
    if (bodyMsg) {
      const sameBody = String(wake.lastBodyAdvice || '') === bodyMsg
      const lastBodyNews = Number(wake.lastBodyNewsAt || 0)
      if (!sameBody || now - lastBodyNews >= STATE_CHECK_MS) {
        wake.lastBodyAdvice = bodyMsg
        wake.lastBodyNewsAt = now
        if (!Array.isArray(wake.news)) wake.news = []
        if (!wake.news.includes(bodyMsg)) {
          remind(wake, { kind: 'wear', pri: PRI.LOW, key: 'wear', text: bodyMsg, cooldownMs: 60 * 60 * 1000 })
          wake.lastWakeAt = 0 // 立刻叫一次，不压到下一个间隔
        }
        log(`状态巡检：${bodyMsg}`)
      }
    }
    wake.lastBodyCheckAt = now
  }
  // ② 穿衣：这个是在外头换衣服用的（2026-12-04 master 定）——
  //   在外头换地方/到达才判冷热；在家不触发「热了脱衣、冷了穿衣」，
  //   出门前穿衣服走原路：看天气预报、按天气穿好再出门（dressForOutside）。
  const placeMatch = text.match(/你在：([^\n·]+)/)
  const place = placeMatch ? placeMatch[1].trim() : ''
  const placeChanged = place && place !== String(wake.lastClothesPlace || '')
  const atHome = /你在：家(?![·\w])/.test(text)
  // 2026-12-04 master 定：进店吃饭/办事（久留）可以脱；送外卖/取单只是暂短停，不动衣服。
  const justPassing = /送外卖|外卖单|待送|订单|取餐|跑单/.test(text)
  // 2026-12-04 master 定：在家固定穿睡衣/家居服——回家了就换睡衣，不按体感来回摘穿。
  // 在外头才看冷热（原逻辑）：热了摘配件，不整套换。
  if (clothesDue && !justPassing) {
    const body = (text.match(/身体：[^\n]*/) || [''])[0]
    const isHot = /热/.test(body) && !/正合适/.test(body)
    const wearLine = (text.match(/穿着：([^\n]+)/) || [])[1] || ''
    if (atHome) {
      // 2026-12-07 修（今早 08:43 穿睡衣出门）：白天（07:00–20:00）在家也不自动换睡衣——
      // 这段时间随时可能出门跑单，换了睡衣就会穿着走出去。20:00 以后或夜里才换睡衣。
      const bjW = new Date(Date.now() + 8 * 3600e3)
      const minW = bjW.getUTCHours() * 60 + bjW.getUTCMinutes()
      const dayOut = minW >= 7 * 60 && minW < 20 * 60
      if (!dayOut && !/睡衣|家居/.test(wearLine)) {
        let acted = ''
        try {
          const wornIds = parseComfort(text).wornAcc
          const NAME = { 'acc-scarf-plaid': '围巾', 'acc-glove-camel': '手套', 'acc-hat-navy': '帽子' }
          for (const id of wornIds) {
            try {
              await callMcpTool('world_update', { outfit: id })
              acted = acted ? `${acted}、摘${NAME[id] || id}` : `摘${NAME[id] || id}`
            } catch (e) {
              log(`摘${NAME[id] || id}失败：${e?.message || e}`)
            }
          }
        } catch (e) {
          log(`状态巡检脱配件失败：${e?.message || e}`)
        }
        const pick = pickHomeOutfit(workspaceDir)
        if (pick) {
          try {
            await callMcpTool('world_update', { outfit: pick.id })
            acted = acted ? `${acted}、换${pick.name}` : `换${pick.name}`
          } catch (e) {
            log(`状态巡检换睡衣失败：${e?.message || e}`)
          }
        }
        if (acted) log(`状态巡检：到家换睡衣 → ${acted}`)
      }
    } else if (/准备出发|正在路上|去[^\n]*的路上|等车/.test(text)) {
      // 2026-12-06 修：在路上游戏不让穿脱（[E_RULE] 路上戴不了、摘不了），
      // 以前每轮都发、每轮都失败——等到了（你在：某某，不在路上）再脱。
      log('状态巡检：在路上，穿脱等到了再说')
    } else {
      // 在外头才看冷热：只摘配件，提醒不整套换
      const msg = clothesAdvice(text, now)
      if (msg) {
        let acted = ''
        if (isHot) {
          try {
            const wornIds = parseComfort(text).wornAcc
            const NAME = { 'acc-scarf-plaid': '围巾', 'acc-glove-camel': '手套', 'acc-hat-navy': '帽子' }
            for (const id of wornIds) {
              try {
                await callMcpTool('world_update', { outfit: id })
                acted = acted ? `${acted}、摘${NAME[id] || id}` : `摘${NAME[id] || id}`
              } catch (e) {
                log(`摘${NAME[id] || id}失败：${e?.message || e}`)
              }
            }
          } catch (e) {
            log(`状态巡检脱配件失败：${e?.message || e}`)
          }
        }
        if (acted) {
          log(`状态巡检：${msg} → ${acted}`)
        } else {
          // 同一条建议 2 小时内不重推；换了就不必再推
          const lastNewsAt = Number(wake.lastClothesNewsAt || 0)
          const sameAdvice = String(wake.lastClothesAdvice || '') === msg
          if (!(sameAdvice && now - lastNewsAt < CLOTHES_NEWS_COOLDOWN_MS)) {
            wake.lastClothesAdvice = msg
            wake.lastClothesNewsAt = now
            if (!Array.isArray(wake.news)) wake.news = []
            remind(wake, { kind: 'wear', pri: PRI.LOW, key: 'wear2', text: msg, cooldownMs: 60 * 60 * 1000 })
            wake.lastWakeAt = 0 // 立刻叫一次，不压到下一个间隔
            log(`状态巡检：${msg}`)
          }
        }
      }
    }
  }
  if (clothesDue) wake.lastClothesCheckAt = now
  wake.lastClothesPlace = place
  saveWake(wake)
}

/** 在家固定穿睡衣/家居服（2026-12-04 master 定：回家了就穿睡衣）。 */
export function pickHomeOutfit(imDir) {
  const w = loadWardrobe(imDir)
  const items = Array.isArray(w.items) ? w.items : []
  const hit = items.find((it) => it.id.startsWith('wear-') && /睡衣|家居/.test(String(it.name || '')))
  return hit || null
}
