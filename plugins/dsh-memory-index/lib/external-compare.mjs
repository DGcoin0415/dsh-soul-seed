/**
 * 外部对照（2026-12-05 master 定：周日 03:00 跟夜间管道一起排队跑）
 *
 * 干一件轻活：按几个固定关键词去 GitHub 搜同类方案（压缩/记忆检索/DSH 插件），
 * 把「名字 + 星数 + 一句描述」写进优化库的「外部对照」一节，第二天等人/模型过一遍：
 * 跟插件一览和实现比，差距再落成条目交给 iterate。
 *
 * 纯 HTTP，不调模型；失败静默，不影响夜间管道其它步骤。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SEARCH = 'https://api.github.com/search/repositories'
const QUERIES = [
  { q: 'dsh-plugin in:name', tag: 'DSH 插件' },
  { q: 'deepseek-harness in:description', tag: 'DSH 相关' },
  { q: 'context compaction plugin in:description', tag: '上下文压缩' },
  { q: 'memory retrieval plugin in:description', tag: '记忆检索' },
]

/** 本地 GitHub token（有就用，没就匿名；匿名搜索 10 次/分钟，容易 403）。 */
function readGithubToken() {
  try {
    const f = path.join(os.homedir(), '.dsh', 'im', 'shared', '凭据', 'github-token.txt')
    const t = fs.readFileSync(f, 'utf8').trim()
    if (t) return t
  } catch { /* 没文件就匿名 */ }
  return String(process.env.GITHUB_TOKEN || '').trim()
}

async function ghSearch(q, token = '') {
  const url = `${SEARCH}?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=3`
  const headers = { 'User-Agent': 'misa-external-watch', Accept: 'application/vnd.github+json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return (Array.isArray(data?.items) ? data.items : []).map((r) => ({
    name: String(r.full_name || ''),
    stars: Number(r.stargazers_count) || 0,
    desc: String(r.description || '').slice(0, 120),
    url: String(r.html_url || ''),
  }))
}

/**
 * @param {{outFile:string, ledgerFile:string, now?:number}} p
 * @returns {Promise<{ok:boolean, found:number, error?:string}>}
 */
export async function runExternalCompare({ outFile = '', ledgerFile = '', now = Date.now() } = {}) {
  const found = []
  const seen = new Set()
  const errors = []
  const token = readGithubToken()
  for (const { q, tag } of QUERIES) {
    try {
      for (const r of await ghSearch(q, token)) {
        if (!r.name || seen.has(r.name)) continue
        seen.add(r.name)
        found.push({ ...r, tag })
      }
    } catch (e) {
      errors.push(`${tag}：${e?.message || e}`)
    }
    if (found.length >= 12) break
    await new Promise((r) => setTimeout(r, 1200)) // 匿名搜索限速，留点间隔
  }
  if (!found.length) return { ok: false, found: 0, error: errors.join('；') || '没搜到' }

  // 记流水（只追加）
  if (ledgerFile) {
    try {
      fs.mkdirSync(path.dirname(ledgerFile), { recursive: true })
      fs.appendFileSync(ledgerFile, JSON.stringify({ at: now, found }) + '\n', 'utf8')
    } catch { /* 流水写不进去不影响 */ }
  }

  // 写进优化库的「外部对照」一节
  if (outFile) {
    try {
      const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
      const lines = [
        '',
        `## 外部对照（${day} 周日自动扫）`,
        '> 自动搜的候选，待对照：跟 `插件一览.md` 和实现比一遍，差距再落成条目。',
        '',
      ]
      for (const r of found) lines.push(`- ${r.name} ★${r.stars}（${r.tag}）—— ${r.desc || '（没写描述）'}`)
      if (errors.length) lines.push(`- （有 ${errors.length} 个查询失败：${errors.join('；')}）`)
      lines.push('')
      fs.mkdirSync(path.dirname(outFile), { recursive: true })
      fs.appendFileSync(outFile, lines.join('\n'), 'utf8')
    } catch (e) {
      return { ok: false, found: found.length, error: `写优化库失败：${e?.message || e}` }
    }
  }
  return { ok: true, found: found.length }
}

/**
 * 给 master 推一条（走 dsh-notify 收件箱，和 jit 告警同一条路）。
 * @param {{found:number, outboxDir:string}} p
 */
export function pushCompareNotice({ found, outboxDir, now = Date.now() }) {
  try {
    fs.mkdirSync(outboxDir, { recursive: true })
    fs.writeFileSync(path.join(outboxDir, `external-compare-${now}.json`), JSON.stringify({
      text: `【外部对照】周日自动扫到 ${found} 个同类方案，已写进优化库「外部对照」一节，待过一遍。`,
      source: 'memory-index:external-compare',
      session: '',
    }), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 默认路径（跟夜间管道同目录）。 */
export function externalComparePaths() {
  const home = os.homedir()
  return {
    outFile: path.join(home, '.dsh', 'im', 'shared', '优化库-鱼世界.md'),
    ledgerFile: path.join(home, '.dsh', 'memory-index', 'external-watch.jsonl'),
    outboxDir: path.join(home, '.dsh', 'im', '.notify-outbox'),
  }
}
