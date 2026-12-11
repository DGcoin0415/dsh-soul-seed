/**
 * normalize.mjs —— 节点归一（2026-12-08）
 *
 * 为什么要有这个：因果网实测**最大连通块只有 22 个节点、96 个分量**，
 * 因为同一个事件被写成十几种样子：
 *   「平台压缩」「平台压缩压不动」「先走平台压缩（compact）」「走压缩」
 * 字面不同就接不上，图碎成一条条孤立边。
 *
 * 归一做法（纯规则，逐步加强，每步都能解释）：
 *   ① 去装饰：括号注释、反引号、标点、多余空格
 *   ② 去领字：「先/再/然后/接着/最后/也/还/就/才」这类连接词在开头
 *   ③ 去语气尾：「了/吧/呗/呢/啊/嘛」
 *   ④ 同义归并：常见同义说法映射到统一词（压制/压缩、翻身/重启 DSH…）
 *   ⑤ 抽主键：**保留最有信息量的部分**（若两串互相包含，取短的那个当键）
 *
 * 归一只用于**建图/找路径**，不改原边文本——原文永远留着，能回查。
 */

/** ① 去装饰 */
export function stripDecor(s) {
  return String(s || '')
    .replace(/`[^`]*`/g, (m) => m.replace(/`/g, '')) // 反引号去掉留内容
    .replace(/[（(][^）)]{0,30}[）)]/g, '') // 括号注释（多为补充说明）
    .replace(/[【\[][^】\]]{0,30}[】\]]/g, '')
    .replace(/[*_~#>]/g, '')
    .replace(/[，。、：:；;！!？?"'“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** ② 去领字 */
const LEAD = /^(?:先|再|然后|接着|之后|最后|随后|下一步|也要|还要|就要|才会|才能|于是|就|才|也|还|又)\s*/
/** ③ 去语气尾 */
const TAIL = /[了吧呗呢啊嘛呀哦哟\s]+$/

/** ④ 同义归并（左 → 右）。更狠一点：先换成等价说法，再清掉修饰。 */
const SYNONYM = [
  [/平台压缩|走压缩|压缩上下文|compact|压缩/g, '压缩'],
  [/翻身|重启\s*DSH|重启dsh|重载|跑\s*fanshen(?:\.ps1)?/gi, '翻身'],
  [/归档|裁剪|剔除归档|slim\.?archive|trim/gi, '归档'],
  [/工具组|tool-?gate|闲置组/gi, '工具组'],
  [/子代理|派生任务|sub-?agent/gi, '子代理'],
  [/交接|handoff|接班/gi, '交接'],
  [/推送|notify|告警/gi, '推送'],
  [/鱼世界|yuyu/gi, '鱼世界'],
  [/上下文满|上下文超线|上下文压力|上下文不够|上下文腾出|上下文或/gi, '上下文紧张'],
  [/费用超线|费用超|省钱链条/gi, '费用超线'],
]

/** ⑤ 修饰词：去掉不影响主键的动词/程度词，让「关闲置工具组」和「工具组闲置」归到一起 */
const MODIFIER = /^(?:先|再|就|才|会|要|去|走|跑|做|弄|搞|关掉?|打开?|重新|停用|启动|执行)|(?:了|吧|呗|呢|的|掉)$/g

/**
 * 归一一个节点文本。
 * @returns {{key: string, raw: string}}
 */
export function normalizeNode(raw) {
  let s = stripDecor(raw)
  s = s.replace(LEAD, '')
  s = s.replace(TAIL, '')
  // 同义替换：循环两次，处理「跑 fanshen.ps1 翻身」这种替换后残留的重复
  for (let i = 0; i < 2; i += 1) {
    for (const [re, to] of SYNONYM) {
      if (re.test(s)) s = s.replace(re, to)
    }
  }
  s = s.replace(LEAD, '').replace(TAIL, '').trim()
  // 折叠重复词（「翻身 翻身」→「翻身」）
  s = s.replace(/\s+/g, ' ')
  const parts = s.split(' ').filter(Boolean)
  const uniq = []
  for (const p of parts) if (!uniq.includes(p)) uniq.push(p)
  s = uniq.join(' ')
  // 去修饰词（只处理首尾，不动中间）
  s = s.replace(MODIFIER, '').trim()
  if (!s) s = stripDecor(raw)
  return { key: s, raw: String(raw || '') }
}

/**
 * 把一堆边重建成归一后的图。
 * @param {Array<{from,to,id,tags,...}>} edges
 * @returns {{adj: Map, nodes: Map, edges: Array}}
 */
export function buildNormalizedGraph(edges) {
  const adj = new Map()
  const nodes = new Map() // key → {key, raws:Set}
  const out = []
  const touch = (key, raw) => {
    if (!nodes.has(key)) nodes.set(key, { key, raws: new Set() })
    nodes.get(key).raws.add(raw)
  }
  for (const e of edges || []) {
    const a = normalizeNode(e.from)
    const b = normalizeNode(e.to)
    if (!a.key || !b.key || a.key === b.key) continue
    touch(a.key, a.raw)
    touch(b.key, b.raw)
    if (!adj.has(a.key)) adj.set(a.key, [])
    adj.get(a.key).push({ to: b.key, edge: e })
    out.push({ ...e, nFrom: a.key, nTo: b.key })
  }
  return { adj, nodes, edges: out }
}

/** 归一后体检：节点数、连通分量、最大块 */
export function graphStats(edges) {
  const { adj, nodes } = buildNormalizedGraph(edges)
  const parent = new Map()
  const find = (x) => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)
    while (parent.get(x) !== r) {
      const n = parent.get(x)
      parent.set(x, r)
      x = n
    }
    return r
  }
  for (const k of nodes.keys()) parent.set(k, k)
  for (const [from, list] of adj) {
    for (const { to } of list) {
      const a = find(from)
      const b = find(to)
      if (a !== b) parent.set(a, b)
    }
  }
  const comp = new Map()
  for (const k of nodes.keys()) {
    const r = find(k)
    comp.set(r, (comp.get(r) || 0) + 1)
  }
  const sizes = [...comp.values()].sort((a, b) => b - a)
  return {
    nodes: nodes.size,
    edges: edges?.length || 0,
    components: sizes.length,
    largest: sizes[0] || 0,
    multi: sizes.filter((s) => s > 2).length,
  }
}

/**
 * 归一后的最短路（双向，能顺推也能反查）。
 * @returns {Array<{key, edge, fwd}>|null}
 */
export function findPath(edges, fromQ, toQ, { maxHops = 6 } = {}) {
  const { adj, nodes } = buildNormalizedGraph(edges)
  const keys = [...nodes.keys()]
  const match = (q) => {
    const nq = normalizeNode(q).key
    const exact = keys.filter((k) => k === nq)
    if (exact.length) return exact
    return keys.filter((k) => k.includes(nq) || nq.includes(k))
  }
  const starts = match(fromQ)
  const ends = new Set(match(toQ))
  if (!starts.length || !ends.size) return { ok: false, reason: starts.length ? 'ends' : 'starts' }
  // 建双向
  const bi = new Map()
  for (const [from, list] of adj) {
    for (const { to, edge } of list) {
      if (!bi.has(from)) bi.set(from, [])
      bi.get(from).push({ to, edge, fwd: true })
      if (!bi.has(to)) bi.set(to, [])
      bi.get(to).push({ to: from, edge, fwd: false })
    }
  }
  let best = null
  for (const s of starts) {
    const prev = new Map([[s, null]])
    const q = [[s, 0]]
    while (q.length) {
      const [cur, d] = q.shift()
      if (d >= maxHops) continue
      for (const nx of bi.get(cur) || []) {
        if (prev.has(nx.to)) continue
        prev.set(nx.to, { from: cur, edge: nx.edge, fwd: nx.fwd })
        if (ends.has(nx.to)) {
          const path = []
          let at = nx.to
          while (prev.get(at)) {
            const p = prev.get(at)
            path.unshift({ key: at, edge: p.edge, fwd: p.fwd })
            at = p.from
          }
          path.unshift({ key: s, edge: null, fwd: true })
          if (!best || path.length < best.length) best = path
          break
        }
        q.push([nx.to, d + 1])
      }
    }
  }
  if (!best) return { ok: true, path: null }
  return { ok: true, path: best }
}
