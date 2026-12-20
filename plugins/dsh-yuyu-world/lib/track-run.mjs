// 轨道执行器（2026-12-12 master 定）：每拍取第一个没做的步骤 → 校验 → 发命令 → 标记。
// 不做盲重试；一步发出去 90 秒没回执就标 done（当它过了），避免卡死。
import { PATHS, validatePaths } from './paths.mjs'

/** 把文字步骤补成可执行命令。 */
export function stepToCommand(step, fill = {}) {
  if (!step) return null
  const text = String(step.text || '')
  if (step.action === 'go' || /^(去|到|回|前往)/.test(text)) {
    const place = fill.place || step.place || ''
    if (!place) return null
    return { tool: 'world_go', args: { place } }
  }
  if (step.action === 'do' || step.id) {
    const id = step.id || fill.id || ''
    if (!id || /^<.+>$/.test(id)) return null
    return { tool: 'world_do', args: { id } }
  }
  return null
}

/** 取下一步；没有可执行命令就返回原因（不硬发）。 */
export function nextTrackCommand(track, fill = {}) {
  const list = Array.isArray(track) ? track : []
  // 2026-12-13 修：预排写进来的步骤可能只有文字、没有 id/place（比如「在海鲜排档打零工」）。
  // 以前碰到这种就整条轨道卡死（一直报「第 1 步没有可执行命令」），后面全排不出去。
  // 现在：没命令可拼就标 failed 跳过，接着看下一步。
  for (const step of list) {
    // 2026-12-13 master 定（C）：标 handoff 的步骤已转交会话，轨道不再重复取它。
    if (!step || step.state === 'done' || step.state === 'failed' || step.state === 'handoff') continue
    const cmd = stepToCommand(step, fill)
    if (!cmd) { step.state = 'failed'; step.failWhy = '没有可执行命令（缺 id/place）'; continue }
    return { ok: true, step, cmd }
  }
  return { ok: false, why: '轨道做完了' }
}

// 2026-12-13 master 定（C 方案）：低风险动作插件自己发；接单、花钱、跑远路只提醒会话。
// 判据只看「这一步做什么」，不看谁排的——睡觉/洗澡/吃饭/充电/回家/家里小动作，发错也伤不到；
// 打工接活、卖东西、钓鱼、菜园、点单、逛摊这些会花钱、跑远路或占额度，一律交给会话定。
export const AUTO_OK = new Set([
  'sleep', 'bedtime', 'bath', 'eat-out', 'charge', 'home',
  'clean', 'stretch', 'bin',
])

/** 这一步能不能插件自己发（true=自己发，false=只提醒会话）。 */
export function isAutoOk(cmd) {
  if (!cmd) return false
  const a = cmd.args || {}
  if (cmd.tool === 'world_go') return String(a.place || '') === 'home'
  const id = String(a.id || '')
  if (!id) return false
  if (AUTO_OK.has(id)) return true
  if (/^read-/.test(id)) return true
  if (/^eat-dish-/.test(id)) return true
  return false
}

/** 发出去后标 doing + 记时间。 */
export function markSent(track, i, now = Date.now()) {
  for (const s of Array.isArray(track) ? track : []) {
    if (s && s.i === i) { s.state = 'doing'; s.sentAt = now }
  }
  return track
}

/** 超时没回执就当过了（默认 90 秒），并推下一步。 */
export function tickDone(track, now = Date.now(), waitMs = 90e3) {
  const list = Array.isArray(track) ? track : []
  const cur = list.find((s) => s && s.state === 'doing')
  if (cur && now - Number(cur.sentAt || 0) > waitMs) {
    cur.state = 'done'
    return { moved: true, step: cur }
  }
  return { moved: false }
}

/** 校验轨道（路径库 + 轨道步合法性）。 */
export function validateTrack(track) {
  const bad = []
  const p = validatePaths(PATHS)
  if (!p.ok) bad.push(...p.bad)
  for (const s of Array.isArray(track) ? track : []) {
    if (!s || !['go', 'do', 'auto'].includes(s.action || 'auto')) bad.push(`第 ${s.i} 步动作类型不认识`)
  }
  return { ok: bad.length === 0, bad }
}
