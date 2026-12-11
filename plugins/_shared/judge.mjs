/**
 * judge.mjs —— 统一判定内核（2026-12-08）
 *
 * 为什么要有这个：插件的判定逻辑散在四处，各扫各的——
 *   memory-index/lib/kind-rules.mjs      72 行 1 个正则（事件→因果）
 *   memory-index/lib/relation-rules.mjs 102 行 18 个正则（约定/称呼/时间…）
 *   memory-index/lib/interact-extract.mjs 139 行 2 个正则（人·物·事互动）
 *   yuyu-world/lib/causes.mjs           132 行 42 个正则（鱼世界因果）
 *   memory-index/lib/objects.mjs        物表归因（属性排他）
 * 五套判定，五套阈值，改一处不知道别处会不会坏。这个文件把它们收成一套。
 *
 * 判定分三层，和 master 定的物表排他一致，只是推广到任意类别：
 *   ① 独有词命中（props）  → 直接判它
 *   ② 排除词命中（never）  → 剔除它
 *   ③ 都命中或都不中      → 按权重打分，并列就报 ambiguous，不硬猜
 *
 * 纯规则、纯本地、0 token。类别词表放 taxonomy.mjs，判定逻辑放这里。
 */

/**
 * @typedef {Object} Category
 * @property {string} id         稳定 id（give / speech / together …）
 * @property {string} name       人看的名字
 * @property {string[]} props    独有词：出现即强烈指向该类
 * @property {string[]} [never]  排除词：出现即说明不是该类
 * @property {string[]} [aliases] 该类别的别名（也算 props）
 * @property {number} [weight]   默认 1
 * @property {boolean} [multi]   允许和其他类共存（默认 false，互斥）
 */

function norm(s) {
  return String(s || '')
}

/** 一个类别对一段文本打分。返回 { score, hits, killed, killWord } */
export function scoreCategory(cat, text) {
  const t = norm(text)
  if (!t) return { score: 0, hits: [], killed: false, killWord: '' }
  const props = [...(cat.props || []), ...(cat.aliases || [])].filter(Boolean)
  const never = (cat.never || []).filter(Boolean)

  // ② 排除优先：出现绝不可能是该类
  const killWord = never.find((w) => t.includes(w))
  if (killWord) return { score: 0, hits: [], killed: true, killWord }

  // ① 独有词
  const hits = props.filter((w) => t.includes(w))
  if (!hits.length) return { score: 0, hits: [], killed: false, killWord: '' }

  // 长词权重高（「告诉他」比「给」更确定）；命中越多越确定
  const lenScore = hits.reduce((s, w) => s + Math.min(8, w.length), 0)
  const base = hits.length * 2 + lenScore * 0.35
  return { score: base * (cat.weight ?? 1), hits: hits.slice(0, 5), killed: false, killWord: '' }
}

/**
 * 判定一段文本属于哪个类别。
 *
 * @param {string} text
 * @param {Category[]} categories
 * @param {Object} [opts]
 * @param {number} [opts.minScore=1]     低于此分视作没命中
 * @param {number} [opts.tieGap=1.2]     头名与次名差距小于此，判 ambiguous
 * @param {boolean} [opts.allowMulti=false] 允许多标签（multi:true 的类别可同时成立）
 * @returns {{ok:boolean, winner:string, winnerName:string, scores:Array, hits:string[], ambiguous:boolean, candidates:string[], killed:Array}}
 */
export function judge(text, categories, opts = {}) {
  const t = norm(text)
  const cats = Array.isArray(categories) ? categories.filter((c) => c && c.id) : []
  const minScore = Number(opts.minScore ?? 1)
  const tieGap = Number(opts.tieGap ?? 1.2)
  const allowMulti = opts.allowMulti === true

  const scored = cats.map((c) => ({ cat: c, ...scoreCategory(c, t) }))
  const killed = scored.filter((s) => s.killed).map((s) => ({ id: s.cat.id, why: s.killWord }))
  // 被排除的类别不参与打分
  const alive = scored.filter((s) => !s.killed && s.score >= minScore)
  alive.sort((a, b) => b.score - a.score)

  if (!alive.length) {
    return { ok: false, winner: '', winnerName: '', scores: [], hits: [], ambiguous: false, candidates: [], killed }
  }

  const top = alive[0]
  const second = alive[1]

  // 多标签：所有达标类别都可成立（multi 只影响「是否强制互斥」，不强制时全部保留）
  if (allowMulti) {
    return {
      ok: true,
      winner: top.cat.id,
      winnerName: top.cat.name,
      scores: alive.map((s) => ({ id: s.cat.id, score: Number(s.score.toFixed(2)), hits: s.hits })),
      hits: top.hits,
      ambiguous: false,
      candidates: alive.map((s) => s.cat.id),
      killed,
    }
  }

  // 互斥：头名和次名太近 → 不硬猜，报 ambiguous
  const ambiguous = Boolean(second) && top.score - second.score < tieGap
  return {
    ok: true,
    winner: top.cat.id,
    winnerName: top.cat.name,
    scores: alive.map((s) => ({ id: s.cat.id, score: Number(s.score.toFixed(2)), hits: s.hits })),
    hits: top.hits,
    ambiguous,
    candidates: ambiguous ? [top.cat.id, second.cat.id] : [top.cat.id],
    killed,
  }
}

/** 只要分数不要结论（排查用）。 */
export function explain(text, categories) {
  return categories.map((c) => {
    const s = scoreCategory(c, text)
    return { id: c.id, name: c.name, ...s, score: Number(s.score.toFixed(2)) }
  })
}

/**
 * 从语料里自动挖「独有词」：只出现在某一类的句子里、其他类从不出现的片段。
 * 这样词表能自己长，不用人一条条写（objects.mjs 的 mineProps 推广到这里）。
 *
 * @param {Array<{id:string, texts:string[]}>} corpora
 * @param {Object} [opts]
 * @returns {Object} { [catId]: [{word, hits, ratio}] }
 */
export function mineProps(corpora, { minHits = 0, minLen = 2, maxLen = 6, ratio = 0, limit = 40 } = {}) {
  const list = (Array.isArray(corpora) ? corpora : []).filter((c) => c && c.id && Array.isArray(c.texts) && c.texts.length)
  if (list.length < 2) return {}
  // 门槛自适应：语料少时不能要求出现太多次，否则一句一条的短样本永远挖不出
  const smallest = Math.min(...list.map((c) => c.texts.length))
  const needHits = Math.max(1, Math.min(minHits || 2, Math.ceil(smallest / 3)))
  const needRatio = ratio || 0.34
  // 先统计每类里出现的片段
  const perCat = new Map()
  for (const c of list) {
    const stat = new Map()
    for (const t of c.texts) {
      const seen = new Set()
      for (const run of String(t).match(/[\u4e00-\u9fa5]{2,}/g) || []) {
        for (let len = minLen; len <= maxLen; len += 1) {
          for (let i = 0; i + len <= run.length; i += 1) {
            const w = run.slice(i, i + len)
            if (seen.has(w)) continue
            seen.add(w)
            stat.set(w, (stat.get(w) || 0) + 1)
          }
        }
      }
    }
    perCat.set(c.id, stat)
  }
  // 只在某一类达标、其他类为 0 的，才算独有
  const out = {}
  for (const c of list) {
    const stat = perCat.get(c.id)
    const cands = []
    for (const [w, n] of stat) {
      if (n < needHits) continue
      // 出现率：这条词覆盖了本类多少比例的句子
      const own = n / c.texts.length
      if (own < needRatio) continue
      let shared = false
      for (const other of list) {
        if (other.id === c.id) continue
        if ((perCat.get(other.id).get(w) || 0) > 0) {
          shared = true
          break
        }
      }
      if (shared) continue
      cands.push({ word: w, hits: n, ratio: Number(own.toFixed(3)) })
    }
    // 长词优先（「车筐」比「车」具体）；但不要被长句淹了——按 hits*长度 排
    cands.sort((a, b) => b.hits * b.word.length - a.hits * a.word.length || b.word.length - a.word.length)
    if (cands.length) out[c.id] = cands.slice(0, limit)
  }
  return out
}
