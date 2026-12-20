/**
 * 鱼世界 · 「正在做事」闸（2026-12-06 从 index.js 抽出来，纯函数，方便自测）
 *
 * 规则：
 * - 只在状态新鲜（3 分钟内拉过 world_now）时才拦，旧快照不拦人；
 * - 「在做：」后面是发呆/待着/闲着/等 → 不算忙；
 * - 读书（read-）、钓鱼（cast-）算「接着做」，放行；
 * - 伸展、剪指甲、看窗外这类几分钟的小事，不算「不能打断」；
 * - 已经在路上但状态显示到站了（「你在：」不再写路上），当作到了，放行。
 */
export const SMALL_THINGS = /^(伸展|剪指甲|看窗外|整理东西|打扫|擦窗户|洗把脸|洗脸|洗漱|刷牙|泡脚|喝茶|听广播)/

/** 现在就快做完的事（「在做：X（11:45 结束）」）：几分钟内完，等它做完再发 world_go。 */
export function remainMinutesOf(nowText = '', now = Date.now()) {
  const s = String(nowText || '')
  const end = s.match(/（?\s*(\d{1,2}):(\d{2})\s*结束\s*）?/)
  const cur = s.match(/(\d{1,2}):(\d{2})\s*·/) || s.match(/现在\s*(\d{1,2}):(\d{2})/)
  if (!end) return null
  const endMin = Number(end[1]) * 60 + Number(end[2])

  // 2026-12-09 修：先用**真实当前时间**比一次。已经过点了就别再算「还剩几分钟」——
  // 21:58 那次就是文本停在 21:57、结束时间 21:58，一直显示「还剩 1 分钟」拦着不让走。
  const bjNow = new Date(Number(now) + 8 * 3600e3)
  const realSec = bjNow.getUTCHours() * 3600 + bjNow.getUTCMinutes() * 60 + bjNow.getUTCSeconds()
  const endSec = endMin * 60
  if (realSec >= endSec) {
    // 真到点（含之后）才返回 0；过点最多容忍 2 小时
    return realSec - endSec <= 7200 ? 0 : null
  }
  // 还没到：按分钟向上取整（剩 30 秒也算还有 1 分钟）
  const leftMin = Math.ceil((endSec - realSec) / 60)
  return leftMin <= 180 ? leftMin : null

  if (!cur) return null
  const curMin = Number(cur[1]) * 60 + Number(cur[2])
  const d = endMin - curMin
  return d >= 0 && d <= 180 ? d : null
}

export function busyBlock({ nowText = '', toolName = '', id = '', freshMs = 10 * 60_000, lastNowAt = 0, now = Date.now() } = {}) {
  // 2026-12-06 master 定：手上有外卖单就是急事——吃饭、夹菜这类小动作也得让路（他说算突发事件）。
  // 2026-12-07 按说明书补（delivery 一节写明「一次只能带一单」）：手上有单时接第二单要拦。
  // 2026-12-12 master 定（治「明明手上没单却拦着不让接单」）：判据只认「明确说手上有单」，
  // 不能用泛泛的「送外卖」——店能力描述里就写「送外卖」，一出现就被当成手上有单，接单永远被拦。
  if (/手上的外卖|手上有外卖|一单没送完|正在送外卖/.test(String(nowText || ''))) {
    if (toolName === 'world_do' && /^order-/.test(String(id || ''))) {
      return { blocked: true, message: '手上有外卖还没送到，说明书说一次只能带一单：先送完这单再接' }
    }
    return { blocked: false }
  }
  if (!['world_go', 'world_do', 'world_update'].includes(toolName)) return { blocked: false }
  const fresh = now - Number(lastNowAt || 0) < freshMs
  if (!fresh) return { blocked: false }
  const doing = String((String(nowText).match(/在做：([^\n]+)/) || [])[1] || '').trim()
  if (!doing || /^(发呆|待着|闲着|等|看窗外)/.test(doing)) return { blocked: false }
  // 2026-12-06 修：班活（task-）、接单（order-）在上班/做事中也要能发，之前被「在做」挡了，
  // 17:09 那个汤勺的活就差点超时。
  if (/^(read-|cast-|task-|order-)/.test(String(id || ''))) return { blocked: false }
  // 2026-12-12 master 定（不按名字列、只看时间）：有没有「（HH:MM 结束）」才是判据。
  // 有结束时间、且剩 ≤6 分钟 → 等它做完；没写结束时间 → 一律放行，别把人钉在原地。
  // 2026-12-06 master 定：正在做的事要是 6 分钟内就完（吃完这口、刷完牙、读完这段），
  // world_go 也先别发——等它做完，别半碗饭就被拉走。
  // 2026-12-07 master 定：时间短就让着（等它完），时间长的等不及就打断——长的不拦。
  const remain = remainMinutesOf(nowText, now)
  // 2026-12-09 修（21:58：21:58 已经吃完了，还一直报「还剩 1 分钟」）：
  // remainMinutesOf 靠文本里的「结束时间」和「现在时间」相减，可 lastNowText 是缓存。
  // 快照一旧，算出来的 remain 就冻在那一刻，于是能一直拦下去。
  // 快照超过 3 分钟就别拿它拦——宁可不拦，也不能把人钉死。
  const snapAge = Number(now) - Number(lastNowAt || 0)
  const snapFresh = !Number(lastNowAt) || snapAge < 3 * 60_000
  if (toolName === 'world_go' && remain != null && snapFresh) {
    // 2026-12-09 master 定（吃饭遇急事三档）：按「吃到哪一步」决定拦不拦，不再只看剩几分钟。
    const isMeal = /吃|喝|点一份|点一桌|尝|夹一碗/.test(doing)
    // 2026-12-09 修：已经到点（remain === 0）就是吃完了，别再拦。
    // 21:58 那次已经吃过点，还一直报「快吃完了（还剩 0 分钟）」拦着。
    if (remain === 0) return { blocked: false }
    if (isMeal) {
      // 这顿总时长：优先用菜单里的分钟数，拿不到按 20 分钟估
      const menuMin = Number((String(nowText).match(/——\s*\d+\s*贝，\s*(\d+)\s*分钟/) || [])[1]) || 20
      const total = Math.max(menuMin, remain)
      const eaten = total > 0 ? (total - remain) / total : 0
      const what = doing.replace(/（.*$/, '').slice(0, 12)
      // ① 刚吃没几口：别拦，让人走（走了不亏）
      if (eaten < 0.3) return { blocked: false }
      // ② 快吃完了：拦一道，吃完就走
      if (eaten >= 0.7 || remain <= 5) {
        return { blocked: true, message: `快吃完了（还剩 ${remain} 分钟），吃完再走，别半碗就走` }
      }
      // ③ 中间：真急才放行；不写「急」就拦（原来的默认）
      if (/急|马上|限时|超时|来不及/.test(String(nowText))) return { blocked: false }
      return { blocked: true, message: `正在${what}（还剩 ${remain} 分钟），不算急，吃完再走` }
    }
    if (remain <= 6) {
      const what = doing.replace(/（.*$/, '').slice(0, 12)
      return { blocked: true, message: `正在${what}（${remain} 分钟后完），等它做完再发 world_go` }
    }
    return { blocked: false }
  }
  if (SMALL_THINGS.test(doing)) return { blocked: false }
  const onRoad = /你在：[^\n]*路上/.test(nowText)
  const arrived = /^去/.test(doing) && !onRoad
  if (arrived) return { blocked: false }
  // 不知道还剩多久的正事（钓鱼、送外卖、读书）：别随便打断；其余（杂事）放行。
  // 2026-12-10 修：上班/打零工**不拦 world_go**——说明书明写「上班时离开就是早退，
  // 工钱按做了多久算」，离班是合法的选择（比如外卖窗口开了、优先去跑单）。
  // 早上就栽在：上了零工把早饭窗口占掉，想离班去跑单却被这里拦住，只能干等一小时。
  // 2026-12-12 master 定（不按名字列）：钓鱼、读书、送外卖不再按名字拦——
  // 它们有结束时间就按 remain 判，没写结束时间就放行；名字不再当判据。
  return { blocked: false }
}
