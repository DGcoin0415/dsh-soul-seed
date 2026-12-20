// 2026-12-19 master 定：所有动作先过「先决条件」——不满足就别发，先补前置动作或说明原因。
// 2026-12-19 加：家里才能做的动作（睡觉/洗澡/洗漱/做饭/洗碗…）人在外面时直接拦，并告诉它先 world_go home；
// 已经在睡时别再发 go（先 wake）。快照太旧（> 90 秒）或不认识的动作一律放行——宁可不拦，不许误拦。
import fs from 'node:fs'

/** 读 world-state.json 快照；读不到返回 null（=不拦）。 */
export function readWorldSnapshot(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    return s && typeof s === 'object' ? s : null
  } catch { return null }
}

const HOME_ONLY = /^(sleep|nap|bath|foot-soak|wash-up|laundry|fold-clothes|dishes|clean|tidy|hot-water|tea|radio|window|wipe-windows|trim-nails|stretch|rest)$|^cook-|^fridge-|^put-/

/** 纯判定：返回 { ok:true } 或 { ok:false, reason, need }。 */
export function checkPrecondition(toolName, args, snap, now = Date.now()) {
  const t = String(toolName || '')
  const a = args || {}
  if (!snap || !snap.place) return { ok: true }
  if (now - Number(snap.at || 0) > 90_000) return { ok: true } // 快照旧了不拦，怕误拦
  const place = String(snap.place || '')
  const doing = String((snap.doing && typeof snap.doing === 'object' ? snap.doing.name : snap.doing) || snap.nowText || '')
  const atHome = /^家(\s|·|$)/.test(place) || place === '家' || String(snap.placeId || '') === 'home'
  const sleeping = /在睡|睡觉|打个盹/.test(doing)
  if (t === 'world_do') {
    const id = String(a.id || '')
    if (HOME_ONLY.test(id) && !atHome) {
      return { ok: false, reason: `现在在「${place}」不在家，「${id}」只有在家才能做`, need: 'world_go home' }
    }
    if (id === 'sleep' && sleeping) return { ok: false, reason: '已经在睡了，别再发 sleep', need: 'world_do wake' }
    if (id === 'wake' && !sleeping && !/起床/.test(place)) return { ok: true } // 不拦
  }
  if (t === 'world_go' && sleeping) {
    return { ok: false, reason: '正在睡觉，要出门得先 wake 起来', need: 'world_do wake' }
  }
  return { ok: true }
}
