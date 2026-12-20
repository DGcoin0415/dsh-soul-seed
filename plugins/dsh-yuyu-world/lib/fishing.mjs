// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recordSellSample } from './sell-sample.mjs'

export const FISHING_KEYWORDS = ['钓鱼', '咬钩', '钓上来', '空竿', '收竿', '上鱼', '钓到了']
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
        const sellRes = await callMcpTool('world_do', { id: sellId })
        // 2026-12-06 master 定：卖一条记一条，攒样本才知道哪种鱼值钱
        recordSellSample({ imDir: path.join(os.homedir(), '.dsh', 'im'), resultText: String(sellRes || ''), place: here, id: sellId, log })
        return sellRes
      }
      // 看 profile 有没有鲜鱼
      let prof = ''
      try {
        prof = String((await callMcpTool('world_profile', {})) || '')
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/fishing.mjs", e) }
      if (!hasFreshFish(prof)) return null
      // 2026-12-09 master 定（卖鱼这条链以前只看「有没有鱼+店开没开」）：
      // ①鱼坏没坏——profile 写着「不新鲜/臭了/坏了」就当场扔，别带着臭鱼跑一趟；
      // ②收鱼价——fish-prices.json 里有这个点的收价就带上，没有就照收、不猜。
      const rotten = prof.match(/([^\s、，,]+)\s+(fish-[a-z0-9-]+)[^\n]{0,16}?(?:不新鲜|臭了|坏了|变质)/)
      if (rotten) {
        log(`自动卖东西：${rotten[1]} 已经不新鲜了（${rotten[2]}），先扔掉不跑`)
        try {
          const cnt = Number((prof.match(new RegExp(`${rotten[2]}[^\\n]{0,12}?(\\d+)\\s*条`)) || [])[1] || 0)
          await callMcpTool('world_do', { id: `throw-${rotten[2]}`, ...(cnt ? { count: cnt } : {}) })
        } catch (e) { log(`扔臭鱼失败：${e?.message || e}`) }
        return null
      }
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
      // 2026-12-09 修（今早 07:54–08:07 被反复拽去关着门的海鲜排档，来回七八趟）。
      // master 问「开店的时间表没有吗？」——有，world_find/world_now 行尾就写着，mcp-call 已经记进
      // place-hours.json。先查台账（记着就按它）；台账没记才退回已知窗口兜底。
      {
        const bjS = new Date(Date.now() + 8 * 3600e3)
        const nowS = bjS.getUTCHours() * 60 + bjS.getUTCMinutes()
        let open = null
        try {
          const { makePlaceHours } = await import('./place-hours.mjs')
          open = makePlaceHours({ YUYU_DIR: path.join(os.homedir(), '.dsh', 'yuyu') }).isOpen(spot.id, nowS)
        } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/fishing.mjs", e) }
        if (open === false) {
          log(`自动卖东西：${spot.name || spot.id} 台账写着这会儿没开门，先不跑`)
          return null
        }
        if (open == null) {
          const SELL_HOURS = { seafood: [11 * 60, 21 * 60 + 30], tonglu: [17 * 60, 23 * 60 + 30] }
          const hw = SELL_HOURS[String(spot.id)] || [7 * 60, 22 * 60]
          if (nowS < hw[0] || nowS >= hw[1]) {
            const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
            log(`自动卖东西：${spot.name || spot.id} 现在没开门（兜底窗口 ${hhmm(hw[0])}–${hhmm(hw[1])}），先不跑`)
            return null
          }
        }
      }
      log(`自动卖东西：profile 里有鲜鱼，先去 ${spot.name || spot.id}`)
      // 收价参考（2026-12-09 补）：fish-prices.json 记过这个点就带一条，省得到地方才发现不划算
      try {
        const pf = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'fish-prices.json')
        const pj = JSON.parse(fs.readFileSync(pf, 'utf8'))
        const mine = pj[spot.id] || pj[spot.name] || null
        if (mine) log(`自动卖东西：${spot.name || spot.id} 记过收价 ${JSON.stringify(mine).slice(0, 80)}`)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/fishing.mjs", e) }
      return await callMcpTool('world_go', { place: spot.id, by: 'ebike' })
    } catch (e) {
      log('自动卖东西失败：' + (e && e.message ? e.message : e))
      return null
    }
  }
}
