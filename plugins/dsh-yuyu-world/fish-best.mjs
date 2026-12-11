/**
 * 最佳饵料配比（2026-12-07 master 定）：
 * 按「钓到的鱼值多少钱」算每套饵/窝料赚得多不多，取最赚的那套，以后只买那套。
 * 数据：~/.dsh/yuyu/state/fish-log.csv（每竿一行：时间,钓位,季节,天气,潮汐,饵,窝料,事件,卖价）
 * 没有足够样本就先用默认（腥味活饵 + 腥窝料），并标样本不足。
 * 输出：~/.dsh/yuyu/state/fish-best.json
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIR = path.join(os.homedir(), '.dsh', 'yuyu', 'state')
const LOG = path.join(DIR, 'fish-log.csv')
const PRICES = path.join(DIR, 'fish-prices.json')
const OUT = path.join(DIR, 'fish-best.json')

function readLog() {
  if (!fs.existsSync(LOG)) return []
  const lines = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).filter(Boolean)
  const head = lines.shift().split(',')
  const idx = (name) => head.findIndex((h) => String(h).includes(name))
  const iBait = idx('饵')
  const iChum = idx('窝料')
  const iPay = idx('卖价')
  const iEvt = idx('事件')
  return lines.map((l) => {
    const c = l.split(',')
    return {
      bait: (c[iBait] || '').trim(),
      chum: (c[iChum] || '').trim(),
      pay: Number((c[iPay] || '').replace(/[^\d.]/g, '')) || 0,
      event: (c[iEvt] || '').trim(),
    }
  }).filter((r) => r.bait)
}

function topPrice() {
  try {
    const doc = JSON.parse(fs.readFileSync(PRICES, 'utf8'))
    const list = Object.values(doc.prices || {}).map((p) => ({ fish: p.fish, unit: Number(p.maxUnit || p.lastUnit || 0) }))
    list.sort((a, b) => b.unit - a.unit)
    return list[0] || null
  } catch { return null }
}

const rows = readLog()
const groups = new Map()
for (const r of rows) {
  const key = `${r.bait}|${r.chum}`
  const g = groups.get(key) || { bait: r.bait, chum: r.chum, casts: 0, pay: 0, fishes: 0 }
  g.casts += 1
  g.pay += r.pay
  if (r.pay > 0) g.fishes += 1
  groups.set(key, g)
}
const ranked = [...groups.values()]
  .map((g) => ({ ...g, avg: g.casts ? g.pay / g.casts : 0, hit: g.casts ? g.fishes / g.casts : 0 }))
  .sort((a, b) => b.avg - a.avg)

const enough = ranked.length > 0 && ranked[0].casts >= 9
const best = enough ? ranked[0] : { bait: 'bait-shrimp', chum: 'chum-shrimp', casts: 0, pay: 0, avg: 0, hit: 0 }
const price = topPrice()

const out = {
  at: new Date().toISOString(),
  source: enough ? `样本 ${best.casts} 竿，按每竿卖价排的` : '样本不足（<9 竿），先用默认腥饵组合',
  bait: best.bait,
  chum: best.chum,
  avgPerCast: Number(best.avg.toFixed(1)),
  hitRate: Number((best.hit * 100).toFixed(0)),
  bestFish: price ? { fish: price.fish, unit: price.unit } : null,
  ranking: ranked.slice(0, 8).map((g) => ({ bait: g.bait, chum: g.chum, casts: g.casts, avg: Number(g.avg.toFixed(1)), hit: Number((g.hit * 100).toFixed(0)) })),
}
fs.mkdirSync(DIR, { recursive: true })
fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8')

console.log(`最佳组合：饵 ${out.bait} + 窝料 ${out.chum}（${out.source}）`)
if (out.bestFish) console.log(`目前记录到最贵的鱼：${out.bestFish.fish}，一条 ${out.bestFish.unit} 贝`)
if (out.ranking.length) {
  console.log('排行：')
  for (const r of out.ranking) console.log(`  ${r.bait} + ${r.chum}：${r.casts} 竿，每竿 ${r.avg} 贝，中鱼率 ${r.hit}%`)
}
console.log(`已写 ${OUT}`)
