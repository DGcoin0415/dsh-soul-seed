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

// 穿衣巡检（2026-12-04 从 index.js 拆出，并入穿衣模块）
// 职责：按时看一次体感（world_now 不花钱），在家能换就直接换，在外只提醒；
// 拿不准的地方走 life.mjs 的 clothesAdvice，衣柜走本模块的 pickOutfit。
import { clothesAdvice } from './life.mjs'

const CLOTHES_CHECK_MS = 60 * 60 * 1000
const CLOTHES_NEWS_COOLDOWN_MS = 2 * 3600 * 1000
export async function clothesCheckTick(now, log = () => {}, deps = {}) {
  const { readWake, saveWake, callMcpTool, workspaceDir = '' } = deps
  let wake
  try {
    wake = readWake()
  } catch {
    return
  }
  if (!wake || typeof wake !== 'object') return
  const last = Number(wake.lastClothesCheckAt || 0)
  if (last && now - last < CLOTHES_CHECK_MS) return
  wake.lastClothesCheckAt = now
  let text = ''
  try {
    text = await callMcpTool('world_now', {})
  } catch {
    saveWake(wake)
    return
  }
  const msg = clothesAdvice(text, now)
  if (!msg) {
    saveWake(wake)
    return
  }
  // ③ 在家就直接换：挑一套按体感合适的，换完记日志
  const atHome = /你在：家(?![·\w])/.test(String(text || ''))
  let acted = ''
  try {
    const body = (String(text || '').match(/身体：[^\n]*/) || [''])[0]
    if (atHome && typeof pickOutfit === 'function') {
      const feel = /热/.test(body) ? '热' : '冷'
      const pick = pickOutfit(workspaceDir, { feel })
      if (pick) {
        await callMcpTool('world_update', { outfit: pick.id })
        acted = `已换${pick.name}`
        log(`穿衣巡检：${msg} → ${acted}`)
      }
    }
  } catch (e) {
    log(`穿衣巡检换衣失败：${e?.message || e}`)
  }
  // ② 同一条建议 2 小时内不重推；换了就不必再推
  const lastNewsAt = Number(wake.lastClothesNewsAt || 0)
  const sameAdvice = String(wake.lastClothesAdvice || '') === msg
  if (!acted && !(sameAdvice && now - lastNewsAt < CLOTHES_NEWS_COOLDOWN_MS)) {
    wake.lastClothesAdvice = msg
    wake.lastClothesNewsAt = now
    if (!Array.isArray(wake.news)) wake.news = []
    if (!wake.news.includes(msg)) wake.news.push(msg)
    wake.lastWakeAt = 0 // 立刻叫一次，不压到下一个间隔
    log(`穿衣巡检：${msg}`)
  }
  saveWake(wake)
}
