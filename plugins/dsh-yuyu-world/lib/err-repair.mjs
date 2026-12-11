/**
 * 出错当场修（2026-12-11 master 定）
 *
 * master 原话：「不是换下一件事，是要看哪里出问题了，当场修」。
 * 世界报错时，先把这条错能直接改掉的部分改掉，别傻重试、也别一错就换活。
 */

/**
 * 世界回 E_UNKNOWN 时会附「你是不是想找：街角咖啡 cafe-corner、…」，
 * 把这些候选 id 抠出来，直接改成候选重发。
 * 只认 slug（a-z0-9-），不把中文名当 id。
 */
export function parseUnknownCandidates(msg) {
  const s = String(msg || '')
  if (!/E_UNKNOWN/.test(s)) return []
  const tail = s.split('你是不是想找：')[1] || ''
  if (!tail) return []
  const out = []
  for (const part of tail.split(/[、,，;；\s]+/)) {
    const id = String(part || '').trim()
    if (/^[a-z][a-z0-9-]{2,}$/.test(id) && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * 2026-12-11 master 定（治「修到别处去」）：候选只是「名字有点像」，不能拿第一个就用。
 * 只有跟原 id 真的像（一方包含另一方、或前缀重合 ≥4 位）才认；不像就返回 ''，让人去问。
 */
export function pickRepairCandidate(requested, cands) {
  const req = String(requested || '').toLowerCase().replace(/[^a-z0-9-]/g, '')
  if (!req || !Array.isArray(cands) || !cands.length) return ''
  let best = ''
  let bestScore = 0
  for (const c of cands) {
    const cand = String(c || '').toLowerCase().replace(/[^a-z0-9-]/g, '')
    if (!cand) continue
    let score = 0
    if (cand === req) score = 99
    else if (cand.includes(req) || req.includes(cand)) score = 50
    else {
      let i = 0
      while (i < req.length && i < cand.length && req[i] === cand[i]) i++
      score = i >= 4 ? i : 0
    }
    if (score > bestScore) { bestScore = score; best = c }
  }
  return bestScore > 0 ? best : ''
}

/** 世界说「已经都放在…了 / 已经是…了」= 这步本来就做完了，按成功收。 */
export function isAlreadyDone(msg) {
  const s = String(msg || '')
  // 2026-12-11 master 定：班活处理完再发，世界会说「班上现在没有要处理的活」——这步本来就做完了，别当失败重试。
  if (/班上现在没有要处理的活|没有要处理的活/.test(s)) return true
  return /已经都(放在|在|是)/.test(s)
}

/** 一条错误属于哪类，决定怎么当场修。 */
export function classifyError(msg) {
  const s = String(msg || '')
  if (!s) return 'unknown'
  if (/已经都(放在|在|是)/.test(s)) return 'already-done'
  if (/E_UNKNOWN/.test(s)) return 'bad-id'
  if (/E_QUOTA/.test(s)) return 'quota'
  if (/E_RULE/.test(s)) return 'rule'
  if (/E_FORMAT/.test(s)) return 'format'
  if (/超时/.test(s)) return 'timeout'
  return 'unknown'
}
