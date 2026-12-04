/**
 * 鱼世界 · 店里商品清单（2026-12-03 master 定：到买东西的地方，把货架上的东西记进插件）
 *
 * world_now 在店里会列「在这里能买」；把里面的名字/id/价格扒出来，存 <工作区>/state/shop-items.json。
 * 之后买东西先查这里——有 id 直接 world_do 买，不用每次瞎猜。
 */
import fs from 'node:fs'
import path from 'node:path'

function fileOf(imDir) {
  return path.join(imDir || process.cwd(), 'state', 'shop-items.json')
}

export function parseShopItems(nowText, place = '') {
  const s = String(nowText || '')
  const idx = s.indexOf('在这里能买')
  if (idx < 0) return []
  const seg = s.slice(idx).split(/\n\n/)[0] || ''
  const out = []
  for (const line of seg.split(/\r?\n/)) {
    const m = line.match(/^\s*[·\-]\s*(.+?)\s+([a-z0-9-]+)[^\d\n]{0,16}?(\d+)\s*贝/)
    if (m) out.push({ name: m[1].trim(), id: m[2], price: Number(m[3]), place })
  }
  return out
}

export function loadShopItems(imDir) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(imDir), 'utf8'))
    return j && typeof j === 'object' && Array.isArray(j.items) ? j : { items: [], updatedAt: null }
  } catch {
    return { items: [], updatedAt: null }
  }
}

export function mergeShopItems(imDir, items, now = Date.now()) {
  if (!Array.isArray(items) || !items.length) return { ok: false, added: 0 }
  const old = loadShopItems(imDir)
  const map = new Map(old.items.filter((x) => x && x.id).map((x) => [x.id, x]))
  let added = 0
  for (const it of items) {
    if (!it || !it.id) continue
    if (!map.has(it.id)) added += 1
    map.set(it.id, { ...(map.get(it.id) || {}), ...it, seenAt: new Date(now).toISOString() })
  }
  try {
    fs.mkdirSync(path.dirname(fileOf(imDir)), { recursive: true })
    fs.writeFileSync(fileOf(imDir), JSON.stringify({ items: [...map.values()], updatedAt: new Date(now).toISOString() }, null, 2), 'utf8')
    return { ok: true, added, total: map.size }
  } catch {
    return { ok: false, added: 0 }
  }
}
