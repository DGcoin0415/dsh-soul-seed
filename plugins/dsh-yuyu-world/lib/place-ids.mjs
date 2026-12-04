/**
 * 地点 id 台账（2026-12-04 master 定）：不靠现实猜，只认 world_now 里真出现过的。
 *
 * 做法：每次 world_now 回来，把文里「名称 + id」的配对抠出来存进
 * ~/.dsh/yuyu/place-ids.json；下次要去某类地方，先查台账，台账没有再问 world_now。
 * 台账只增不改——见过的 id 一定是世界给的，不会被猜的覆盖。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'place-ids.json')

const KINDS = {
  flea: /旧货市集|旧货市场|老街市集/,
  cinema: /电影院|影院/,
  lottery: /彩票/,
  canteen: /食堂/,
  snack: /小吃街/,
  bbq: /烧烤/,
  garden: /菜园/,
  seafood: /海鲜|排档/,
  cafe: /咖啡/,
  clinic: /药房|医院/,
  market: /超市|菜市场/,
  library: /图书馆/,
}

export function loadPlaceIds() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function savePlaceIds(map) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(map, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function kindOf(name) {
  for (const [k, re] of Object.entries(KINDS)) if (re.test(name)) return k
  return ''
}

/**
 * 从 world_now 原文里抠「名称 + id」配对，记进台账。
 * 认两种写法：`名称（id）`、`名称 id`（id 为小写字母/数字/连字符）。
 * 返回这次新记住的条数。
 */
export function rememberPlaceIds(text, now = Date.now()) {
  const t = String(text || '')
  const map = loadPlaceIds()
  let added = 0
  const re = /([\u4e00-\u9fa5A-Za-z]{2,12})\s*[（(]\s*([a-z][a-z0-9-]{1,30})\s*[)）]/g
  let m
  while ((m = re.exec(t))) {
    const name = m[1]
    const id = m[2]
    const key = kindOf(name) || name
    if (!key || map[key]) continue
    map[key] = { name, id, seenAt: new Date(now).toISOString() }
    added += 1
  }
  // 第二种写法：`能去哪儿：红汤记 hongtang-mlt`
  const line = (t.match(/能去哪儿[：:]([^\n]+)/) || [])[1] || ''
  for (const chunk of line.split(/[、,，]/)) {
    const mm = chunk.trim().match(/^([\u4e00-\u9fa5]{2,12})\s+([a-z][a-z0-9-]{1,30})$/)
    if (!mm) continue
    const key = kindOf(mm[1]) || mm[1]
    if (map[key]) continue
    map[key] = { name: mm[1], id: mm[2], seenAt: new Date(now).toISOString() }
    added += 1
  }
  if (added) savePlaceIds(map)
  return added
}

/** 按类别取台账里的地点（返回 {name,id} 或 null）。 */
export function lookupPlace(kind) {
  const map = loadPlaceIds()
  const hit = map[kind]
  return hit && hit.id ? hit : null
}

/** 台账里全部条目（调试用）。 */
export function listPlaces() {
  return loadPlaceIds()
}
