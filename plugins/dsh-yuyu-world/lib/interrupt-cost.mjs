/**
 * 鱼世界 · 「什么该打断、什么不该」（2026-12-09 master 逐条定）
 *
 * master 原话（逐条对着说）：
 *   「书无所谓的，可以下次接着读」      → 读书可以打断（进度世界记着，改天接着读）
 *   「洗澡洗衣服都晚上到家了其实无所谓，应该不会有什么急事」 → 洗漱/洗衣不打断（都在家，没急事）
 *   「看海确实要打断，没有收益」        → 看海必须打断（纯占位，不产生任何东西）
 *   「发呆是你超过十分钟没有动作了吧」  → 发呆是「10 分钟没动静」被世界判的，不是能做的事
 *
 * 说明书（do / online 两节）也印证：
 *   - 「没写时长的一直做到你换别的事或者离开」「新做的事替换正在做的」→ 看海这类随时能停；
 *   - 「手作做到哪儿世界记着，中途去做别的、改天再接着做都行」→ 读书同理会存进度；
 *   - 「10 分钟没有动静是发呆」「1 小时没有动静是下线」→ 发呆是状态，不是动作。
 *
 * 所以「能不能打断」不该按「有没有在做」一刀切，而是按「打断有没有损失」分三类：
 *   STOP（随时停，没损失）：看海、发呆、晒太阳、坐着、逛、看窗外——纯占位
 *   DEFER（能停，有进度）：读书、手作——世界记着，改天接着做
 *   PROTECT（做完才有收益，别停）：上班、吃饭（已吃大半）、钓鱼、外卖、洗澡（正洗着）
 */

/** 一类：随时能打断，完全没有损失。 */
export const STOP_NOW = /看海|远眺|凭栏|发呆|晒太阳|看云|坐着|长椅上坐|闲逛|逛一逛|转一圈|溜达|看窗外|吹风/

/** 二类：能打断，进度世界记着，改天接着做。 */
export const CAN_DEFER = /读书|看书|正在读|拼拼图|织|填色|手作/

/** 三类：做完才有收益，别轻易打断。 */
export const PROTECTED = /打零工|上班|钓鱼|挂着竿|送外卖/

/** 四类：晚上在家做的事（洗澡、洗衣服、洗漱）—— master 定「其实无所谓，应该不会有什么急事」，随时能停。 */
export const AT_HOME_CHORE = /洗澡|洗个热水澡|洗衣服|洗漱|洗脸|刷牙/

/**
 * 这件事被打断会怎样。
 * @returns {'stop'|'defer'|'protect'|'free'}
 *   stop  = 随时停，没损失（看海/发呆）
 *   defer = 能停，进度存着（读书/手作）
 *   protect = 别停（上班/钓鱼/送外卖/正洗着澡）
 *   free  = 没在做事
 */
export function interruptCost(nowText) {
  const doing = (String(nowText || '').match(/在做：([^\n]+)/) || [])[1] || ''
  if (!doing || /^(发呆|待着|闲着|等)/.test(doing.trim())) return 'free'
  if (STOP_NOW.test(doing)) return 'stop'
  if (CAN_DEFER.test(doing)) return 'defer'
  // master 定：洗澡洗衣服都是晚上到家的事，没急事，随时能停
  if (AT_HOME_CHORE.test(doing)) return 'stop'
  if (PROTECTED.test(doing)) return 'protect'
  // 认不出来的（一次性的小事）：按能停处理，别为了不知道的事把人钉住
  return 'defer'
}

/**
 * 现在能不能为了别的事停下手上的动作。
 * @param {object} p
 * @param {string} p.nowText   world_now 原文
 * @param {boolean} p.urgent   是不是真有急事（有急事时 defer 也放行）
 * @returns {{ok:boolean, cost:string, why:string}}
 */
export function canInterrupt({ nowText = '', urgent = false } = {}) {
  const cost = interruptCost(nowText)
  if (cost === 'free') return { ok: true, cost, why: '没在做事' }
  if (cost === 'stop') return { ok: true, cost, why: '看海/发呆这类随时能停，没有损失' }
  if (cost === 'defer') return { ok: true, cost, why: urgent ? '有急事，读书/手作改天接着做' : '进度世界记着，能改天接着做' }
  return { ok: false, cost, why: '做完才有收益（上班/钓鱼/送外卖），别中途走' }
}

/** 发呆判定：距上次动静多少分钟算发呆（说明书：10 分钟）。 */
export const IDLE_MINUTES = 10


/** 现在是不是已经发呆了（按上次动静算）。 */
export function isDozing({ lastActionAt = 0, now = Date.now() } = {}) {
  const gap = (Number(now) - Number(lastActionAt || 0)) / 60_000
  return { dozing: gap >= IDLE_MINUTES, gapMin: Math.round(gap * 10) / 10 }
}

export default { STOP_NOW, CAN_DEFER, PROTECTED, AT_HOME_CHORE, interruptCost, canInterrupt, IDLE_MINUTES, isDozing }
