/**
 * 身上带的东西（2026-12-20 补）：world_now 在店里不列「你的东西」，扔臭鱼时拿不到 throw-<id>。
 * 做法：从 world_now 文本里尽量抠「带在身上 / 手上的 / 你的东西 / 能吃的（自带）」这些段的条目 id；
 * 抠不到就返回空并把原因写回去（调用方据此判断「世界没给 id」，去记升级，别瞎猜 id）。
 * 纯函数，不读文件。
 */
const SEC_HEAD = /(带在身上的|身上的东西|你的东西|随身带的|能吃的（|能吃的\b)/

export function carriedItemsFromNow(nowText) {
  const t = String(nowText || '')
  if (!t) return { items: [], why: '空文本' }
  const items = []
  const seen = new Set()
  let inSec = false
  for (const rawLine of t.split('\n')) {
    const line = rawLine.trim()
    if (!line) { inSec = false; continue }
    // 段标题：一行里只有标题（带不带冒号都算）
    if (SEC_HEAD.test(line) && line.length <= 24) { inSec = true; continue }
    if (!inSec) continue
    // 条目形如「· 旧纸箱 scrap-box ×2 —— …」或「· 臭鱼 stale-fish」
    const m = line.match(/^[·•-]\s*(.+?)\s+([a-z][a-z0-9-]{2,})(?:\s*[×x]\s*(\d+))?/)
    if (!m) continue
    const id = m[2]
    if (seen.has(id)) continue
    seen.add(id)
    items.push({ id, name: m[1].trim(), count: m[3] ? Number(m[3]) : 1 })
  }
  if (!items.length) return { items: [], why: '这段 world_now 没列携带物（在店里常见）——拿不到 throw-<id> 的 id，该记升级让会话来补' }
  return { items, why: '' }
}

/** 找出要扔的那件（按名字/id 模糊匹配），给 throw-<id> 用。 */
export function findThrowTarget(items, hint) {
  const q = String(hint || '').trim()
  if (!q || !Array.isArray(items) || !items.length) return null
  const exact = items.find((x) => x.id === q || x.name === q)
  if (exact) return exact
  const part = items.find((x) => x.name.includes(q) || q.includes(x.name) || x.id.includes(q))
  return part || null
}
