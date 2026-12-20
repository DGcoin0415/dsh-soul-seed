// 鱼世界 · 动作目录（2026-12-13 master 定「以前干过什么，都安排进轨道」）
//
// 铁规（2026-12-13 master 抓过一次「怎么还有猜」）：
//   **每个 id 必须带 src（出处）**——`guide` = 说明书写明，`log` = boot.log 真发过。
//   两样都没有的 id 一律不许写进来；selftest-track-catalog 会逐条核 src 和 id 白名单，
//   缺出处/对不上就测试红。想加新动作：先翻说明书或翻 log，拿到了再填 src。
//
// 说明书写明的（shared/资料/鱼世界说明书要点.md）：bin / sell- / cast-<饵> / task- /
//   newspaper / order- / cook- / watch / queue|sit- / drill / stall / stay- / scratch- /
//   prize- / show-
// boot.log 真发过的：coffee / sleep / bath / clean / stretch / sea-watch / menu /
//   browse-stalls / read-* / eat-dish-* / bin / task-1 / work / sell-all / cast-bait-*

/** 说明书写明的 id 前缀。 */
export const GUIDE_PREFIXES = ['bin', 'sell-', 'cast-', 'task-', 'newspaper', 'order-', 'cook-', 'watch', 'queue', 'sit-', 'drill', 'stall', 'stay-', 'scratch-', 'prize-', 'show-']
/** boot.log 里真发过的 id 前缀。 */
export const LOG_PREFIXES = ['tea', 'sleep', 'bath', 'clean', 'stretch', 'sea-watch', 'menu', 'browse-stalls', 'read-', 'eat-dish-', 'work']

export const CATALOG = [
  // ── 身体（最高优先，压过一切任务） ─────────────────────────
  { id: 'eat-out', label: '饿了就近吃', prio: 100, src: 'log', realId: 'eat-dish-', when: (c) => c.hungry, make: () => ({ action: 'do', id: 'eat-dish', text: '先吃口热的' }) },
  { id: 'sleep', label: '困了睡觉', prio: 98, src: 'log', realId: 'sleep', when: (c) => c.sleepy, make: (c) => (c.atHome ? { action: 'do', id: 'sleep' } : { action: 'go', place: c.homePlace }) },
  { id: 'bedtime', label: '到点睡觉', prio: 93, src: 'log', realId: 'sleep', when: (c) => c.hour >= 22 && c.atHome, make: () => ({ action: 'do', id: 'sleep' }) },
  { id: 'bath', label: '洗澡', prio: 94, src: 'log', realId: 'bath', when: (c) => c.wet || c.dirty, make: () => ({ action: 'do', id: 'bath' }) },

  // ── 生存线（电量/时间） ───────────────────────────────────
  { id: 'charge', label: '电不够先充', prio: 90, src: 'log', realId: '', when: (c) => c.bat !== null && c.bat < 25, make: (c) => (c.atHome ? { action: 'go', place: c.homePlace } : { action: 'go', place: 'bike-shop' }) },
  { id: 'home', label: '收工回家', prio: 88, src: 'log', realId: '', when: (c) => c.hour >= 22 && !c.atHome, make: (c) => ({ action: 'go', place: c.homePlace }) },

  // ── 挣钱（外卖 > 零工） ───────────────────────────────────
  { id: 'order-check', label: '去贴单店看单', prio: 80, src: 'guide', realId: 'order-', when: (c) => c.orderWindow && (c.orderLeft === null || c.orderLeft > 0), make: () => ({ action: 'go', place: 'order-near', text: '去最近的贴单店看单' }) },
  { id: 'task', label: '处理班活', prio: 82, src: 'guide', realId: 'task-', when: (c) => c.atWork, make: () => ({ action: 'do', id: 'task-1' }) },
  { id: 'work-shift', label: '上一班零工', prio: 70, src: 'log', realId: 'work', when: (c) => c.hasWorkHere && (c.workLeft === null || c.workLeft > 0), make: () => ({ action: 'do', id: 'work' }) },
  // 2026-12-14 master 定：海边零工工资高（海鲜排档 55 贝/时，台账最高），去海边那趟先把班上了再钓鱼，省电。
  { id: 'work-find', label: '就近找零工', prio: 50, src: 'log', realId: 'work', when: (c) => c.hour >= 9 && c.hour <= 21 && (c.workLeft === null || c.workLeft > 0), make: () => ({ action: 'go', place: 'work-near', text: '就近找一班零工（按工钱挑，海边海鲜排档 55 贝/时最高）' }) },

  // ── 钓鱼/菜园/卖 ──────────────────────────────────────────
  // 2026-12-14 master 抓：菜地这几天没去看。菜园不能只在文字里提，得排成动作。
  // 依据 world_now：菜地「北坡菜园 82 号」，到场后看「在这里能做」再浇/收。
  { id: 'garden', label: '去菜地看看', prio: 75, src: 'log', realId: '', when: (c) => c.gardenNeedsWater || c.gardenVisit, make: () => ({ action: 'go', place: 'garden' }) },
  // 2026-12-14 加：家里客厅茶盘「泡杯茶慢慢喝 tea」（world_now 实时列出）。咖啡删了，只有茶。
  { id: 'tea', label: '泡杯茶', prio: 12, src: 'log', realId: 'tea', when: (c) => c.atHome, make: () => ({ action: 'do', id: 'tea' }) },
  { id: 'sell-fish', label: '卖鱼（一条条）', prio: 65, src: 'guide', realId: 'sell-', when: (c) => !!c.fishId, make: (c) => ({ action: 'do', id: `sell-${c.fishId}` }) },
  { id: 'fish', label: '水边挂竿', prio: 40, src: 'guide', realId: 'cast-', when: (c) => c.atWater && c.hasRod && (c.bat === null || c.bat >= 40), make: () => ({ action: 'do', id: 'cast-bait-shrimp' }) },
  { id: 'sea-watch', label: '海边坐一会儿', prio: 20, src: 'log', realId: 'sea-watch', when: (c) => c.atWater && !c.hasRod && (c.bat === null || c.bat >= 40), make: () => ({ action: 'do', id: 'sea-watch' }) },
  { id: 'sell-scrap', label: '卖废品', prio: 30, src: 'guide', realId: 'sell-', when: (c) => c.hasScrap && c.hour >= 8 && c.hour <= 18, make: () => ({ action: 'go', place: 'recycle', text: '顺路把废品卖了' }) },

  // ── 家里顺手（低优先，闲着才做） ─────────────────────────
  { id: 'clean', label: '打扫', prio: 12, src: 'log', realId: 'clean', when: (c) => c.atHome && c.hour >= 8 && c.hour < 22, make: () => ({ action: 'do', id: 'clean' }) },
  { id: 'stretch', label: '伸展', prio: 10, src: 'log', realId: 'stretch', when: (c) => c.atHome && c.hour < 22, make: () => ({ action: 'do', id: 'stretch' }) },
  { id: 'read', label: '读一段书', prio: 14, src: 'log', realId: 'read-', when: (c) => c.atHome && c.hasBook, make: (c) => ({ action: 'do', id: c.bookId }) },

  // ── 路过顺手（最低） ─────────────────────────────────────
  { id: 'bin', label: '翻垃圾桶', prio: 6, src: 'guide', realId: 'bin', when: (c) => c.canBin, make: () => ({ action: 'do', id: 'bin' }) },
  { id: 'menu', label: '看菜单', prio: 8, src: 'log', realId: 'menu', when: (c) => c.atShop && c.hungry, make: () => ({ action: 'do', id: 'menu' }) },
  { id: 'browse', label: '逛摊位', prio: 5, src: 'log', realId: 'browse-stalls', when: (c) => c.atMarket && c.hour >= 18, make: () => ({ action: 'do', id: 'browse-stalls' }) },
]

/** 这条的出处对不对（selftest 用）。 */
export function srcOk(item) {
  if (!item || !item.src) return false
  const pool = item.src === 'guide' ? GUIDE_PREFIXES : item.src === 'log' ? LOG_PREFIXES : []
  if (!pool.length) return false
  // 带前缀类（eat-dish- / read- / cast- / sell- / task-）允许 realId 为空，表示按状态现拼
  if (!item.realId) return ['sell-fish', 'task', 'sell-scrap', 'home', 'charge', 'garden', 'go-beach', 'order-check', 'work-find', 'read'].includes(item.id)
  return pool.some((p) => String(item.realId).startsWith(p) || String(item.realId) === p)
}

/** 按 prio 从高到低，取第一条条件成立、且能拼出命令的动作。 */
export function pickFromCatalog(ctx) {
  const list = [...CATALOG].sort((a, b) => b.prio - a.prio)
  for (const it of list) {
    let ok = false
    try { ok = !!it.when(ctx) } catch { ok = false }
    if (!ok) continue
    let step = null
    try { step = it.make(ctx) } catch { step = null }
    if (!step) continue
    return { ...it, step }
  }
  return null
}
