// 鱼世界 · 轨道生成 + 发送前门（2026-12-13 master 定：老入口全退场，先用轨道）
//
// 2026-12-13 master 追加（读现状再排，别只按钟点猜）：
//   ①先看身体：饿 → 吃；很热/很冷 → 加穿减穿；困/累 → 歇；
//   ②再看今天还剩什么：外卖单数、零工班数、菜地、钓鱼；
//   ③最后按电量和时间排序：<25% 先充、25–40% 不跨区、22 点回家。
// 所有判断走纯函数，命令层只调它（决策点先有函数和自测）。
import { silent } from './silent.mjs'
import { pickFromCatalog } from './track-catalog.mjs'
import { currentBlock } from './day-plan.mjs'
import { readTomorrowPlan } from './track-vars.mjs'

/** 轨道模式开关：默认开；YUYU_TRACK_ONLY=0 可一键退回。 */
export const TRACK_ONLY = String(process.env.YUYU_TRACK_ONLY ?? '1') !== '0'

const T = {
  LOW_BAT: 25, // 低于这个先充电
  FAR_BAT: 40, // 低于这个别跨区去海边
}

// 2026-12-13 master 定：时间别卡太死，边界留 20 秒余量——
// 10:29:50 和 10:30:00 是一回事，硬切会让人在窗口边缘「卡死」（不发也不换）。
export const TIME_GRACE_MS = 20_000

// ── 读现状的小函数（都可单测） ───────────────────────────────
export function batteryOf(nowText) {
  const m = String(nowText || '').match(/电(?:还有|只剩|量)?\s*(\d+)\s*%/g)
  if (!m || !m.length) return null
  const last = m[m.length - 1].match(/(\d+)/)
  return last ? Number(last[1]) : null
}
export function isHungry(nowText) { return /(有点饿|饿了|很饿)/.test(String(nowText || '')) }
export function isHot(nowText) { return /(很热|热得|非常热)/.test(String(nowText || '')) }
export function isCold(nowText) { return /(很冷|冷得|非常冷)/.test(String(nowText || '')) }
export function isTired(nowText) { return /(很累|困得|困了|累了)/.test(String(nowText || '')) }
export function atWork(nowText) { return /打零工|上班/.test(String(nowText || '')) || /在做：[^\n]*(打工|上班)/.test(String(nowText || '')) }
export function onTheWay(nowText) { return /去[^\n]*的路上|在路上/.test(String(nowText || '')) }
export function atWater(nowText) { return /海边|水边|海堤|码头|河边|湖边|钓鱼/.test(String(nowText || '')) }
export function atHome(nowText) { return /你在：家|停在家/.test(String(nowText || '')) }
export function whereNow(nowText) {
  const m = String(nowText || '').match(/你在：([^\n（(]+)/)
  return m ? m[1].trim() : ''
}
/** 「在这里能做」段里有 work。 */
export function hasWorkHere(nowText) {
  const seg = (String(nowText || '').match(/在这里能[做干][：:]?([\s\S]{0,300})/) || [])[1] || ''
  return /\bwork\b|打零工/.test(seg)
}
export function hasRod(nowText) {
  const t = String(nowText || '')
  return /鱼竿|钓竿/.test(t) && /饵/.test(t)
}
/** 身上有鱼可卖（fish-xxx）。 */
export function fishInBag(nowText) {
  const m = String(nowText || '').match(/(fish-[a-z0-9-]+)/)
  return m ? m[1] : ''
}
/** 菜地缺水。 */
export function gardenNeedsWater(nowText) { return /菜地[^\n]{0,80}(缺水|该浇|没浇|干了)/.test(String(nowText || '')) }
/** 当前在贴单窗口内（早 8–10:30、午 11–13:30、下午 14–17、晚 17–20:30）。 */
export function inOrderWindow(nowMs) {
  const d = new Date(Number(nowMs) + 8 * 3600e3)
  const ms = (d.getUTCHours() * 60 + d.getUTCMinutes()) * 60_000 + d.getUTCSeconds() * 1000 + d.getUTCMilliseconds()
  return [[480, 630], [660, 810], [840, 1020], [1020, 1230]].some(([a, b]) => ms >= a * 60_000 - TIME_GRACE_MS && ms <= b * 60_000 + TIME_GRACE_MS)
}
export function bjHour(nowMs) { return new Date(Number(nowMs) + 8 * 3600e3).getUTCHours() }

/** 2026-12-13 master 定：整点边界留 20 秒——22:00:15 还算 21 点，别卡在整点上换轨。 */
export function effHour(nowMs) {
  const d = new Date(Number(nowMs) + 8 * 3600e3)
  const h = d.getUTCHours()
  const secInHour = d.getUTCMinutes() * 60_000 + d.getUTCSeconds() * 1000 + d.getUTCMilliseconds()
  return secInHour < TIME_GRACE_MS ? (h + 23) % 24 : h
}

// ── 两道门 ─────────────────────────────────────────────
export function trackGate({ tool, args, nowText } = {}) {
  if (tool === 'world_go' && onTheWay(nowText)) return { ok: false, why: '已经在路上，不重发 go' }
  if (tool === 'world_do') {
    const id = String((args && args.id) || '')
    if (/^task-/.test(id) && !atWork(nowText)) return { ok: false, why: '没在上班，不发班活' }
  }
  return { ok: true }
}

/**
 * 读现状 + 今天还剩什么 + 电量时间 → 排轨道。
 * @param {object} o { nowMs, nowText, stats:{orderLeft,workLeft}, homePlace, plan }
 *   plan 传 undefined 才去读预排文件；传 null 表示不读（自测用，保证不受真实文件影响）。
 * @returns {{steps:Array, why:string}}
 */
export function buildTrack({ nowMs = Date.now(), nowText = '', stats = {}, homePlace = 'home', plan: planIn } = {}) {
  const text = String(nowText || '')
  // 2026-12-13 master 定：整点留 20 秒余量，22:00:15 还算 21 点，别在整点上硬换轨。
  const hour = effHour(nowMs)
  const bat = batteryOf(text)
  const orderLeft = Number.isFinite(Number(stats.orderLeft)) ? Number(stats.orderLeft) : null
  const workLeft = Number.isFinite(Number(stats.workLeft)) ? Number(stats.workLeft) : null
  const steps = []
  const push = (step) => {
    if (!step) return
    const dup = steps.some((s) => (step.action === 'go' ? s.action === 'go' && s.place === step.place : s.action === 'do' && s.id === step.id))
    if (!dup) steps.push({ i: steps.length + 1, state: 'todo', ...step })
  }

  // ① 在路上：不插话（等到达回执）
  if (onTheWay(text)) return { steps: [], why: '在路上，等到达再排' }

  // ② 太热/太冷：先换衣（目录里没有换衣，单独判，压过任务但低于饿）
  if (isHot(text) && !/短袖|薄/.test(text)) { push({ action: 'do', id: 'change-clothes', text: '太热，换薄一套' }); return { steps, why: '太热，换衣' } }
  if (isCold(text) && !/棉服|厚/.test(text)) { push({ action: 'do', id: 'change-clothes', text: '太冷，加厚的' }); return { steps, why: '太冷，换衣' } }

  // 2026-12-13 master 定（C1）：昨晚预排里「现在这块」是要干活的（外卖/零工/钓鱼/菜园），就按这块先排；
  // 身体/电量/时间那套判断照旧留在后面兜底。只认今天那份（明天的预排今晚别提前套）。
  const plan = planIn === undefined ? readTomorrowPlan(nowMs) : planIn
  const todayKey = new Date(Number(nowMs) + 8 * 3600e3).toISOString().slice(0, 10)
  const blk = plan && plan.date === todayKey ? currentBlock(plan, nowMs) : null
  if (blk && ['order', 'work', 'fish', 'garden'].includes(blk.kind) && Array.isArray(blk.steps) && blk.steps.length) {
    for (const s of blk.steps) {
      if (!s) continue
      push({ action: s.action, place: s.place, id: s.id, text: s.text || blk.text || '', blockKind: blk.kind })
    }
    if (steps.length) return { steps, why: `按日程块（${blk.kind}）` }
  }

  // ③ 其余全部交给「动作目录」：按 prio 挑第一条成立的（饿/睡/洗/充/回家/外卖/零工/钓鱼/菜园/卖/家务/路过）
  const bookM = text.match(/(read-[a-z0-9-]+)/)
  const fish = fishInBag(text)
  const ctx = {
    hour, bat, atHome: atHome(text), atWork: atWork(text), atWater: atWater(text),
    hasRod: hasRod(text), hasWorkHere: hasWorkHere(text),
    gardenNeedsWater: gardenNeedsWater(text), orderWindow: inOrderWindow(nowMs),
    orderLeft, workLeft, homePlace,
    hungry: isHungry(text), tired: isTired(text), cold: isCold(text),
    sleepy: /(困得|很困|困了)/.test(text),
    wet: /淋湿|湿透/.test(text), dirty: /身上脏|一身汗/.test(text),
    hasDirtyClothes: /脏衣服/.test(text),
    hasBook: !!bookM, bookId: bookM ? bookM[1] : '',
    hasScrap: /易拉罐|废纸|paper-scrap|scrap-can/.test(text),
    fishId: fish, atShop: /米粉|面馆|食堂|超市|咖啡|奶茶|烧烤/.test(text),
    atMarket: /市集|菜市场|旧货/.test(text),
    canBin: /垃圾桶/.test(text),
  }
  const hit = pickFromCatalog(ctx)
  if (hit && hit.step) {
    push(hit.step)
    return { steps, why: hit.label }
  }
  return { steps: [], why: '这会儿挑不出该做的（等世界状态）' }
}
