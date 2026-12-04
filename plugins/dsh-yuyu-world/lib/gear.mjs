/**
 * 鱼世界 · 装备与缺东西（2026-12-03 master 定）
 *
 * 起因：上次骑车没雨衣，淋成落汤鸡回家——缺的东西要记下来，下次出门先去看有没有卖。
 * 数据存 <工作区>/state/gear.json：{ raincoat, umbrella, headlamp, bait, missing: [{item, sellAt, note, at}] }
 * 规则书（body 节）：淋湿 90 分钟自己干，洗热水澡/换衣马上干；骑车只有雨衣管用。
 */
import fs from 'node:fs'
import path from 'node:path'

function fileOf(imDir) {
  return path.join(imDir || process.cwd(), 'state', 'gear.json')
}

/** 从 world_now 的「身上带着」看现在有什么。 */
export function parseGear(nowText) {
  const s = String(nowText || '')
  const carrying = (s.match(/身上带着：([^\n]+)/) || [])[1] || ''
  return {
    raincoat: /雨衣/.test(carrying),
    umbrella: /伞/.test(carrying),
    headlamp: /头灯/.test(carrying),
    bait: /饵/.test(carrying),
    frontBasket: /车筐|篮子|后备箱/.test(s),
  }
}

export function loadGear(imDir) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(imDir), 'utf8'))
    return j && typeof j === 'object' ? { ...j, missing: Array.isArray(j.missing) ? j.missing : [] } : { missing: [] }
  } catch {
    return { missing: [] }
  }
}

export function saveGear(imDir, gear) {
  try {
    fs.mkdirSync(path.dirname(fileOf(imDir)), { recursive: true })
    fs.writeFileSync(fileOf(imDir), JSON.stringify(gear, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 按东西类型猜在哪买（2026-12-03 master 定：日用品去超市，专用品去专卖店）。 */
const BUY_AT = [
  [/饵|窝料|竿|钩|线|渔具|浮漂|头灯/, '潮信渔具'],
  [/药|起泡|肠胃|感冒/, '药房'],
  [/书|杂志/, '书店'],
  [/菜|肉|米|面|蛋|水果|洗衣液|纸巾|伞|雨衣|牙膏|肥皂/, '超市/便利店'],
]
export function buyAt(item) {
  for (const [re, at] of BUY_AT) if (re.test(String(item || ''))) return at
  return '超市'
}

/** 记一条「缺东西」：下次出门先看有没有卖。 */
export function markMissing(imDir, item, { sellAt = '', note = '', now = Date.now() } = {}) {
  const key = String(item || '').trim()
  if (!key) return { ok: false }
  const gear = loadGear(imDir)
  const hit = gear.missing.find((m) => m.item === key)
  if (hit) {
    hit.sellAt = sellAt || hit.sellAt || buyAt(key)
    hit.note = note || hit.note
    hit.at = new Date(now).toISOString()
  } else {
    gear.missing.push({ item: key, sellAt: sellAt || buyAt(key), note, at: new Date(now).toISOString() })
  }
  saveGear(imDir, gear)
  return { ok: true, count: gear.missing.length }
}

/** 用 world_now 的「身上带着」刷新已有/缺的状态。 */
export function syncGearFromNow(imDir, nowText) {
  const have = parseGear(nowText)
  const gear = loadGear(imDir)
  gear.have = { ...(gear.have || {}), ...have }
  gear.updatedAt = new Date().toISOString()
  // 有的就把「缺」清掉
  gear.missing = gear.missing.filter((m) => {
    if (m.item === '雨衣' && have.raincoat) return false
    if (m.item === '伞' && have.umbrella) return false
    if (m.item === '头灯' && have.headlamp) return false
    return true
  })
  saveGear(imDir, gear)
  return gear
}

/** 读事件联想表的「鱼世界」段（2026-12-03 接回：之前 memory-index/items.mjs + item-check.mjs 那套）。 */
export function loadEvents(imDir) {
  let md = ''
  try {
    md = fs.readFileSync(path.join(imDir || process.cwd(), 'shared', '资料', '事件联想.md'), 'utf8')
  } catch {
    return []
  }
  const seg = (md.split(/###\s*鱼世界/)[1] || '').split(/###\s*现实/)[0]
  const out = []
  for (const line of seg.split(/\r?\n/)) {
    const m = line.match(/^\|\s*`?([a-z0-9-]+)`?\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*([^|]*)\|/)
    if (!m || m[1] === '---') continue
    const splitList = (s) => String(s || '').split(/[、,，]/).map((x) => x.trim()).filter(Boolean)
    out.push({ id: m[1], alias: m[2].trim(), must: splitList(m[3]), optional: splitList(m[4]) })
  }
  return out
}

/** 按事件查「还缺什么」：拿 world_now 原文当随身清单。返回 null 表示没这个事件。 */
export function checkEventGear(imDir, eventId, haveText) {
  const event = loadEvents(imDir).find((e) => e.id === eventId)
  if (!event) return null
  const have = String(haveText || '')
  const missing = event.must.filter((item) => !have.includes(item.replace(/（[^）]*）/g, '')))
  return { event, missing }
}
