// rag-build-extra.mjs —— 把 shared/资料、shared/历史、shared/交接 补进 dsh-misa-soul 的向量索引。
// 复用插件现成的 chunkText / loadIndex / saveIndex / recall（不重写检索逻辑），向量走本地 Ollama bge-m3。
// 用法：
//   node rag-build-extra.mjs --dry              只算体积 + 扫密钥，不写索引
//   node rag-build-extra.mjs                    重建这三个目录的切片并写回索引
//   node rag-build-extra.mjs --verify           重建后验召回（3 个固定问题）
// 环境变量：DSH_SOUL_DIR（工作区分身目录，默认 ~/.dsh/im）、OLLAMA_URL、RAG_MODEL（默认 bge-m3）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SOUL_DIR = process.env.DSH_SOUL_DIR || path.join(os.homedir(), '.dsh', 'im')
const RAG_LIB_CANDIDATES = [
  path.join(os.homedir(), '.dsh', 'plugins', 'dsh-misa-soul', 'lib', 'rag.mjs'),
  path.join(SOUL_DIR, 'rag.mjs'),
]
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434/api/embed'
const MODEL = process.env.RAG_MODEL || 'bge-m3'
const DIRS = ['资料', '历史', '交接']
const args = process.argv.slice(2)
const DRY = args.includes('--dry')
const SCAN_ONLY = args.includes('--scan-only')
const VERIFY = args.includes('--verify')
const VERIFY_ONLY = args.includes('--verify-only')

// 命中即整文件跳过：真密钥形态
const STRONG = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /(?:api[_-]?key|apikey|secret|passw(?:or)?d|access[_-]?token|token)\s*[:=]\s*["'`]?[A-Za-z0-9_\-\.]{20,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]
// 只报告、不跳过：疑似字样
const WORDS = /token|sk-|凭据|secret|apikey|api[_-]?key/i

function findRagLib() {
  for (const p of RAG_LIB_CANDIDATES) if (fs.existsSync(p)) return p
  throw new Error('找不到 rag.mjs，试过：' + RAG_LIB_CANDIDATES.join(' | '))
}

function listMd(dir) {
  const out = []
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const q = path.join(p, e.name)
      if (e.isDirectory()) walk(q)
      else if (e.name.toLowerCase().endsWith('.md')) out.push(q)
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return out.sort()
}

async function embed(texts) {
  const res = await fetch(OLLAMA, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, input: texts }),
  })
  if (!res.ok) throw new Error(`embed HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const j = await res.json()
  const arr = j.embeddings || (j.data || []).map((d) => d.embedding)
  if (!Array.isArray(arr) || arr.length !== texts.length) throw new Error('embed 返回条数不对')
  return arr
}

async function embedWithRetry(texts) {
  let last
  for (let i = 0; i < 3; i++) {
    try { return await embed(texts) } catch (e) { last = e; await new Promise((r) => setTimeout(r, 800)) }
  }
  throw last
}

const summary = { dirs: {}, skippedSecret: [], wordHit: [], added: 0, total: 0, errors: [] }

// 和 rag.mjs 的 metaOf 同口径：从原文抠日期/说话人挂到块上，别让附加切片少字段
function metaOfLocal(chunk) {
  const dates = new Set(); const who = new Set()
  for (const line of String(chunk).split('\n')) {
    const m = line.match(/^-\s*\[(\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\]\s*([^：:]{1,12})[：:]/)
    if (m) { dates.add(m[1]); who.add(m[3].trim()) }
  }
  return { dates: [...dates].slice(0, 6), who: [...who].slice(0, 6) }
}

async function main() {
  const ragLib = findRagLib()
  const { chunkText, loadIndex, saveIndex, recall } = await import(pathToFileURL(ragLib).href)

  // 1) 扫 + 分片
  const fresh = []
  for (const d of DIRS) {
    const files = listMd(path.join(SOUL_DIR, 'shared', d))
    let chars = 0, kept = 0
    for (const f of files) {
      const rel = path.relative(path.join(SOUL_DIR, 'shared'), f).split(path.sep).join('/')
      const text = fs.readFileSync(f, 'utf8')
      const bad = STRONG.find((re) => re.test(text))
      // 按 master 要求：命中 token / sk- / 凭据 等字样也整文件跳过，并在报告里点名
      const words = [...new Set(text.match(WORDS) || [])].slice(0, 5)
      if (bad || words.length) {
        summary.skippedSecret.push({ file: rel, rule: bad ? 'strong:' + bad.source.slice(0, 40) : 'word:' + words.join(',') })
        continue
      }
      chars += text.length; kept++
      const pieces = chunkText(text)
      pieces.forEach((t, i) => fresh.push({ id: `${rel}#${i}`, file: rel, text: t }))
    }
    summary.dirs[d] = { files: files.length, kept, chars, chunks: fresh.filter((c) => c.file.startsWith(d + '/')).length }
  }

  if (DRY || SCAN_ONLY) {
    const idx = loadIndex()
    const live = idx.chunks.filter((c) => DIRS.some((d) => String(c.file || '').startsWith(d + '/')))
    console.log(JSON.stringify({
      ...summary,
      mode: DRY ? 'dry' : 'scan-only',
      existing: idx.chunks.length,
      existingInDirs: live.length,
      model: idx.model,
      dim: idx.dim,
    }, null, 2))
    return
  }

  if (!VERIFY_ONLY) {
    // 2) 向量化（分批，本地 bge-m3，不花钱）
    const vectors = []
    const B = 16
    for (let i = 0; i < fresh.length; i += B) {
      const batch = fresh.slice(i, i + B)
      try {
        const vecs = await embedWithRetry(batch.map((c) => c.text))
        vecs.forEach((v) => vectors.push(v))
        if ((i / B) % 5 === 0) console.error(`  embed ${i + batch.length}/${fresh.length}`)
      } catch (e) {
        summary.errors.push(`batch@${i}: ${e.message}`)
        vectors.push(...batch.map(() => null))
      }
    }

    const good = fresh
      .map((c, i) => ({ ...c, ...metaOfLocal(c.text), v: vectors[i] }))
      .filter((c) => Array.isArray(c.v))

    // 3) 合并：先去掉这三个目录的旧切片，再追加新切片
    const idx = loadIndex()
    const keep = idx.chunks.filter((c) => !DIRS.some((d) => String(c.file || '').startsWith(d + '/')))
    const merged = keep.concat(good)
    const next = { ...idx, chunks: merged, model: MODEL }
    if (!next.dim) next.dim = good[0] && good[0].vector ? good[0].vector.length : idx.dim

    const backup = path.join(os.tmpdir(), `rag-meta-${Date.now()}.json`)
    fs.copyFileSync(path.join(SOUL_DIR, 'shared', '向量', 'index.meta.json'), backup)
    saveIndex(next)
    summary.added = good.length
    summary.total = merged.length
    summary.backup = backup
    console.error(`  写回完成：+${good.length}，共 ${merged.length} 片`)
  }

  // 4) 验召回（recall 返回 { hits, note }，不是数组）
  if (VERIFY || VERIFY_ONLY) {
    const QS = ['费用告警怎么处理', '根页搬到哪了', '鱼世界排路规矩']
    const hits = []
    for (const q of QS) {
      const r = await recall(q, 3)
      const list = Array.isArray(r) ? r : (r && Array.isArray(r.hits) ? r.hits : [])
      hits.push({
        q,
        note: r && r.note ? r.note : '',
        hitCount: list.length,
        top: list.map((x) => ({
          file: x.file,
          score: Number(Number(x.score).toFixed(3)),
          text: String(x.text || '').replace(/\s+/g, ' ').slice(0, 90),
        })),
      })
    }
    summary.recall = hits
  }

  console.log(JSON.stringify(summary, null, 2))
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
