// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 今日工作量账（2026-12-09 加）
 *
 * 单独立一个文件，不放 wake.json —— 为什么：
 * wake.json 在同一拍里会被好几个地方各读一份、各存一份，后存的把先存的盖掉。
 * work-goal 就是这么被抹掉的（14:34–14:44 连撞十来次「已经在去…的路上」）。
 * 今天 16:39 又验到一次：状态里明明写着「在做：在海鲜排档打零工（17:34 下班）」，
 * mcp-call 记进去的 dayStats 被 wake-tick 那份旧副本盖回去 → 班数永远是 0。
 *
 * 所以计数落 day-stats.json，读写都走这里，谁都不用管 wake.json 有没有被人覆盖。
 *
 * master 定的目标：一天 6 单外卖 + 4 班零工。计数只认游戏自己写的话，数不出来的不猜。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 事件种类。 */
export const STAT_KINDS = {
  order: /接了一单外卖|接下[了着]?.{0,8}单|你接了这单|订单到手|接单成功/,
  // 2026-12-12 master 定：接了单就算一单——计数在 kind==='order' 那一支里同时加 order 和 delivered。
  // 送达回执不再单独算（不然一单数两次）。
  delivered: /$^/,
  // 2026-12-09 修：游戏**没有**「上班了」这种回执——真回执是状态里的
  // 「在做：在 X 打零工（09:31 下班；处理了 0 件活…）」。所以这里两种都认。
  workStart: /上班了|上工了|开始上班|开始打零工|在做：[^\n]*打零工（[^\n）]*下班/,
  workEnd: /下班了|收工了|班次结束|打零工.{0,20}拿到/,
  fishCatch: /钓上|上鱼了|钓到.{0,6}(条|尾)/,
}

/** 这条文本属于哪类事件；认不出返回 null。 */
export function statKindOf(text) {
  const t = String(text || '')
  if (!t) return null
  // 送达优先：「送到了」里也可能带「接」字，先判送达
  if (STAT_KINDS.delivered.test(t)) return 'delivered'
  if (STAT_KINDS.order.test(t)) return 'order'
  if (STAT_KINDS.workEnd.test(t)) return 'workEnd'
  if (STAT_KINDS.workStart.test(t)) return 'workStart'
  if (STAT_KINDS.fishCatch.test(t)) return 'fishCatch'
  return null
}

export function statsFile(yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(yuyuDir, 'day-stats.json')
}

/** 今天的篮子（跨天清零）。dayKey 传北京日期 YYYY-MM-DD。 */
export function loadStats(dayKey, yuyuDir) {
  const day = String(dayKey || '')
  let db = null
  try { db = JSON.parse(fs.readFileSync(statsFile(yuyuDir), 'utf8')) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/day-stats.mjs", e) }
  if (!db || db.day !== day) return { day, order: 0, delivered: 0, work: 0, fish: 0, seen: [], workOpen: false }
  return {
    day,
    order: Number(db.order || 0),
    delivered: Number(db.delivered || 0),
    work: Number(db.work || 0),
    fish: Number(db.fish || 0),
    seen: Array.isArray(db.seen) ? db.seen : [],
    workOpen: db.workOpen === true,
  }
}

function saveStats(st, yuyuDir) {
  try {
    const f = statsFile(yuyuDir)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify(st), 'utf8')
    // 2026-12-12 master 定（两套计数必须同步）：闸读的是 wake.dayStats，这里只写 day-stats.json，
    // 两边一对不上闸就拿着旧数字拦人（那天 6/6 已满，闸还认为 4/6，把 work 拦了三次）。
    // 所以在这个唯一写入口顺手把 wake.dayStats 也刷成同一份。
    try {
      const wakePath = path.join(yuyuDir, 'wake.json')
      if (fs.existsSync(wakePath)) {
        const wk = JSON.parse(fs.readFileSync(wakePath, 'utf8'))
        wk.dayStats = { day: st.day, order: st.order, delivered: st.delivered, work: st.work, fish: st.fish, seen: [] }
        fs.writeFileSync(wakePath, JSON.stringify(wk, null, 2))
      }
    } catch {}
    return true
  } catch {
    return false
  }
}

/**
 * 记一条事件。同一条不重复加；返回命中的种类（没命中返回 null）。
 * 上班那条按「哪家店 + 几点下班」认同一班——工作期间每拉一次状态都有这一行，
 * 「处理了 N 件活」的 N 会变，整句当签名就每次都算新的一班。
 */
export function applyEventToStats(dayKey, text, yuyuDir) {
  const kind = statKindOf(text)
  if (!kind) return null
  const st = loadStats(dayKey, yuyuDir)
  let sig
  if (kind === 'workStart') {
    const place = (String(text || '').match(/在做：在\s*([^\n（(]+?)\s*打零工/) || [])[1] || ''
    const off = (String(text || '').match(/打零工（(\d{1,2}:\d{2})\s*下班/) || [])[1] || ''
    sig = place ? `workStart|${place}|${off}` : `workStart|${String(text || '').replace(/\s+/g, ' ').slice(0, 80)}`
  } else {
    sig = `${kind}|${String(text || '').replace(/\s+/g, ' ').slice(0, 120)}`
  }
  if (st.seen.includes(sig)) return null
  st.seen.push(sig)
  if (st.seen.length > 400) st.seen = st.seen.slice(-400)

  // 2026-12-12 master 定：接了单就算一单——order 和 delivered 一起加，送达不再另算。
  if (kind === 'order') { st.order += 1; st.delivered += 1 }
  else if (kind === 'delivered') { /* 送达不单独算，已在接单时记过 */ }
  else if (kind === 'workStart') { st.work += 1; st.workOpen = true }
  else if (kind === 'workEnd') {
    // 开始没通知、只有下班那条时补一班；开始记过了就不再加
    if (!st.workOpen) st.work += 1
    st.workOpen = false
  } else if (kind === 'fishCatch') st.fish += 1

  saveStats(st, yuyuDir)
  return kind
}

/** 今天还剩多少：外卖满 6 单、零工满 4 班。 */
export function remaining(dayKey, yuyuDir) {
  const st = loadStats(dayKey, yuyuDir)
  return {
    orderLeft: Math.max(0, 6 - st.order),
    workLeft: Math.max(0, 4 - st.work),
    order: st.order,
    delivered: st.delivered,
    work: st.work,
    fish: st.fish,
  }
}

export default { STAT_KINDS, statKindOf, statsFile, loadStats, applyEventToStats, remaining }
