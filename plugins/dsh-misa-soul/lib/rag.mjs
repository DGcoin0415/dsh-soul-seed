// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 模糊回忆：把长对话原文切块、向量化、存本地索引，按语义检索。
// 精确的东西（人设、规矩、账本）仍在文本树里，这条只管「想不起在哪提过」。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// 2026-12-11 接线（借 dsh-forget-me-not 的衰减 + dsh-auto-memory 的信任态）：
// 召回打分不再是「越像就越前」，还要看这条够不够牢、可不可信。
import { keyOf as memKeyOf, strengthOf, trustOf, reinforce, scoreFactor, audit as memAudit } from './mem-state.mjs'

// 向量化：智谱优先（便宜、有额度），dashscope 兜底，本地 Ollama 再兜一层；RAG_EMBED 可改顺序
const PROVIDERS = {
  zhipu: {
    url: 'https://open.bigmodel.cn/api/paas/v4/embeddings',
    model: 'embedding-3',
    keyName: 'zhipu',
    env: 'ZHIPU_KEY',
  },
  dashscope: {
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
    model: 'text-embedding-v3',
    keyName: 'dashscope',
    env: 'DASHSCOPE_API_KEY',
  },
  local: {
    url: 'http://127.0.0.1:11434/v1/embeddings',
    model: 'bge-m3',
    keyName: 'local',
    env: '',
  },
}
const PREF = (process.env.RAG_EMBED || 'local').trim().toLowerCase()
const EMBED_MODEL = (PROVIDERS[PREF] || PROVIDERS.zhipu).model
let usedProvider = PREF
const CHUNK_CHARS = 600
const OVERLAP = 80
// 混检权重：向量管"意思像"，关键词管"字面上有"，合起来比单走向量稳
const W_VEC = 0.7
const W_KW = Number(process.env.RAG_W || 0.3)

export function soulDir() {
  const custom = process.env.DSH_SOUL_DIR
  return custom && custom.trim() ? path.resolve(custom.trim()) : path.join(os.homedir(), '.dsh', 'im')
}
export const longDir = () => {
  const base = path.join(soulDir(), 'shared')
  const leaves = path.join(base, '落叶')
  const legacy = path.join(base, '长文')
  if (fs.existsSync(leaves)) return leaves
  if (fs.existsSync(legacy)) return legacy
  return leaves
}
// 2026-12-07 两套向量合一：rag 的块向量并进 memory-index/vector-index.json 的 soul 段，
// 和 memory_search 共用一份库、一套 bge-m3（1024 维）。旧 shared/向量 已整份迁走。
export const indexDir = () => process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const storeFile = () => path.join(indexDir(), 'vector-index.json')
const legacyBin = () => path.join(soulDir(), 'shared', '向量', 'index.bin')
const legacyMeta = () => path.join(soulDir(), 'shared', '向量', 'index.meta.json')

function readKey(keyName) {
  if (keyName === 'local') return 'ollama' // 本机 Ollama 不校验 key，给个占位
  const candidates = [path.join(os.homedir(), '.bili-ai', 'image-keys.json')]
  for (const f of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (j[keyName]) return j[keyName]
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/rag.mjs", e) }
  }
  const p = PROVIDERS[keyName]
  return (p && process.env[p.env]) || ''
}

async function embed(texts) {
  // 一家挂了自动换下一家，全挂了才报错
  const list = [PREF, ...Object.keys(PROVIDERS).filter((k) => k !== PREF)]
  let lastErr = null
  for (const name of list) {
    const p = PROVIDERS[name]
    if (!p) continue
    const key = readKey(p.keyName)
    if (!key) continue
    try {
      const r = await fetch(p.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: p.model, input: texts, encoding_format: 'float' }),
      })
      if (!r.ok) throw new Error(`${name} ${r.status}: ${(await r.text()).slice(0, 160)}`)
      const j = await r.json()
      if (!Array.isArray(j.data) || !j.data.length) throw new Error(name + ' 返回空 data')
      usedProvider = name
      return j.data.map((d) => d.embedding)
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr || new Error('没有可用的 embedding key（image-keys.json 里要有 zhipu 或 dashscope）')
}

/** 把一段长文切成块。 */
export function chunkText(text, size = CHUNK_CHARS, overlap = OVERLAP) {
  const clean = String(text).replace(/\r/g, '').trim()
  const out = []
  let i = 0
  while (i < clean.length) {
    out.push(clean.slice(i, i + size))
    if (i + size >= clean.length) break
    i += size - overlap
  }
  return out.filter((c) => c.trim().length > 40)
}

/** 从一段原文里抠出它覆盖的时间段和说话人，挂到块上，检索时能拿来过滤和提权。 */
function metaOf(chunk) {
  const dates = new Set()
  const who = new Set()
  for (const line of chunk.split('\n')) {
    const m = line.match(/^-\s*\[(\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\]\s*([^：:]{1,12})[：:]/)
    if (m) {
      dates.add(m[1])
      who.add(m[3].trim())
    }
  }
  return { dates: [...dates], who: [...who] }
}

/** 关键词切分：中文按二元组，英文按词。用于混检的字面命中打分。 */
function tokens(s) {
  const text = String(s).toLowerCase()
  const out = new Set()
  for (const w of text.match(/[a-z0-9_./-]{2,}/g) || []) out.add(w)
  const han = text.replace(/[^\u4e00-\u9fa5]+/g, '')
  for (let i = 0; i < han.length - 1; i++) out.add(han.slice(i, i + 2))
  return out
}

// 块向量跟着 memory-index 的库走：soul 段里存 chunks/scales/q（base64 int8），不再单独开 bin 文件。

/** 把 soul 段（int8 量化，每块一个缩放系数）还原成 float 向量。 */
function dequantSoul(soul) {
  const dim = Number(soul.dim) || 1024
  const qbuf = Buffer.from(String(soul.q || ''), 'base64')
  const scales = Array.isArray(soul.scales) ? soul.scales : []
  const n = Math.min(soul.chunks.length, Math.floor(qbuf.length / dim))
  const chunks = soul.chunks.slice(0, n).map((c, i) => {
    const scale = Number(scales[i]) || 0
    const v = new Array(dim)
    const off = i * dim
    for (let k = 0; k < dim; k++) v[k] = qbuf.readInt8(off + k) * scale
    return { ...c, v }
  })
  return { version: 3, model: soul.model || EMBED_MODEL, dim, chunks, builtAt: soul.builtAt }
}

/** 迁移前的老库（index.bin + index.meta.json），只在没找到新库时兜底读一次。 */
function readLegacyBin(binPath, metaPath) {
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  const dim = Number(meta.dim) || 1024
  const buf = fs.readFileSync(binPath)
  const quant = Number(meta.version) >= 3 && meta.quant === 'i8'
  if (quant) {
    const n = Math.min(meta.chunks.length, Math.floor(buf.length / (dim + 4)))
    const chunks = meta.chunks.slice(0, n).map((c, i) => {
      const scale = buf.readFloatLE(i * 4) || 0
      const v = new Array(dim)
      const off = n * 4 + i * dim
      for (let k = 0; k < dim; k++) v[k] = buf.readInt8(off + k) * scale
      return { ...c, v }
    })
    return { version: 3, model: meta.model || EMBED_MODEL, dim, chunks }
  }
  const total = Math.floor(buf.length / 4)
  const n = Math.min(meta.chunks.length, Math.floor(total / dim))
  const flat = new Float32Array(buf.buffer, buf.byteOffset, n * dim)
  const chunks = meta.chunks.slice(0, n).map((c, i) => ({
    ...c,
    v: Array.from(flat.subarray(i * dim, (i + 1) * dim)),
  }))
  return { version: 2, model: meta.model || EMBED_MODEL, dim, chunks }
}

export function loadIndex() {
  // 新：memory-index/vector-index.json 的 soul 段，跟 memory_search 的 items 同一份库
  //   chunks 只有块信息；scales[i] 是第 i 块的缩放系数；q 是所有块的 int8 向量拼起来再 base64
  try {
    const store = JSON.parse(fs.readFileSync(storeFile(), 'utf8'))
    if (store && store.soul && Array.isArray(store.soul.chunks)) return dequantSoul(store.soul)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/rag.mjs", e) }
  // 兜底：迁移前的老库还在就直接读
  try {
    if (fs.existsSync(legacyBin()) && fs.existsSync(legacyMeta())) {
      return readLegacyBin(legacyBin(), legacyMeta())
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/rag.mjs", e) }
  return { version: 1, model: EMBED_MODEL, chunks: [] }
}

export function saveIndex(idx) {
  fs.mkdirSync(indexDir(), { recursive: true })
  const dim = Number(idx.dim) || idx.chunks[0]?.v?.length || 1024
  const n = idx.chunks.length
  // v3：每块算一个 maxAbs，缩到 int8（-127..127），重建时乘回来。
  const qbuf = Buffer.alloc(n * dim)
  const scales = new Array(n)
  const chunks = idx.chunks.map((c, i) => {
    const v = c.v || []
    let maxAbs = 0
    for (let k = 0; k < dim; k++) {
      const x = Math.abs(Number(v[k]) || 0)
      if (x > maxAbs) maxAbs = x
    }
    const scale = maxAbs > 0 ? maxAbs / 127 : 0
    scales[i] = scale
    for (let k = 0; k < dim; k++) {
      const q = scale ? Math.max(-127, Math.min(127, Math.round((Number(v[k]) || 0) / scale))) : 0
      qbuf.writeInt8(q, i * dim + k)
    }
    const { v: _drop, ...rest } = c
    return rest
  })
  // 写之前重新读一遍最新文件：别把 memory_search 的 items（或刚写进去的东西）冲掉
  let store = { model: '', dim: 0, at: null, items: [] }
  try {
    store = JSON.parse(fs.readFileSync(storeFile(), 'utf8'))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-misa-soul/lib/rag.mjs", e) }
  store.soul = {
    version: 3,
    quant: 'i8',
    model: idx.model || EMBED_MODEL,
    dim,
    builtAt: idx.builtAt || new Date().toISOString(),
    at: new Date().toISOString(),
    chunks,
    scales,
    q: qbuf.toString('base64'),
  }
  const tmp = storeFile() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(store), 'utf8')
  // Windows 上目标文件偶尔被别的进程占着，rename 会 EPERM；重试几次，不行就复制覆盖
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(tmp, storeFile())
      return
    } catch {
      try {
        fs.copyFileSync(tmp, storeFile())
        fs.unlinkSync(tmp)
        return
      } catch {
        const until = Date.now() + 200
        while (Date.now() < until) {}
      }
    }
  }
  throw new Error(`写不进向量库：${storeFile()}`)
}

/**
 * 把 shared/长文 下所有 .md 建进索引（已建过的按内容哈希跳过）。
 * 只留最近 N 天：默认 90，用 SOUL_RAG_DAYS 调；更早的块直接不进索引，也不会留在里面。
 */
export async function buildIndex({ log = () => {} } = {}) {
  fs.mkdirSync(longDir(), { recursive: true })
  const keepDays = Number(process.env.SOUL_RAG_DAYS || 90)
  const cutoff = Date.now() - keepDays * 86400000
  const fileDay = (name) => {
    const m = /(\d{4})-(\d{2})-(\d{2})/.exec(name)
    return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00`) : Infinity
  }
  // 落叶 + 12 小时分页：分页才是完整记录，光建落叶会漏掉最近的对话
  const pagesDir = path.join(soulDir(), 'shared', '全量', '页')
  const sources = []
  for (const f of fs.readdirSync(longDir()).filter((f) => f.endsWith('.md'))) {
    if (fileDay(f) < cutoff) continue
    sources.push({ name: f, full: path.join(longDir(), f) })
  }
  if (fs.existsSync(pagesDir)) {
    for (const f of fs.readdirSync(pagesDir).filter((f) => /^\d{4}-\d{2}-\d{2}-(AM|PM)\.md$/.test(f))) {
      if (fileDay(f) < cutoff) continue
      sources.push({ name: `页/${f}`, full: path.join(pagesDir, f) })
    }
  }
  // 原话库：每回合原样存的对话，检索时一起进候选
  const originDir = path.join(soulDir(), 'shared', '原话')
  if (fs.existsSync(originDir)) {
    for (const f of fs.readdirSync(originDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))) {
      if (fileDay(f) < cutoff) continue
      sources.push({ name: `原话/${f}`, full: path.join(originDir, f) })
    }
  }
  const loaded = loadIndex()
  // provider 变了（维度不同），旧向量全作废，整份重建，不能新旧掺着算
  const stale = loaded.model && loaded.model !== EMBED_MODEL
  if (stale) log(`索引是 ${loaded.model} 建的，现在是 ${EMBED_MODEL}，整份重建`)
  // 过期的块直接剪掉，不然索引只涨不减
  const kept = stale ? [] : loaded.chunks.filter((c) => fileDay(String(c.file || '')) >= cutoff)
  const idx = { ...loaded, chunks: kept }
  if (kept.length !== loaded.chunks.length) log(`剪掉过期块 ${loaded.chunks.length - kept.length} 个（保留 ${keepDays} 天）`)
  const known = new Set(idx.chunks.map((c) => c.id))
  const fresh = []
  for (const src of sources) {
    const text = fs.readFileSync(src.full, 'utf8')
    chunkText(text).forEach((chunk, n) => {
      const id = `${src.name}#${n}`
      if (!known.has(id)) fresh.push({ id, file: src.name, text: chunk, ...metaOf(chunk) })
    })
  }
  log(`待入库 ${fresh.length} 块（已有 ${idx.chunks.length}）`)
  for (let i = 0; i < fresh.length; i += 10) {
    const batch = fresh.slice(i, i + 10)
    const vectors = await embed(batch.map((b) => b.text))
    batch.forEach((b, k) => idx.chunks.push({ ...b, v: vectors[k] }))
    log(`已入库 ${Math.min(i + 10, fresh.length)}/${fresh.length}`)
  }
  idx.builtAt = new Date().toISOString()
  saveIndex(idx)
  return { total: idx.chunks.length, added: fresh.length }
}

// 问法扩展：同一个事实，换个问法也得捞得着
export const QUERY_EXPAND = new Map([
  ['全名', ['名字', '叫', '称呼', '姓名']],
  ['名字', ['全名', '叫', '称呼']],
  ['多大', ['岁', '年龄', '年纪']],
  ['年龄', ['岁', '多大', '年纪']],
  ['生日', ['月', '日', '过生', '出生']],
  ['住哪', ['住', '区', '地址', '合租']],
  ['做什么', ['工作', '职业', '上班', '客服']],
  ['欠', ['还', '欠着', '剩', '记着']],
  ['答应', ['说好', '约定', '算一个']],
  ['矛盾', ['对不上', '前后', '改口', '说过']],
  ['对不上', ['矛盾', '前后', '改口']],
  ['分页', ['page-archive', '翻转页', '定时页']],
  ['工具分组', ['tool_gate', 'tool-groups']],
])

// 这类问法要把散落的几处拼起来，召回给多一点
export const NEEDS_MORE = /矛盾|对不上|前后|改口|理一下|整理|汇总|都有哪些|几件|哪些事|回忆|跟进|后来|进展/

export function expandTokens(tokens) {
  const out = new Set(tokens)
  for (const tk of tokens) {
    const extra = QUERY_EXPAND.get(tk)
    if (extra) for (const e of extra) out.add(e)
  }
  return out
}

/** 按整句做术语映射：多字词（工具分组）不会被二元组切出来，得单独对原文匹配。 */
export function expandQuery(query, tokenSet) {
  const out = expandTokens(tokenSet)
  const q = String(query)
  for (const [k, vs] of QUERY_EXPAND) if (q.includes(k)) for (const v of vs) out.add(v)
  return out
}

const dot = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i]
  return s
}

/**
 * 得分校准（2026-12-10 master 定，借检索评测的 Pure-F-Cal 思路）：
 * vec 是余弦（0~1），kw 是 idf 加权命中分（0~几），量纲不同，直接 0.7/0.3 相加
 * 会偏向量或偏字面。各自在本查询的候选里 min-max 归一到 0~1，再融合。
 * 同时保留 scoreRaw（未校准的原始融合分），QPP 门控和重排触发要用它判断「绝对水平」。
 */
export function calibrate(rows) {
  const mm = (arr) => {
    let lo = Infinity
    let hi = -Infinity
    for (const x of arr) {
      if (x < lo) lo = x
      if (x > hi) hi = x
    }
    if (!Number.isFinite(lo) || hi - lo < 1e-9) return () => 0
    return (x) => (x - lo) / (hi - lo)
  }
  const fnV = mm(rows.map((r) => r.vec))
  const fnK = mm(rows.map((r) => r.kw))
  for (const r of rows) {
    const vn = fnV(r.vec)
    const kn = fnK(r.kw)
    r.vecN = Number(vn.toFixed(4))
    r.kwN = Number(kn.toFixed(4))
    r.scoreRaw = Number(r.score)
    r.score = Number((vn * W_VEC + kn * W_KW).toFixed(4))
  }
  return rows
}

/**
 * QPP 门控（2026-12-10 master 定）：查得没底的时候别硬返回几条凑数。
 * 判据用原始分：top1 的向量余弦低、字面也几乎不命中、前几名又挤在一起没区分度，
 * 就判定「查不到」，返回空 hits，让上层直接说查不到——治硬编。
 */
// 阈值按实测分布定（2026-12-10）：bge-m3 上真相关 top1 余弦最低 0.56，完全无关 0.38~0.42；
// 保守取值只拦「明显没底」（北京景点 0.385 这种），宁漏不误杀。
const QPP_MIN_VEC = Number(process.env.RAG_QPP_MIN || 0.48)
const QPP_MIN_KW = Number(process.env.RAG_QPP_KW || 0.20)
export function qppGate(scored) {
  const top1 = scored[0]
  if (!top1) return { pass: false }
  const top3 = scored[Math.min(2, scored.length - 1)]
  const vec = Number(top1.vec) || 0
  const kw = Number(top1.kw) || 0
  const gap = (Number(top1.score) || 0) - (Number(top3?.score) || 0)
  if (vec >= QPP_MIN_VEC) return { pass: true }
  if (kw >= QPP_MIN_KW) return { pass: true }
  if (gap >= 0.05) return { pass: true }
  return { pass: false, vec, kw, gap: Number(gap.toFixed(3)) }
}

/**
 * 预算打包（2026-12-10 master 定）：按条数和字数硬预算挑证据，
 * 同文件相近片段去重（同 file + 前 80 字相同算重复），超长跳过给后面短的让位。
 */
export function packHits(hits, { maxItems = 8, maxChars = 2400 } = {}) {
  const out = []
  const seen = new Set()
  let used = 0
  for (const h of hits) {
    if (out.length >= maxItems) break
    const text = String(h.text || '')
    const key = `${h.file}|${text.slice(0, 80)}`
    if (seen.has(key)) continue
    if (out.length > 0 && used + text.length > maxChars) continue
    seen.add(key)
    out.push(h)
    used += text.length
  }
  return { hits: out, used, budget: maxChars }
}

/**
 * 本地重排（2026-12-10 master 定：智谱 rerank 余额不足，改接本地）：
 * 用本机 ollama 的 qwen2.5:1.5b 当小裁判，逐条给 0-10 相关度分。
 * 串行打分（批量格式不稳、容易漏项），只给低分灰色区的候选打分，最多 8 条。
 * 本机不可用就返回 null，上层再退智谱或直接不重排。
 */
const OLLAMA_BASE = process.env.RAG_OLLAMA || 'http://127.0.0.1:11434'
const OLLAMA_RERANK_MODEL = process.env.RAG_RERANK_MODEL || 'qwen2.5:1.5b'
async function scoreOne(query, text) {
  const prompt =
    '判断下面段落和问题的相关度，只回一个 0-10 的整数，不要解释。\n' +
    '分档：0=完全无关；2=只沾一个无关的词；5=部分相关但不是这件事；8=直接讲这件事；10=完全命中。\n' +
    '问题：' +
    query +
    '\n段落：' +
    String(text).slice(0, 300)
  const r = await fetch(OLLAMA_BASE + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      model: OLLAMA_RERANK_MODEL,
      stream: false,
      options: { temperature: 0, num_predict: 8 },
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  if (!r.ok) throw new Error('ollama ' + r.status)
  const j = await r.json()
  const m = /(?:^|[^0-9])(10|[0-9])(?:[^0-9]|$)/.exec(String(j.message?.content || ''))
  if (!m) throw new Error('分数解析失败')
  return Number(m[1]) / 10
}
async function localRerank(query, candidates) {
  if (!candidates.length) return null
  try {
    const out = []
    for (const c of candidates) {
      let s = null
      try {
        s = await scoreOne(query, c.text)
      } catch {
        s = null
      }
      out.push({ ...c, score: s === null ? Number(c.score) : Number(s.toFixed(3)), reranked: s !== null })
    }
    // 一条都没打上分 = 本机不可用，交给上层兜底
    if (!out.some((x) => x.reranked)) return null
    out.sort((a, b) => b.score - a.score)
    return out
  } catch {
    return null
  }
}

/** 低分兜底用的重排：只在检索明显没底的时候调一次智谱 rerank。 */
async function tryRerank(query, candidates) {  const key = readKey('zhipu')
  if (!key || !candidates.length) return null
  try {
    const r = await fetch('https://open.bigmodel.cn/api/paas/v4/rerank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'rerank',
        query,
        documents: candidates.map((c) => String(c.text).slice(0, 300)),
        top_n: Math.min(8, candidates.length),
      }),
    })
    if (!r.ok) return null
    const j = await r.json()
    const rows = Array.isArray(j.results) ? j.results : []
    if (!rows.length) return null
    return rows.map((x) => ({ ...candidates[x.index], score: Number(Number(x.relevance_score).toFixed(3)), reranked: true }))
  } catch {
    return null
  }
}

/** 语义检索（混检：向量 + 关键词）。HYBRID=0 时退回纯向量，方便对比。 */
async function recallInner(query, topK = 5) {
  const idx = loadIndex()
  if (!idx.chunks.length) return { hits: [], note: '索引是空的，先跑一次 rag-index' }
  // 索引是按哪个模型建的就得用哪个查：换了 provider、维度不同，混着算全是错数
  if (idx.model && idx.model !== EMBED_MODEL) {
    return { hits: [], note: `索引是 ${idx.model} 建的，现在是 ${EMBED_MODEL}，先跑一次 rag-index 重建` }
  }
  const [qv] = await embed([query])
  const qtBase = tokens(query)
  const qt = expandQuery(query, qtBase)
  const hybrid = process.env.HYBRID !== '0'

  // idf：稀有的词比通用词重要得多；没有这一步，长块会被自己的长度稀释
  const df = new Map()
  const chunkToks = idx.chunks.map((c) => tokens(c.text))
  for (const set of chunkToks) for (const tk of set) df.set(tk, (df.get(tk) || 0) + 1)
  const N = idx.chunks.length || 1
  const idf = (tk) => Math.log(1 + N / (1 + (df.get(tk) || 0)))
  const wantMore = NEEDS_MORE.test(String(query))
  const kWant = wantMore ? Math.max(topK, 12) : topK
  const scored = idx.chunks.map((c, ci) => {
    const vec = dot(qv, c.v)
    let kw = 0
    if (hybrid && qt.size) {
      const ct = chunkToks[ci] || tokens(c.text)
      let hit = 0
      for (const t of qt) if (ct.has(t)) hit += idf(t) * (/^[a-z0-9_.-]{4,}$/.test(t) ? 2 : 1)
      kw = hit / Math.sqrt(Math.max(1, ct.size)) / Math.sqrt(Math.max(1, qtBase.size))
    }
    return { ...c, vec: Number(vec.toFixed(3)), kw: Number(kw.toFixed(3)), score: hybrid ? vec * W_VEC + kw * W_KW : vec }
  })
  if (hybrid) calibrate(scored)
  scored.sort((a, b) => b.score - a.score)
  // 2026-12-11 接线：信任 + 强度
  //   ① disputed / superseded 的片段直接踢出候选（跟 dsh-auto-memory 一个口径：有争议的不外流）
  //   ② verified 的略微提前，candidate 的略微靠后
  //   ③ 强度低的降权（很久没被想起的东西，别抢新事的位）
  // 开关 MEM_TRUST=0 可整体关掉，回到纯相似度排序。
  const trustOn = process.env.MEM_TRUST !== '0'
  if (trustOn) {
    const kept = []
    for (const s of scored) {
      const k = memKeyOf(s.file, s.text)
      const trust = trustOf(k)
      const st = strengthOf(k)
      const f = scoreFactor(trust, st)
      if (f === 0) continue // 有争议 / 已作废：不注入
      s.trust = trust
      s.strength = Number(st.toFixed(3))
      s.score = Number((Number(s.score) * f).toFixed(4))
      kept.push(s)
    }
    scored.length = 0
    scored.push(...kept)
    scored.sort((a, b) => b.score - a.score)
  }
  // 低分兜底：top1 分低、前三又几乎没区分度，说明这次检索没底，才调一次重排；
  // 平常不调，省延迟也省重排的钱。用 scoreRaw（未校准的原始融合分）判断绝对水平。
  const top1 = scored[0]
  const top3 = scored[Math.min(2, scored.length - 1)]
  const top1Raw = Number(top1?.scoreRaw ?? top1?.score ?? 0)
  const top3Raw = Number(top3?.scoreRaw ?? top3?.score ?? 0)
  if (hybrid && top1 && top1Raw < 0.45 && top1Raw - top3Raw < 0.02) {
    // 先本地小裁判（免费、快），本机不可用再退智谱（余额不足时会失败，等于不重排）
    const rr =
      (process.env.RAG_RERANK === 'zhipu' ? null : await localRerank(query, scored.slice(0, 8))) ||
      await tryRerank(query, scored.slice(0, 20))
    // 重排后也过一道门：本地小裁判最高分都不到 0.5，说明候选没一个对得上，别硬答。
    if (rr && rr.length) {
      if (rr[0].reranked && Number(rr[0].score) < 0.5) {
        return {
          hits: [],
          note: `重排后仍没对得上的（top ${Number(rr[0].score).toFixed(2)}）——这次没查到，别硬答`,
        }
      }
      const reranked = rr.slice(0, kWant).map(({ text, file, score, dates, who, vec, kw }) => ({
        text,
        file,
        score,
        vec: vec || 0,
        kw: kw || 0,
        dates: dates || [],
        who: who || [],
      }))
      return {
        hits: packHits(reranked, { maxItems: kWant }).hits,
        note: '低分触发重排',
      }
    }
  }
  // 稀有词直查：只出现一两处的词（tool_gate、page-archive 这类），问题里提了就基本是正解，
  // 向量分往往被长块稀释挤不上去，所以直接在 hybrid 模式下把它们顶到前三位。
  if (hybrid) {
    const rareToks = [...qt].filter((tk) => {
      const d = df.get(tk) || 0
      return d > 0 && d <= 2 && tk.length >= 4
    })
    if (rareToks.length) {
      const top = scored.slice(0, kWant)
      const found = []
      for (let ci = 0; ci < chunkToks.length; ci++) {
        const set = chunkToks[ci]
        const matched = rareToks.filter((tk) => set.has(tk))
        if (!matched.length) continue
        const c = idx.chunks[ci]
        if (!c) continue
        const best = Math.max(...matched.map((tk) => idf(tk)))
        found.push({ ...c, vec: 0, kw: 0, score: Number(best.toFixed(3)), rare: matched.slice(0, 3) })
      }
      found.sort((a, b) => b.score - a.score)
      for (const f of found.slice(0, 2)) {
        if (top.some((s) => s.id === f.id)) continue
        top.splice(Math.min(2, top.length), 0, f)
      }
      if (found.length) {
        const rareHits = top.slice(0, kWant).map(({ text, file, score, vec, kw, dates, who, rare }) => ({
          text, file, score: Number(Number(score).toFixed(3)), vec, kw,
          dates: dates || [], who: who || [], rare: rare || [],
        }))
        return {
          hits: packHits(rareHits, { maxItems: kWant }).hits,
          note: '含稀有词直查：' + rareToks.slice(0, 4).join('、'),
        }
      }
    }
  }
  // QPP 门控：查得没底就直说查不到，别硬返回几条凑数（治编造）。
  // 用原始分判断：向量余弦低、字面也没命中、前几名挤一起没区分度 → 判定没底。
  if (hybrid) {
    const gate = qppGate(scored)
    if (!gate.pass) {
      return {
        hits: [],
        note: `检索没把握（QPP 门控：向量 ${(gate.vec ?? 0).toFixed(2)}、字面 ${(gate.kw ?? 0).toFixed(2)}）——这次没查到对得上的，别硬答`,
      }
    }
  }
  return {
    hits: packHits(scored.slice(0, kWant), { maxItems: kWant }).hits,
  }
}

/**
 * 对外入口（2026-12-11）：检索完统一做「强化 + 审计」。
 * 被召回的片段 access_count +1、last_access 刷新（半天内重复不算，防刷分）；
 * 每次召回往 mem-audit.jsonl 记一行，后面查「为什么这次没注进来」有据可依。
 */
export async function recall(query, topK = 5, opts = {}) {
  const r = await recallInner(query, topK, opts)
  try {
    const hits = r?.hits || []
    if (process.env.MEM_TRUST !== '0') {
      for (const h of hits) reinforce(memKeyOf(h.file, h.text))
    }
    memAudit({
      q: String(query || '').slice(0, 60),
      hits: hits.length,
      note: r?.note || '',
      files: [...new Set(hits.map((h) => h.file).filter(Boolean))].slice(0, 4),
    })
  } catch {
    /* 强化/审计失败不影响检索结果 */
  }
  return r
}

