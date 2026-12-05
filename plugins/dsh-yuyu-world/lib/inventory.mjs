/**
 * 鱼世界 · 物品增减小本子（2026-12-05 master 定）
 *
 * 为什么：上鱼、买东西、用掉、卖掉这些在回执里已经说清楚了，不用每次再去 world_now
 * 拉一遍「身上带着」。这里把回执里的增减抽出来记成一本流水（state/inventory.jsonl），
 * 要用的时候查本子，本子对不上再拉 world_now 核对。
 *
 * 只记能确定的：抓到「得到/钓上来 N 条 X」「买了 N 个 X」「用了/吃掉 N 个 X」「卖了 N 条 X」。
 * 抽不出来的不猜，宁可不记。
 */

const MAX_KEEP = 3000

import fs from 'node:fs'
import path from 'node:path'

export function makeInventory({ YUYU_DIR }) {
  const file = () => path.join(YUYU_DIR, 'state', 'inventory.jsonl')

  const CN_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
  const num = (s) => {
    if (s == null) return 1
    const t = String(s).trim()
    if (/^\d+$/.test(t)) return Number(t)
    if (CN_NUM[t]) return CN_NUM[t]
    return null
  }

  // 物品名的收尾词，抽名字时截到这些词
  const TAIL = /[，。、；;：:！!？?\s（）()]/
  const nameOf = (s) => {
    const m = String(s || '').match(TAIL)
    return m ? String(s).slice(0, m.index).trim() : String(s).trim()
  }

  function parse(text) {
    const t = String(text || '').replace(/\s+/g, ' ')
    if (!t) return null
    // 收入：得到 1 条沙丁鱼 / 钓上来一条沙丁鱼 / 捡到 3 个贝壳 / 买了 1 盒感冒冲剂
    let m = t.match(/(?:钓上来|钓上|得到|捡到|捡了|捞到|收获)\s*([0-9一两二三四五六七八九十]+)?\s*[条只个袋盒份本张把件]\s*([^，。、；;,]+)/)
    if (m) {
      const n = num(m[1]) ?? 1
      const item = nameOf(m[2])
      if (item) return { dir: 'in', item, n }
    }
    m = t.match(/(?:买了|买下|买回)\s*([0-9一两二三四五六七八九十]+)?\s*[条只个袋盒份本张把件]?\s*([^，。、；;,]+)/)
    if (m) {
      const n = num(m[1]) ?? 1
      const item = nameOf(m[2])
      if (item) return { dir: 'in', item, n }
    }
    // 支出：卖了 1 条虾虎鱼 / 用了 1 份饵 / 吃掉 1 个包子 / 扔了
    m = t.match(/(?:卖了|卖出|卖掉)\s*([0-9一两二三四五六七八九十]+)?\s*[条只个袋盒份本张把件]?\s*([^，。、；;,]+)/)
    if (m) {
      const n = num(m[1]) ?? 1
      const item = nameOf(m[2])
      if (item) return { dir: 'out', item, n, note: '卖了' }
    }
    m = t.match(/(?:用了|用掉|吃掉|喝了|扔了|丢掉)\s*([0-9一两二三四五六七八九十]+)?\s*[条只个袋盒份本张把件]?\s*([^，。、；;,]+)/)
    if (m) {
      const n = num(m[1]) ?? 1
      const item = nameOf(m[2])
      if (item) return { dir: 'out', item, n }
    }
    return null
  }

  return {
    /** 回执一到就调：认得出就记一笔，认不出就什么都不做。返回 1/0。 */
    add(text, at = Date.now()) {
      try {
        const p = parse(text)
        if (!p) return 0
        const line = JSON.stringify({ at, ...p, note: String(text).replace(/\s+/g, ' ').slice(0, 90) })
        fs.mkdirSync(path.dirname(file()), { recursive: true })
        fs.appendFileSync(file(), line + '\n', 'utf8')
        // 太长了截一下，只留最近 MAX_KEEP 行
        const raw = fs.readFileSync(file(), 'utf8').trim().split(/\r?\n/)
        if (raw.length > MAX_KEEP) {
          fs.writeFileSync(file(), raw.slice(-MAX_KEEP).join('\n') + '\n', 'utf8')
        }
        return 1
      } catch { return 0 }
    },

    /** 当前该有哪些东西：{ 物品: 数量 }，只算还有剩下的。 */
    summary() {
      try {
        const rows = fs.readFileSync(file(), 'utf8').trim().split(/\r?\n/).filter(Boolean).map((s) => JSON.parse(s))
        const m = new Map()
        for (const r of rows) {
          const k = String(r.item || '').trim()
          if (!k) continue
          const d = r.dir === 'out' ? -1 : 1
          m.set(k, (m.get(k) || 0) + d * Number(r.n || 1))
        }
        const out = {}
        for (const [k, v] of m) if (v !== 0) out[k] = v
        return out
      } catch { return {} }
    },

    /** 最近几笔。 */
    last(n = 10) {
      try {
        const rows = fs.readFileSync(file(), 'utf8').trim().split(/\r?\n/).filter(Boolean)
        return rows.slice(-n).map((s) => JSON.parse(s))
      } catch { return [] }
    },

    summaryLine(max = 8) {
      const s = this.summary()
      const ks = Object.keys(s).slice(0, max)
      if (!ks.length) return ''
      return ks.map((k) => `${k}×${s[k]}`).join('、')
    },

    /** 最近一笔记账距今多少毫秒（没有记录返回 Infinity）。核对前先看这个，刚记过就别再核。 */
    sinceLast() {
      try {
        const rows = fs.readFileSync(file(), 'utf8').trim().split(/\r?\n/).filter(Boolean)
        if (!rows.length) return Infinity
        const last = JSON.parse(rows[rows.length - 1])
        return Date.now() - Number(last.at || 0)
      } catch { return Infinity }
    },

    /** 冷却判断：min 分钟内刚记过账，就不必再去 world_now 核对（2026-12-05 master 定：跟唤醒一个节拍，9 分钟）。 */
    fresh(min = 9) {
      return this.sinceLast() < min * 60_000
    },
  }
}
