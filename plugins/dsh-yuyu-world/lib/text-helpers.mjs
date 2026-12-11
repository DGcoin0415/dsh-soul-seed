// 纯小函数（2026-12-07 从 index.js 拆出）

function nowPageKey(args) {
  return String((args && args.page) || '1')
}

function normalizeSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) return []
  return rawSteps
    .map((s) => {
      if (!s || typeof s !== 'object') return null
      const tool = String(s.tool || '').trim()
      if (!tool) return null
      const args = s.args && typeof s.args === 'object' && !Array.isArray(s.args) ? s.args : {}
      return { tool, args }
    })
    .filter(Boolean)
}

function slugId(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export { nowPageKey, normalizeSteps, slugId }
