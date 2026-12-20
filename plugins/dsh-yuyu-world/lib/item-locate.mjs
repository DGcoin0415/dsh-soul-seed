// 物品在哪（2026-12-12 master 定，治「把冰箱里的当成身上的」）
// world_now 里同一样东西可能同时出现在「你的东西/身上带着」「冰箱」「储物柜」，
// 全文 .test() 会把冰箱里的算成身上的。这里按段落切开再判。

export function sectionOf(text, name) {
  const t = String(text || '')
  const marks = [
    ['fridge', /冰箱[（(][^）)]*[）)]?\s*[：:]|冰箱[：:]/],
    ['cabinet', /储物柜[（(][^）)]*[）)]?\s*[：:]|储物柜[：:]/],
    ['body', /身上带着[：:]/],
    ['items', /你的东西[：:]/],
  ]
  const hits = []
  for (const [key, re] of marks) {
    const m = t.match(re)
    if (m && typeof m.index === 'number') hits.push({ key, at: m.index })
  }
  hits.sort((a, b) => a.at - b.at)
  const idx = hits.findIndex((h) => h.key === name)
  if (idx < 0) return ''
  const start = hits[idx].at
  const end = idx + 1 < hits.length ? hits[idx + 1].at : t.length
  return t.slice(start, end)
}

/** 返回 'body' | 'fridge' | 'cabinet' | 'items' | null */
export function locateItem(text, idOrName) {
  const k = String(idOrName || '')
  if (!k) return null
  const hit = (sec) => sec && (sec.includes(k) || new RegExp(`${escapeRe(k)}\\b`).test(sec))
  for (const name of ['body', 'fridge', 'cabinet', 'items']) {
    const sec = sectionOf(text, name)
    if (hit(sec)) return name
  }
  return null
}

export const WHERE_TEXT = { body: '身上', fridge: '冰箱', cabinet: '储物柜', items: '家里的东西' }

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
