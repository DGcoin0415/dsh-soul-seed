/**
 * embed.mjs —— 本地嵌入（2026-12-04 接 bge-m3，master 定）
 * 走本机 Ollama 的 /api/embeddings，模型默认 bge-m3，不出网、不花钱。
 * 失败/超时一律返回 null，调用方退回关键词，不许把检索搞挂。
 */
const OLLAMA = process.env.DSH_OLLAMA_URL || 'http://127.0.0.1:11434'
export const EMBED_MODEL = process.env.DSH_EMBED_MODEL || 'bge-m3'
const TIMEOUT_MS = 8000

async function embedOne(text) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(`${OLLAMA}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, prompt: String(text || '').slice(0, 4000) }),
      signal: ctl.signal,
    })
    if (!r.ok) return null
    const j = await r.json()
    return Array.isArray(j.embedding) && j.embedding.length ? j.embedding : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 批量嵌入；任意一条失败返回 null（调用方整批退回关键词）。 */
export async function embedBatch(texts) {
  const out = []
  for (const t of texts) {
    const v = await embedOne(t)
    if (!v) return null
    out.push(v)
  }
  return out
}

/** 单条嵌入。 */
export async function embedText(text) {
  return embedOne(text)
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** 探活：Ollama 在不在、模型有没有。 */
export async function embedAlive() {
  const v = await embedOne('ping')
  return Boolean(v)
}
