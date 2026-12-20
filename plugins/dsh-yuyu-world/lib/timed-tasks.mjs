// 到点表（2026-12-12 master 定）：任何一件事的结束时刻都写进来，到点统一叫一拍。
// 不是预排——每读到一次「（HH:MM 结束）」或回执里的时刻就 add 一条，触发完 markDone 删掉。
// 存 wake.timedTasks，重启不丢。

function hm(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}
function today(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3)
  return d.toISOString().slice(0, 10)
}
function toMin(s) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
function nowMin(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

/** 加一条到点；同一时刻同内容去重。 */
export function addTimedTask(w, at, what, now = Date.now()) {
  if (!w || !/^\d{1,2}:\d{2}$/.test(String(at || ''))) return false
  const list = Array.isArray(w.timedTasks) ? w.timedTasks : []
  const day = today(now)
  if (list.some((t) => t && t.day === day && t.at === at && t.what === what && !t.done)) return false
  list.push({ day, at, what: String(what || '').slice(0, 40), done: false, atMs: now })
  w.timedTasks = list.slice(-40)
  return true
}

/** 到点的（时刻已过，或就在这一分钟），返回未处理的。 */
export function dueTimedTasks(w, now = Date.now()) {
  const list = Array.isArray(w && w.timedTasks) ? w.timedTasks : []
  const day = today(now)
  const cur = nowMin(now)
  return list.filter((t) => {
    if (!t || t.done || t.day !== day) return false
    const at = toMin(t.at)
    return at != null && cur >= at
  })
}

/** 标成已处理（触发过就不再叫）。 */
export function markTimedDone(w, task) {
  if (!w || !task) return
  const list = Array.isArray(w.timedTasks) ? w.timedTasks : []
  for (const t of list) {
    if (t && t.day === task.day && t.at === task.at && t.what === task.what) t.done = true
  }
  w.timedTasks = list.filter((t) => !t.done || Date.now() - Number(t.atMs || 0) < 6 * 3600e3)
}

export { hm, today }
