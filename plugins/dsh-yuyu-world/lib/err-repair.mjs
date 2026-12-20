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
 * 2026-12-15 master 定（「不要用猜的」）：世界给候选只当线索，**一律不自动挑、不重发**。
 * 候选要让人拿 world_find / world_now 核对，或直接问 master；这里永远返回 ''。
 * 保留导出只为兼容调用方，别再加「像不像」的打分。
 */
export function pickRepairCandidate(requested, cands) {
  return ''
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
