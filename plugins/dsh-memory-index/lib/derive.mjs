/**
 * derive.mjs —— 推断边（2026-12-08）
 *
 * 这是「网」比「一堆 A→B 对子」强的地方：单条边是记下来的，**三条边能推出新边**。
 *
 * 支持三种推断：
 *   ① 物的转移链：A 把东西给了 B，B 又给了 C ⇒ 那东西现在在 C 手上
 *   ② 约定没兑现：A 答应 B 某时做某事，但那个时间 A 在别处 ⇒ 没兑现
 *   ③ 因果传递：A 导致 B，B 导致 C ⇒ A 间接导致 C（两跳）
 *
 * **推断出来的边必须能回查**：
 *   derived: true
 *   via: [边 id, 边 id]       —— 凭什么推出来的
 *   rule: 'transfer' | 'broken-promise' | 'transitive'
 *   confidence: 0-1           —— 链越短越可信
 *
 * 绝不跟记录边混：查的时候能被 excludeDerived 过滤掉。
 */

/** 物的转移动词（谁给谁） */
const TRANSFER_VERB = /(给|送|递|交|借|还|卖|转给|交给|塞|退|捐|押给)/

/**
 * 从一条边里抽「转移三元组」：{from, to, what}
 *   「A 把 X 给了 B」→ from=A, to=B, what=X
 *   「A 给 B X」     → 同上
 *   「A 送 X 给 B」  → 同上
 * 抽不出返回 null。
 *
 * 2026-12-08 修：第一版把「给了米萨」的「了」也吃进人名（成了「了米萨」），
 * 而且「我送老王一盒饵料」认不出（动词后面直接跟人、没有「给」）。
 */
const NAME = '([\\u4e00-\\u9fa5A-Za-z]{2,12}?)'
// 2026-12-08 两条坑：
//   ① WHAT 必须**非贪婪**——贪婪版会把「鱼竿给了米萨」整个吃掉，后面就找不到「给了」
//   ② WHAT 不能排除空格——「200 贝」中间有空格，`[^\s]` 一律抽不出
const WHAT = '((?:(?![把给送递交借卖退塞还]了?)[^，。]){1,20}?)'
/** 去掉人名前后的助词 */
const trimName = (s) => String(s || '').replace(/^[了的地得给送递交借卖退还塞]|的$|了$/g, '').trim()

export function parseTransfer(edge) {
  // 2026-12-08：**必须分段匹配，不能把 cause 和 effect 拼起来**。
  // 拼起来后正则能跨过边界，把「把鱼竿」当人名、「米」「萨」拆开——实测就是这么错的。
  const segs = [edge?.cause, edge?.effect].map((s) => String(s || '').trim()).filter(Boolean)
  for (const text of segs) {
    if (!text || !TRANSFER_VERB.test(text)) continue
    // ① A 把 X 给(了) B —— 最明确，先试
    //    2026-12-08 修：原写法 `(?:给|送|…)给了?` 等于要求「给」+「给了」= 「给给了」，
    //    所以最标准的「A把X给了B」永远抽不出。改成动词表里直接含「给了」。
    //    B 段用 {2,12} 贪婪（要吃完整个名字，否则「老王」会被截成「老」）。
    let m = text.match(
      new RegExp(`${NAME}\\s*把\\s*${WHAT}\\s*(?:给了|给|送了|送|递给|递|交给|交|借给|借|卖给|卖|退给|退|还给|还|塞给|塞)\\s*([\\u4e00-\\u9fa5A-Za-z]{2,12})`),
    )
    if (m && trimName(m[1]) && trimName(m[3])) {
      return { from: trimName(m[1]), what: m[2].trim(), to: trimName(m[3]) }
    }
    // ② A 送 X 给 B
    m = text.match(new RegExp(`${NAME}\\s*(?:送|递|交|借|卖|退)\\s*${WHAT}\\s*(?:给|到)\\s*${NAME}`))
    if (m && trimName(m[1]) && trimName(m[3])) {
      return { from: trimName(m[1]), what: m[2].trim(), to: trimName(m[3]) }
    }
    // ③ A 送给 B X —— 动词后先人后物（人名限 2-6 字、不含「把」）
    m = text.match(/([\u4e00-\u9fa5A-Za-z]{2,6}?)\s*(?:送给|递给|交给|借给|卖给|退给)\s*([\u4e00-\u9fa5A-Za-z]{2,6}?)\s+(.+)$/)
    if (m) return { from: trimName(m[1]), to: trimName(m[2]), what: m[3].trim() }
    // ④ A 给 B（只说给了谁）—— 最后才试，两侧都得是干净短名
    m = text.match(/^([\u4e00-\u9fa5A-Za-z]{2,6}?)\s*(?:给|送给|递给|交给|借给)\s*([\u4e00-\u9fa5A-Za-z]{2,6})$/)
    if (m) return { from: trimName(m[1]), to: trimName(m[2]), what: '' }
  }
  return null
}

/**
 * 推断：物的转移链。
 * 找出「A→B 给 X」和「B→C 给 X」（同一个东西），推出「A→C 给 X」。
 *
 * @param {Array} edges 已有边（要带 id）
 * @returns {Array<{cause, effect, tags, derived, via, rule, confidence}>}
 */
export function deriveTransfers(edges) {
  const list = (Array.isArray(edges) ? edges : []).filter((e) => e && !e.derived && !e.invalidAt)
  const triples = []
  for (const e of list) {
    const t = parseTransfer(e)
    if (t && t.what) triples.push({ ...t, edge: e })
  }
  const out = []
  const seen = new Set()
  for (const a of triples) {
    for (const b of triples) {
      if (a === b) continue
      // a: from→a.to 给 what；b: a.to→b.to 给同一个 what
      if (a.to !== b.from) continue
      if (a.what !== b.what) continue
      if (a.from === b.to) continue // 自己给自己，跳过
      const key = `${a.from}=>${b.to}:${a.what}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        cause: `${a.from}把${a.what}给了${a.to}`,
        effect: `${b.to}手上现在有${a.what}`,
        tags: ['推断', '物转移', 'transfer'],
        derived: true,
        rule: 'transfer',
        via: [a.edge.id, b.edge.id].filter(Boolean),
        confidence: 0.8, // 两跳，可信度中上
      })
    }
  }
  return out
}

/** 承诺类动词 */
const PROMISE_VERB = /(答应|保证|一定会|说好|约好|承诺)/
/** 时间词（粗抽，够判「那个时间点」） */
const TIME_WORD = /(今天|明天|后天|周[一二三四五六日天]|下周|月底|上午|下午|晚上|\d{1,2}[点时]|\d{1,2}月\d{1,2}[日号])/

/**
 * 推断：约定没兑现。
 * 「A 答应 B 明天做 X」+「明天 A 在别处做 Y」⇒ 承诺可能没兑现（低可信度，标出来让人看）
 */
export function deriveBrokenPromises(edges) {
  const list = (Array.isArray(edges) ? edges : []).filter((e) => e && !e.derived && !e.invalidAt)
  const promises = []
  const events = []
  for (const e of list) {
    const text = `${e.cause || ''} ${e.effect || ''}`
    const t = text.match(TIME_WORD)
    if (!t) continue
    if (PROMISE_VERB.test(text)) promises.push({ edge: e, time: t[0], text })
    else events.push({ edge: e, time: t[0], text })
  }
  const out = []
  for (const p of promises) {
    for (const ev of events) {
      if (ev.time !== p.time) continue
      if (ev.edge.id === p.edge.id) continue
      // 同一时间点出现两件不同的事 → 可能是没兑现
      out.push({
        cause: `承诺：${String(p.edge.effect || p.edge.cause).slice(0, 40)}`,
        effect: `同期另有：${String(ev.edge.effect || ev.edge.cause).slice(0, 40)}（可能没兑现）`,
        tags: ['推断', '承诺', 'broken-promise'],
        derived: true,
        rule: 'broken-promise',
        via: [p.edge.id, ev.edge.id].filter(Boolean),
        confidence: 0.4, // 低，只是提示，不下结论
      })
    }
  }
  return out
}

/**
 * 推断：两跳因果传递。
 * A→B 且 B→C ⇒ A 间接→C（同节点文本完全相等才算，避免乱连）
 * 这是真因果网的骨架：能答「A 最后害了什么」。
 */
export function deriveTransitive(edges, { max = 200 } = {}) {
  const list = (Array.isArray(edges) ? edges : []).filter((e) => e && !e.derived && !e.invalidAt)
  const key = (s) => String(s || '').trim()
  // 建邻接：from → [边]
  const outMap = new Map()
  for (const e of list) {
    const f = key(e.cause)
    if (!f) continue
    if (!outMap.has(f)) outMap.set(f, [])
    outMap.get(f).push(e)
  }
  const out = []
  const seen = new Set()
  for (const e1 of list) {
    const mid = key(e1.effect)
    const next = outMap.get(mid) || []
    for (const e2 of next) {
      if (e2.id === e1.id) continue
      const a = key(e1.cause)
      const c = key(e2.effect)
      if (!a || !c || a === c) continue
      const k = `${a}=>${c}`
      if (seen.has(k)) continue
      // 已经直接连了就不推（直接边更可信）
      if (list.some((x) => key(x.cause) === a && key(x.effect) === c)) continue
      seen.add(k)
      out.push({
        cause: a,
        effect: c,
        tags: ['推断', '传递', 'transitive'],
        derived: true,
        rule: 'transitive',
        via: [e1.id, e2.id].filter(Boolean),
        confidence: 0.6,
      })
      if (out.length >= max) return out
    }
  }
  return out
}

/** 全跑一遍 */
export function deriveAll(edges, opts = {}) {
  const transfers = deriveTransfers(edges)
  const promises = deriveBrokenPromises(edges)
  const transitive = deriveTransitive(edges, opts)
  return {
    transfers,
    promises,
    transitive,
    all: [...transfers, ...promises, ...transitive],
    counts: { transfer: transfers.length, 'broken-promise': promises.length, transitive: transitive.length },
  }
}
