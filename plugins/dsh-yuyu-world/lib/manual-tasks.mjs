/**
 * 鱼世界 · 手动派活队列（2026-12-09 master 定）
 *
 * 用途：突发的小事（如「去便利店买份报纸」）不能靠会话一条条盯——会话发一次，
 * 插件排进队列，到点自己 world_go + world_do，做完标记，不再和会话拉扯。
 *
 * 存在 wake.manualTasks = [{ id, text, place, do, at, done, createdAt, doneAt }]
 *  - at：HH:MM（当天）；空 = 尽快做
 *  - place：地点 id；do：动作 id（可空，只去地方）
 *  - 一次性的：执行过就 done
 */
export const MT_MAX = 20

const pad = (n) => String(n).padStart(2, '0')

/** 现在（北京）的分钟数 + 日期键。 */
export function bjNow(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3)
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    min: d.getUTCHours() * 60 + d.getUTCMinutes(),
  }
}

/** 「HH:MM」→ 分钟；认不出 null。 */
export function atMin(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim())
  if (!m) return null
  const h = Number(m[1]); const mi = Number(m[2])
  if (!(h >= 0 && h < 24) || !(mi >= 0 && mi < 60)) return null
  return h * 60 + mi
}

export function addManualTask(wake, { text = '', place = '', do: action = '', at = '', track = 'ad-hoc', by = '' } = {}, now = Date.now()) {
  if (!wake || typeof wake !== 'object') return null
  const list = Array.isArray(wake.manualTasks) ? wake.manualTasks.slice(-MT_MAX) : []
  const id = `mt${now.toString(36)}${list.length}`
  // stage 两段式（2026-12-09 修）：'' 没出发 → 'goSent' 在路上 → 到点后做 do → done。
  // 之前发完 go 就标 done，到店该办的事（买报纸）根本没执行。
  // 2026-12-13 master 定（B 方案）：条目带 track——'day' 是日轨铺的（带 at 时间点），
  // 'ad-hoc' 是当场交代的散条目（60 分钟没做就清，别跟日轨混在一起排到最后）。
  const t = { id, text: String(text || ''), track: String(track || 'ad-hoc'), place: String(place || ''), by: String(by || ''), do: String(action || ''), at: String(at || ''), done: false, stage: '', goAt: 0, eta: 0, tries: 0, createdAt: now, doneAt: 0 }
  list.push(t)
  wake.manualTasks = list.slice(-MT_MAX)
  return t
}

/** 从 world_go 回执里抠「10:09 到」或「约 7 分钟」→ 到点时间戳。抠不出给 0（调用方兜底）。 */
export function etaFromReceipt(text, now = Date.now(), fallbackMin = 6) {
  const s = String(text || '')
  const m1 = /(\d{1,2}):(\d{2})\s*到/.exec(s)
  if (m1) {
    const h = Number(m1[1]); const mi = Number(m1[2])
    const d = new Date(now + 8 * 3600e3)
    const cur = d.getUTCHours() * 60 + d.getUTCMinutes()
    let target = h * 60 + mi
    if (target < cur - 60) target += 24 * 60
    return now + Math.max(0, target - cur) * 60_000
  }
  const m2 = /(\d+)\s*分钟/.exec(s)
  const min = m2 ? Number(m2[1]) : fallbackMin
  return now + Math.max(1, min) * 60_000
}

// 2026-12-11 master 定（治「下午排的活晚上还在跑」）：手动待办会过期。
// 2026-12-11 master 改：90 分钟太长，缩到 30 分钟——
//  - 带 at 的：过了那个点 30 分钟还没做，就作废（别晚上八点还在执行下午三点的安排）
//  - 不带 at 的（尽快做）：排进来 30 分钟没做成，也作废
// 真「不急、晚上再说」的，写 at 定点，别靠默认有效期。
// 2026-12-13 master 定：桥里的待办**超过一小时就自动清空**（原 30 分钟、更早 90 分钟）。
//  - 带 at 的：过了那个点 60 分钟还没做，就作废
//  - 不带 at 的（尽快做）：排进来 60 分钟没做成，也作废
// 2026-12-13 还补了「每拍都清」——原来只有 autoJob 触发才清，15:22 排的到 17:18 还挂在桥里。
export const MT_TTL_MIN = 60

// 2026-12-11 master 定（治「收工了还自己排活、来回拉扯」）：收工是每天固定的时段，不是手动开关。
// 默认 22:30 收工、次日 07:30 开工（跟「22:00 前收竿回家、23:00 睡、07:30 起」对得上）。
//  - 定时段内：auto-job 只回家/歇着，不找单、不巡店、不上工
//  - 时段外：照常干活，不用人再解一次
// 手动开关（--off-duty / --on-duty）留着应急，跨天/开工点自动清掉。
export const OFF_HOUR = 22
export const OFF_MIN = 30
export const ON_HOUR = 7
export const ON_MIN = 30

export function setOffDuty(wake, now = Date.now()) {
  if (!wake) return null
  wake.offDuty = { date: bjNow(now).date, setAt: now }
  return wake.offDuty
}

/** 现在是否在「收工时段」内（每天 22:30 到次日 07:30）。 */
export function inOffHours(now = Date.now()) {
  const { min } = bjNow(now)
  const offAt = OFF_HOUR * 60 + OFF_MIN
  const onAt = ON_HOUR * 60 + ON_MIN
  return min >= offAt || min < onAt
}

/** 现在是否该停手：每天固定收工时段，或手动设了今天收工。 */
export function isOffDuty(wake, now = Date.now()) {
  if (inOffHours(now)) return true
  const od = wake && wake.offDuty
  if (!od || !od.date) return false
  return od.date === bjNow(now).date
}

export function clearOffDuty(wake) {
  if (wake) delete wake.offDuty
}

/**
 * 收工时段只在「真跑一天」的时候拦（2026-12-11 修）：
 * auto-job 里第一次 selfTest 时段（current 状态）也走收工闸，会把白天/夜里的用例全拦死；
 * 所以加开关：判断「且当前时间落在"今天已经过午"的场景」才生效——具体边界由调用方传 nowMin。
 * 默认实现保持原样（收工时段一律真），供白天真跑用。
 */
export function isOffDutyAt(wake, nowMin, now = Date.now()) {
  // 收工时段＝22:30 之后 或 07:30 之前
  const off = nowMin >= OFF_HOUR * 60 + OFF_MIN || nowMin < ON_HOUR * 60 + ON_MIN
  if (!off) return false
  return isOffDuty(wake, now)
}

/** 这条是否已经过期作废。 */
export function isManualExpired(t, now = Date.now()) {
  if (!t || t.done) return false
  const created = Number(t.createdAt || 0)
  if (!created) return false
  const ageMin = (now - created) / 60_000
  const m = atMin(t.at)
  if (m == null) return ageMin > MT_TTL_MIN
  const { min } = bjNow(now)
  return min - m > MT_TTL_MIN
}

/** 把过期的手动待办标成 expired（返回作废了几条）。 */
export function expireStaleManual(wake, now = Date.now()) {
  const list = Array.isArray(wake && wake.manualTasks) ? wake.manualTasks : []
  let n = 0
  for (const t of list) {
    if (isManualExpired(t, now)) {
      t.done = true
      t.stage = 'expired'
      t.doneAt = now
      n++
    }
  }
  return n
}

/**
 * 2026-12-14 修（master 抓「早饭吃完了待办还挂着」）：
 * 办完的当场关掉，别干等满 60 分钟。
 *
 * 事故：08:40 落的「到北坡包子铺吃早饭」，08:52 就吃完了（world_now「做过 吃两个肉包」），
 * 但桥里那条没人标 done——因为执行是插件自己发的 buns-milk，没走桥条目的 go+do 流程，
 * 于是它一直挂到 60 分钟 TTL 到期才消失。master 看到「做完的怎么还在」。
 *
 * 判据（保守，只关明显办了的）：
 *  ① 待办里提到某个店名，world_now 的「今天到现在：到过 …」里也有它 → 去了就算办了；
 *  ② 待办里「吃/买/取/还/送」这类动词 + 那个名字，在「做过 …」里出现过 → 办了。
 * 判不出来就不动它，让它照 TTL 走。
 */
export function autocloseManualByDone(wake, nowText = '', now = Date.now()) {
  const list = Array.isArray(wake && wake.manualTasks) ? wake.manualTasks : []
  const t = String(nowText || '')
  const m = /今天到现在：([^\n]+)/.exec(t)
  if (!m) return 0
  const line = m[1]
  const beenTo = (/到过\s*([^；;]+)/.exec(line) || [])[1] || ''
  const doneStr = (/做过\s*([^；;]+)/.exec(line) || [])[1] || ''
  if (!beenTo && !doneStr) return 0
  let n = 0
  for (const x of list) {
    if (!x || x.done) continue
    const text = String(x.text || '')
    if (!text) continue
    // 从待办文字里抠出「去某地」的那个中文地名：取「到/去」后面连续的中文
    const mm = /(?:到|去)([\u4e00-\u9fa5]{2,10})/.exec(text)
    const name = mm ? mm[1] : ''
    let hit = false
    if (name && beenTo.includes(name)) hit = true
    if (!hit && name && /吃|买|取|还|送|拿/.test(text) && doneStr) {
      // 做过那行常写成「吃两个肉包喝杯豆浆」，不完全等于店名；用动作词 + 店名片段兜一层
      const frag = name.slice(0, 3)
      if (frag.length >= 2 && doneStr.includes(frag)) hit = true
    }
    if (hit) {
      x.done = true
      x.stage = 'done-by-now'
      x.doneAt = now
      n++
    }
  }
  return n
}

/**
 * 到点该做的（at 空=立刻；已过 at 也算到点；过期的不要）。暂停中不返回。
 * 2026-12-13 master 定：「存条件，不存结论」——带 options 的条目在这里**现判**，
 * 用此刻的 nowText 选分支，不拿排进来时的电量替几小时后做决定。
 */
export function dueManualTasks(wake, now = Date.now(), paused = false, nowText = '') {
  if (!wake || paused) return []
  const list = Array.isArray(wake.manualTasks) ? wake.manualTasks : []
  const { min } = bjNow(now)
  return list.filter((t) => t && !t.done).map((t) => {
    // 条件式条目：到点才选分支
    if (Array.isArray(t.options) && t.options.length) {
      const picked = pickOption(t.options, nowText)
      return { ...t, text: picked.text || t.text, branch: picked.when || '', _resolved: true }
    }
    return t
  }).filter((t) => {
    if (isManualExpired(t, now)) return false
    const m = atMin(t.at)
    return m == null || min >= m
  })
}

import { pickBranch } from '../../../im/shared/lib/branch.mjs'
export function pickOption(options, nowText = '') {
  if (!Array.isArray(options) || !options.length) return {}
  const facts = factsFromNow(nowText)
  const picked = pickBranch(options, facts)
  return picked && !picked.missed ? picked : (options[0] || {})
}

/** 从 world_now 文本抽事实（只抽真能判的，抽不到就不给值——不猜默认）。 */
export function factsFromNow(nowText = '') {
  const t = String(nowText || '')
  const facts = {}
  const bat = t.match(/电还有\s*(\d+)%/)
  if (bat) facts.bat = Number(bat[1])
  const bj = new Date(Date.now() + 8 * 3600e3)
  facts.min = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  return facts
}

export function markManualDone(wake, id, now = Date.now()) {
  const list = Array.isArray(wake.manualTasks) ? wake.manualTasks : []
  const t = list.find((x) => x && x.id === id)
  if (!t) return null
  t.done = true
  t.stage = 'done'
  t.doneAt = now
  return t
}

/** 已发出 go：记 stage/goAt/eta，别再当新活重发。 */
export function markManualGo(wake, id, now = Date.now(), eta = 0) {
  const list = Array.isArray(wake.manualTasks) ? wake.manualTasks : []
  const t = list.find((x) => x && x.id === id)
  if (!t) return null
  t.stage = 'goSent'
  t.goAt = now
  t.eta = Number(eta) || 0
  return t
}

/**
 * 两段式拆分（2026-12-09 修）：
 *  goReady —— 该出发的（stage 空、到点、没 done）
 *  doReady —— 该到店办事的（stage=goSent 且已过 eta + 30 秒缓冲；没 eta 的给 8 分钟）
 */
export function readyManual(wake, now = Date.now(), paused = false, nowText = '') {
  const out = { goReady: [], doReady: [] }
  if (!wake || paused) return out
  const list = Array.isArray(wake.manualTasks) ? wake.manualTasks : []
  const { min } = bjNow(now)
  for (const raw of list) {
    if (!raw || raw.done) continue
    if (isManualExpired(raw, now)) continue
    // 2026-12-13 master 定：带 options 的到点**现判**，不拿排进来时的条件定几小时后的事
    let t = raw
    if (Array.isArray(raw.options) && raw.options.length) {
      const picked = pickOption(raw.options, nowText)
      t = { ...raw, text: picked.text || raw.text, branch: picked.when || '', _resolved: true }
    }
    if (t.stage === 'goSent') {
      const eta = Number(t.eta || 0) || Number(t.goAt || 0) + 8 * 60_000
      if (now >= eta + 30_000) out.doReady.push(t)
      continue
    }
    const m = atMin(t.at)
    if (m == null || min >= m) out.goReady.push(t)
  }
  return out
}

/** 给会话/日志看的一行。 */
export function formatManualTasks(wake) {
  const list = Array.isArray(wake && wake.manualTasks) ? wake.manualTasks : []
  if (!list.length) return '没有手动派的活'
  return list.map((t) => `- [${t.done ? 'done' : '待办'}] ${t.id} ${t.text}${t.place ? ` @${t.place}` : ''}${t.do ? ` do=${t.do}` : ''}${t.at ? ` ${t.at}` : ''}`).join('\n')
}
