/**
 * 鱼世界 · 精力（2026-12-09 master 定：加）
 *
 * 以前插件里**没有精力模型**：不管连打几班、走多远，都当精力无限。
 * 模拟一周才发现连打 3 班能一路打到 16:50，现实里早「累了」。
 *
 * 说明书原文（body 一节，逐条照抄，别自己加规则）：
 *   - 精力六档：精力充沛 / 精神不错 / 有点累 / 累了 / 很累 / 困得不行
 *   - 「精力醒着往下掉，走路、骑车、爬高、干活掉得更快；睡觉、休息会回来」
 *   - 「饿着、累着本身不拦你做事，只有费力气的事（健身、慢跑）累到『很累』就开始不了」
 *   - 「掉精力的事做着做着累到见底会自己停下」
 *   - 「发呆、下线时精力慢慢回来」
 *   - 「病着精神掉得快一点」
 *
 * 注意：世界只给文字档位，**不给任何数字**。下面的速率是按「master 给的一天干得下来」标定的估算值，
 * 不是世界的规则——报状态一律用文字档位，别把这里的点当真理。
 * 所以这里做两件事：
 *   ① 从文字档位反推一个内部刻度（0-100），只用来估算「还能干几件重活」；
 *   ② 按做的事估算掉多少，提醒「该歇了 / 下一班别接了」。
 * 绝不能把刻度当成世界的真理报给 master——报状态一律用文字档位。
 */

/** 六档 → 内部刻度（0-100，越大越有精神）。 */
export const LEVELS = [
  { name: '精力充沛', min: 85 },
  { name: '精神不错', min: 70 },
  { name: '有点累', min: 50 },
  { name: '累了', min: 30 },
  { name: '很累', min: 12 },
  { name: '困得不行', min: 0 },
]

/** 从世界给的文字里认出档位。 */
export function levelOf(nowText) {
  const t = String(nowText || '')
  const m = t.match(/精力[:：]?\s*(精力充沛|精神不错|有点累|累了|很累|困得不行)/) || t.match(/(精力充沛|精神不错|有点累|累了|很累|困得不行)/)
  return m ? m[1] : ''
}

/** 档位 → 刻度的中间值（估算用）。 */
export function scaleOf(level) {
  const i = LEVELS.findIndex((x) => x.name === level)
  if (i < 0) return null
  const cur = LEVELS[i]
  const next = LEVELS[i - 1]
  const hi = next ? next.min : 100
  return Math.round((cur.min + hi) / 2)
}

/** 刻度 → 最近似的档位（只用于提示，不是世界状态）。 */
export function levelFromScale(n) {
  const v = Math.max(0, Math.min(100, Number(n) || 0))
  return (LEVELS.find((x) => v >= x.min) || LEVELS[LEVELS.length - 1]).name
}

/**
 * 做一件事掉多少（每 10 分钟）。照说明书「走路骑车爬高干活掉得更快」。
 */
export const DRAIN_PER_10MIN = {
  idle: 1, // 醒着不动
  walk: 3, // 走路
  bike: 2, // 骑车（比走路省力）
  work: 4, // 打零工（干活）
  // 送外卖：master 说「可能不消耗什么精力，明天跑一天再说」。
  // 现在没有任何实测数据（日志里没记过），先按掉得少处理（1 点/10 分钟 = 2.5 点/单）。
  // 明天跑完用 energy-log.jsonl 的真实数据校准。
  order: 1, // 送外卖（暂按掉得少，待实测）
  fish: 2, // 钓鱼（守着）
  stairs: 5, // 爬高
  rest: -8, // 歇着（回升）
  sleep: -15, // 睡觉（回升快）
  doze: -4, // 发呆（慢慢回来）
}

/**
 * 估算「现在还能不能再干一件重活」。
 * 说明书：累到「很累」才开始不了费力气的事；掉精力的事累到见底会自己停。
 * @returns {{can:boolean, level:string, why:string}}
 */
export function canDoHeavy({ nowText = '', kind = 'work' } = {}) {
  const level = levelOf(nowText)
  if (!level) return { can: true, level: '', why: '看不出精力，照常干' }
  const heavy = ['work', 'order', 'stairs'].includes(String(kind))
  if (level === '困得不行') {
    return { can: false, level, why: '困得不行了，先睡' }
  }
  if (level === '很累' && heavy) {
    return { can: false, level, why: '很累了，费力气的事干不动（说明书：累到很累就开始不了）' }
  }
  if (level === '累了' && heavy) {
    return { can: true, level, why: '累了，还能干但别连着干——这一班完就该歇' }
  }
  return { can: true, level, why: '' }
}

/**
 * 干完这一件之后大概会到什么档位（提示用，不写进世界）。
 * @param {object} p
 * @param {string} p.nowText   world_now 原文
 * @param {string} p.kind      要做的事
 * @param {number} p.minutes   要做多久
 */
export function afterDoing({ nowText = '', kind = 'work', minutes = 60 } = {}) {
  const level = levelOf(nowText)
  const scale = level ? scaleOf(level) : null
  if (scale == null) return { level: '', willBe: '', why: '看不出精力，估不了' }
  const rate = DRAIN_PER_10MIN[kind] ?? DRAIN_PER_10MIN.idle
  const next = Math.max(0, Math.min(100, scale - rate * (Number(minutes) / 10)))
  const willBe = levelFromScale(next)
  const drop = scale - next
  return {
    level,
    willBe,
    why: drop >= 30 ? `干完会从「${level}」掉到「${willBe}」，掉得狠` : drop >= 12 ? `干完大概到「${willBe}」` : `干完影响不大（还在「${willBe}」）`,
  }
}

/** 该不该歇一下（连续干重活、档位偏低）。 */
export function shouldRest(nowText) {
  const level = levelOf(nowText)
  if (!level) return { rest: false, why: '' }
  if (['累了', '很累', '困得不行'].includes(level)) {
    return { rest: true, why: `精力「${level}」——歇一会儿（说明书：睡觉、休息会回来）` }
  }
  return { rest: false, why: '' }
}

export default {
  LEVELS, DRAIN_PER_10MIN, levelOf, scaleOf, levelFromScale, canDoHeavy, afterDoing, shouldRest,
}
