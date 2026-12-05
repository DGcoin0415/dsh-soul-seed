/**
 * 鱼世界 · 钓鱼模块（2026-12-03 master 定：插件内按「钓鱼/工作/生活/社交/娱乐」分模块）
 *
 * 只管钓鱼相关：
 *  - 钓鱼类通知的识别（咬钩、上鱼、空竿、收竿）
 *  - 收竿后自动识别渔获、有鲜鱼就去卖（不叫模型，插件自己发 world_go/world_do）
 *
 * 依赖注入：callMcpTool / log 由 index.js 传进来，模块本身不碰 DSH 上下文。
 */
import { lookupPlace } from './place-ids.mjs'

export const FISHING_KEYWORDS = ['钓鱼', '咬钩', '钓上来', '空竿', '收竿']
/** 这段回执/通知是不是钓鱼类 */
export function isFishingText(text) {
  const t = String(text || '')
  return FISHING_KEYWORDS.some((k) => t.includes(k))
}

const FISH_NAME_RE = /(?:鲈鱼|鲫鱼|草鱼|鲢鱼|鲤鱼|黑鱼|黄鱼|沙丁鱼|虾虎鱼|小杂鱼|鱼)\s+[a-z][a-z0-9-]+/

/** profile 里有没有鲜鱼（易坏，优先卖） */
export function hasFreshFish(profileText) {
  return FISH_NAME_RE.test(String(profileText || ''))
}

/**
 * 造一个 autoSellStep：闲时/收竿后调用。
 * @param {{ callMcpTool: (tool:string,args?:object)=>Promise<any>, log?: (msg:string)=>void }} deps
 */
export function makeAutoSell({ callMcpTool, log = () => {} } = {}) {
  return async function autoSellStep({ text = '' } = {}) {
    try {
      const t = String(text || '')
      const here = String((t.match(/你在[：:]\s*([^\n]+)/) || [])[1] || '')
      // 已经站在卖鱼点、且这里能卖：直接发
      const sellId = (t.match(/sell-[a-z0-9-]+/g) || [])[0]
      if (sellId && /海鲜排档|铜炉记|鱼市/.test(here)) {
        log(`自动卖东西：就在卖鱼点，直接卖（${sellId}）`)
        return await callMcpTool('world_do', { id: sellId })
      }
      // 看 profile 有没有鲜鱼
      let prof = ''
      try {
        prof = String((await callMcpTool('world_profile', {})) || '')
      } catch {}
      if (!hasFreshFish(prof)) return null
      // 深夜不自动跑卖鱼点（2026-12-03）：22:00–07:00 人该在家，别被自动卖鱼拽出门
      const bjHourAuto = new Date(Date.now() + 8 * 3600e3).getUTCHours()
      if (bjHourAuto >= 22 || bjHourAuto < 7) {
        log('自动卖东西：夜里不跑卖鱼点，鱼先放好')
        return null
      }
      if (/海鲜排档|铜炉记|鱼市/.test(here)) {
        log('自动卖东西：人在卖鱼点，但 world_now 没列 sell 选项（可能已卖完）')
        return null
      }
      const bat = (t.match(/电(?:还有|量)?\s*(\d{1,3})\s*%/) || [])[1]
      if (bat && Number(bat) < 30) {
        log(`自动卖东西：电 ${bat}%，先不跑卖鱼点`)
        return null
      }
      // 2026-12-04 master 定：地点 id 不再写死，只从地点台账里取（world_now 抠出来的）
      const spot = lookupPlace('seafood')
      if (!spot || !spot.id) {
        log('自动卖东西：台账里还没有海鲜排档的地名，先不跑（不拿猜的 id 发命令）')
        return null
      }
      log(`自动卖东西：profile 里有鲜鱼，先去 ${spot.name || spot.id}`)
      return await callMcpTool('world_go', { place: spot.id, by: 'ebike' })
    } catch (e) {
      log('自动卖东西失败：' + (e && e.message ? e.message : e))
      return null
    }
  }
}
