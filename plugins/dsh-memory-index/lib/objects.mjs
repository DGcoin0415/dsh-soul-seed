/**
 * objects.mjs —— 物表（2026-12-08）
 *
 * 解决「找一个东西：它什么时候、谁的、干什么用的」三路交汇：
 * 以前因果边、实体、事实槽位、事件联想表各写各的，同一个东西（电动车）互相认不出是同一件，
 * 取交集必然为空。这里给每个东西一个稳定 id，其余各处都挂这个 id。
 *
 * 数据：~/.dsh/memory-index/objects.jsonl（一行一个物）
 * 字段：{ id, name, aliases[], owner, since, usedFor[], at[], note, src }
 * 纯本地、纯规则，不调模型。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { judge } from '../../_shared/judge.mjs'

const INDEX_DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const FILE = path.join(INDEX_DIR, 'objects.jsonl')

function readAll() {
  try {
    return fs
      .readFileSync(FILE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}
function writeAll(rows) {
  fs.mkdirSync(INDEX_DIR, { recursive: true })
  const tmp = FILE + '.tmp'
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, FILE)
}

/** 名字 → 稳定 id：先看有没有同名/同别名，没有就按名字哈希生成。 */
export function objectId(name, aliases = []) {
  const all = [name, ...aliases].map((x) => String(x || '').trim()).filter(Boolean)
  const rows = readAll()
  for (const r of rows) {
    if (!r || !r.id) continue
    const names = [r.name, ...(r.aliases || [])].filter(Boolean)
    if (names.some((n) => all.includes(n))) return r.id
  }
  return 'o-' + crypto.createHash('sha1').update(all[0] || '').digest('hex').slice(0, 10)
}

/** 增/改一个物：已有就合并（别名并集、用途并集、属性并集），不覆盖别人填的归属。 */
export function upsertObject({ name, aliases = [], owner = '', since = '', usedFor = [], props = [], neverWith = [], note = '', src = '' } = {}) {
  const n = String(name || '').trim()
  if (!n) return { ok: false, error: 'name 不能为空' }
  const rows = readAll()
  const id = objectId(n, aliases)
  const i = rows.findIndex((r) => r && r.id === id)
  const mergeArr = (a, b) => [...new Set([...(a || []), ...(b || [])].filter(Boolean))]
  if (i < 0) {
    rows.push({
      id,
      name: n,
      aliases: mergeArr([], aliases),
      owner: String(owner || ''),
      since: String(since || ''),
      usedFor: mergeArr([], usedFor),
      props: mergeArr([], props),
      neverWith: mergeArr([], neverWith),
      at: [],
      note: String(note || ''),
      src: String(src || ''),
    })
    writeAll(rows)
    return { ok: true, action: 'add', id }
  }
  const cur = rows[i]
  cur.aliases = mergeArr(cur.aliases, aliases)
  cur.usedFor = mergeArr(cur.usedFor, usedFor)
  cur.props = mergeArr(cur.props, props)
  cur.neverWith = mergeArr(cur.neverWith, neverWith)
  if (owner && !cur.owner) cur.owner = String(owner)
  if (since && !cur.since) cur.since = String(since)
  if (note) cur.note = cur.note ? cur.note : String(note)
  writeAll(rows)
  return { ok: true, action: 'merge', id }
}

/** 记一次「这物出现在某事上」：at 里追加 {t, what}，同 (t,what) 不重复。 */
export function noteObjectEvent(idOrName, { t = '', what = '' } = {}) {
  const rows = readAll()
  const key = String(idOrName || '').trim()
  const i = rows.findIndex((r) => r && (r.id === key || r.name === key || (r.aliases || []).includes(key)))
  if (i < 0) return { ok: false, error: `物表里没有：${key}` }
  const cur = rows[i]
  cur.at = Array.isArray(cur.at) ? cur.at : []
  const exists = cur.at.some((x) => x.t === t && x.what === what)
  if (!exists && (t || what)) cur.at.push({ t, what })
  // 出现次数多了，自动把它当成常用物
  if (cur.at.length > 50) cur.at = cur.at.slice(-50)
  writeAll(rows)
  return { ok: true, id: cur.id, count: cur.at.length }
}

/** 单字别名的冲突词表：兜底用（2026-12-08 第一版，现在主要靠 props 排他）。
 *  「车」最容易误伤（车站/车费/车主…），实测不加限制会把电动车从 17 条误挂到 109 条。
 *  只留真正会误判的——「竿子」「灯下」这种其实就是在说它是，不能挡。 */
const SINGLE_CONFLICT = {
  车: [
    '车站', '车费', '车主', '车行', '车票', '车队', '车辆', '车厢', '车牌', '车流', '车道', '车程', '车祸', '车次', '车位', '车库', '车速', '车况',
    '打车', '买车', '卖车', '租车', '借车', '撞车', '出车', '叫车', '等车', '赶车',
  ],
  灯: ['灯光', '灯泡', '灯塔', '灯柱', '灯丝', '灯罩', '灯具', '路灯', '霓虹'],
}

/**
 * 属性排他判定（2026-12-08，master 定的三层法第一层）：
 *  ① props：只有它有这个属性 → 直接归它
 *  ② neverWith：这段文字里出现了它绝不可能有的属性 → 排除它
 *  ③ 都不确定 → 返回 'unknown'，交给调用方降级（语义对比）
 * 返回 { verdict: 'yes'|'no'|'unknown', via: 'prop:车筐'|'never:班次'|'' }
 */
export function propVerdict(objRow, text) {
  const t = String(text || '')
  if (!objRow || !t) return { verdict: 'unknown', via: '' }
  const props = (objRow.props || []).filter(Boolean)
  const never = (objRow.neverWith || []).filter(Boolean)
  const hitProp = props.find((p) => t.includes(p))
  if (hitProp) return { verdict: 'yes', via: 'prop:' + hitProp }
  const hitNever = never.find((p) => t.includes(p))
  if (hitNever) return { verdict: 'no', via: 'never:' + hitNever }
  return { verdict: 'unknown', via: '' }
}

/** 挖属性候选：去 `_shared/judge.mjs` 的 mineProps 了（2026-12-08）。
 *  原先这里和 judge.mjs 各有一份，逻辑还不一样（阈值 0.85 vs 0.34），迟早对不上。
 *  通用版支持按类别给语料，物表只是其中一种用法。 */

/** 反查：一段文字里出现了哪些物。
 *
 *  2026-12-08：**接统一内核**（`_shared/judge.mjs`）。
 *  原先是自己写四层 if，现在改成「每个物 = 一个类别」交给 judge 判——
 *  名字/别名 = props，独有属性 = props，「绝不可能有的」 = never，单字别名 = 单独的兜底位。
 *  好处：判定口径跟别处（边分类、交互分类）完全一致，改一处到处生效。
 *
 *  单字别名仍然走兜底（「车」会命中车站/车费/打车，得先挖掉冲突词），
 *  因为 judge 的 props 是裸 includes，不适合单字。
 */
export function objectsInText(text) {
  const t = String(text || '')
  if (!t) return []
  const rows = readAll()
  if (!rows.length) return []
  const byId = new Map(rows.filter((r) => r && r.id).map((r) => [r.id, r]))

  // 把物表转成类别表：props = 多字名字 + 多字别名 + 独有属性，never = neverWith
  // 2026-12-08：**先算「共享属性」**。像「没电」电动车会、充电宝也会，
  // 这种词不能当排他依据，否则「充电宝没电了」会顺带把电动车判上。
  // 做法：统计每个属性被几个物拥有，>1 的就从 props 里剔除（名字/别名不受影响）。
  const propOwner = new Map()
  for (const r of rows) {
    if (!r) continue
    for (const p of r.props || []) {
      if (!p) continue
      if (!propOwner.has(p)) propOwner.set(p, new Set())
      propOwner.get(p).add(r.id)
    }
  }
  const isShared = (p) => (propOwner.get(p)?.size || 0) > 1

  const cats = []
  for (const r of rows) {
    if (!r || !r.id) continue
    const names = [r.name, ...(r.aliases || [])]
      .map((n) => String(n || '').trim())
      .filter((n) => n.length >= 2)
    cats.push({
      id: r.id,
      name: r.name,
      props: [...new Set([...names, ...(r.props || []).filter((p) => p && !isShared(p))])],
      never: (r.neverWith || []).filter(Boolean),
    })
  }

  const hits = []
  const used = new Set()
  if (cats.length) {
    const res = judge(t, cats, { minScore: 1, tieGap: 0.8, allowMulti: true })
    if (res.ok) {
      // 2026-12-08：**名字整词 > 属性**。
      // 一句话里已经有物靠名字被点名了，别的物就不能靠「属性」蹭进来——
      // 「电动车没电了」点的是电动车，充电宝不该因为「没电」也被拉上；
      // 「充电宝没电了」反过来同理。只有当没有任何物被点名时，属性判定才生效。
      const named = []
      for (const id of res.candidates) {
        const r = byId.get(id)
        const cat = cats.find((c) => c.id === id)
        const scoreRow = (res.scores || []).find((s) => s.id === id)
        if (!r || !cat) continue
        const hitWord = scoreRow?.hits?.[0] || ''
        const isName = [r.name, ...(r.aliases || [])].includes(hitWord)
        if (isName) named.push({ r, hitWord })
      }
      const source = named.length ? named : null
      if (source) {
        for (const { r, hitWord } of source) {
          hits.push({ id: r.id, name: r.name, matched: hitWord, via: 'name', owner: r.owner, usedFor: r.usedFor || [] })
          used.add(r.id)
        }
      } else {
        for (const id of res.candidates) {
          const r = byId.get(id)
          const scoreRow = (res.scores || []).find((s) => s.id === id)
          if (!r) continue
          const hitWord = scoreRow?.hits?.[0] || ''
          hits.push({ id: r.id, name: r.name, matched: hitWord, via: 'prop', owner: r.owner, usedFor: r.usedFor || [] })
          used.add(r.id)
        }
      }
    }
  }

  // 兜底：单字别名（judge 不收单字 props）。已被 judge 判上的物不重复加。
  // 2026-12-08 master 点出来的问题：**单字别名要避让别人已经强占的位置**。
  // 「坐公交车不需要本」里，公共交通已靠「公交车」整词强占，「车」就不该再判给电动车。
  // 做法：把已被判上的物的名字/别名，从待判文本里挖掉，单字再匹配。
  let cleanedBase = t
  for (const r of rows) {
    if (!r || !r.id || !used.has(r.id)) continue
    const strong = [r.name, ...(r.aliases || [])]
      .map((n) => String(n || '').trim())
      .filter((n) => n.length >= 2)
    for (const w of strong) cleanedBase = cleanedBase.split(w).join('□')
  }

  for (const r of rows) {
    if (!r || !r.id || used.has(r.id)) continue
    const chars = [r.name, ...(r.aliases || [])]
      .map((n) => String(n || '').trim())
      .filter((n) => n.length === 1)
    for (const n of chars) {
      let cleaned = cleanedBase
      for (const w of SINGLE_CONFLICT[n] || []) cleaned = cleaned.split(w).join('□')
      if (cleaned.includes(n)) {
        hits.push({ id: r.id, name: r.name, matched: n, via: 'char', owner: r.owner, usedFor: r.usedFor || [] })
        break
      }
    }
  }
  return hits
}

/** 三路交汇：给一个物，返回 归属 / 用途 / 时间线 三路 + 交集提示。 */
export function locateObject(idOrName) {
  const rows = readAll()
  const key = String(idOrName || '').trim()
  const r = rows.find((x) => x && (x.id === key || x.name === key || (x.aliases || []).includes(key)))
  if (!r) return { ok: false, error: `物表里没有：${key}`, hint: '用 memory_objects action=add 先登记' }
  const at = (r.at || []).slice().sort((a, b) => String(a.t).localeCompare(String(b.t)))
  return {
    ok: true,
    id: r.id,
    name: r.name,
    aliases: r.aliases || [],
    who: r.owner || '（没记）',
    since: r.since || '（没记）',
    usedFor: r.usedFor || [],
    timeline: at.map((x) => `${x.t || '?'} ${x.what || ''}`.trim()),
    note: r.note || '',
  }
}

export function listObjects({ q = '', limit = 50 } = {}) {
  let rows = readAll()
  if (q) rows = rows.filter((r) => JSON.stringify(r).includes(String(q)))
  return rows.slice(0, limit)
}

export function objectStats() {
  const rows = readAll()
  const withOwner = rows.filter((r) => r.owner).length
  const withTime = rows.filter((r) => (r.at || []).length).length
  return { ok: true, total: rows.length, withOwner, withTimeline: withTime, file: FILE }
}
