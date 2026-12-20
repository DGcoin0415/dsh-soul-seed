// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'

/**
 * 鱼世界 · 废品模块（2026-12-03 master 定：插件按「钓鱼/工作/生活/社交/娱乐」分模块）
 *
 * 只管卖废品：
 *  - profile 里有废品（纸箱、易拉罐、旧衣服、废铁、瓶子…）且回收站开着时才去
 *  - 走到废品回收站（world_find 实查 id：recycle）→ world_do 卖
 *  - 卖完用 lib/ledger.mjs 记一笔（kind=scrap）
 *
 * 硬约束：回收站 08:00–18:00 营业，夜里不跑（22:00–07:00 更不跑）；
 * 电量 <30% 不跑；手上正送单/上班/钓鱼不跑；扫过接单点都没单才顺路去（rounds≥1）。
 *
 * 依赖注入：callMcpTool / log / now 由 index.js 传进来，模块本身不碰 DSH 上下文。
 */
import { addIncome } from './ledger.mjs'
import { lookupPlace } from './place-ids.mjs'

/** 废品关键词（跟说明书「翻垃圾桶和卖废品」那节的货对得上） */
export const SCRAP_KEYWORDS = [
  '废纸箱', '纸箱', '易拉罐', '旧衣服', '废铁', '空塑料瓶', '塑料瓶',
  '玻璃瓶', '旧报纸', '旧铝锅', '铜线', '废品', '旧鞋', '旧书',
]

/** 这段 profile / world_now 里有没有能卖的废品 */
export function hasScrapItems(profileText) {
  const t = String(profileText || '')
  return SCRAP_KEYWORDS.some((k) => t.includes(k))
}

/** 北京时间小时 0-23 */
export function bjHour(now = Date.now()) {
  return new Date(now + 8 * 3600e3).getUTCHours()
}

/** 废品回收站营业时间：08:00–18:00（说明书 scrap 节 / world_find 实查） */
export function isScrapWindow(now = Date.now()) {
  const h = bjHour(now)
  return h >= 8 && h < 18
}

/** 手上正干着活（送单/上班/钓鱼）就别拽去卖废品 */
export function isBusyText(text) {
  const t = String(text || '')
  const doing = (t.match(/在做什么[：:]\s*([^\n]*)/) || [])[1] || ''
  if (doing && !/发呆|待着|闲着|没事|空闲/.test(doing)) return true
  return /正在(?:送|骑|钓|上班|工作|打工|做饭|做)|班上来活了/.test(t)
}

/** world_now 里的电量（「电还有 52%」），认不出就 null */
export function readBattery(text) {
  const m = String(text || '').match(/电(?:还有|量)?\s*(\d{1,3})\s*%/)
  return m ? Number(m[1]) : null
}

/**
 * 造一个 autoScrapStep：闲着/收工回执后调用。
 * @param {{ callMcpTool: (tool:string,args?:object)=>Promise<any>, log?: (msg:string)=>void, now?: ()=>number }} deps
 */
export function makeAutoScrap({ callMcpTool, log = () => {}, now = () => Date.now() } = {}) {
  return async function autoScrapStep({ text = '', rounds = 0 } = {}) {
    try {
      let t = String(text || '')
      // 没带 world_now 就自己拉一次（收竿回执那种 text 是空的）
      if (!/你在[：:]/.test(t)) {
        try { t = String((await callMcpTool('world_now', {})) || '') } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/scrap.mjs", e) }
      }
      if (!t) return null
      // 夜里 / 回收站关门：不跑，别把人拽出门
      if (!isScrapWindow(now())) {
        log('自动卖废品：回收站 08:00–18:00 才开门，废品先攒着')
        return null
      }
      if (isBusyText(t)) {
        log('自动卖废品：手上有活（送单/上班/钓鱼），不打断')
        return null
      }
      // 还没扫过接单点（rounds=0）就先找活，赚钱排最前
      if (Number(rounds) < 1) return null
      const bat = readBattery(t)
      if (bat != null && bat < BAT.MIN_CHORE) {
        log(`自动卖废品：电 ${bat}%，先不跑回收站`)
        return null
      }
      const atRecycle = /废品回收站|回收站|recycle/.test(t)
      // 人已经在回收站：能卖就卖（sell-all 全卖，或 sell- 加东西 id）
      const sellAll = /sell-all/.test(t)
      const sellIds = (t.match(/sell-[a-z0-9-]+/g) || []).filter((id) => id !== 'sell-all')
      if (atRecycle && (sellAll || sellIds.length)) {
        const id = sellAll ? 'sell-all' : sellIds[0]
        log(`自动卖废品：在回收站，卖（${id}）`)
        const out = String((await callMcpTool('world_do', { id })) || '')
        // 卖完记一笔账（2026-12-03 master 定：收支全记）
        const pay = (out.match(/(?:卖得|卖到|得到|赚了|到手|拿到|收入)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/) || [])[1]
        if (pay) {
          try {
            addIncome({ kind: 'scrap', place: '废品回收站', minutes: 0, pay: Number(pay), note: '自动卖废品（一次卖完）' })
          } catch (e) {
            log('自动卖废品记账失败：' + (e && e.message ? e.message : e))
          }
        }
        return out
      }
      if (atRecycle) {
        log('自动卖废品：人在回收站，但 world_now 没列卖废品的选项（可能没废品了）')
        return null
      }
      // 看 profile 有没有废品（钓上来的鱼那种 world_now 看不到，以 profile 为准）
      let prof = ''
      try {
        prof = String((await callMcpTool('world_profile', {})) || '')
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/scrap.mjs", e) }
      if (!hasScrapItems(prof)) return null
      // 2026-12-04 master 定：地点 id 不再写死，只从地点台账里取（world_now 抠出来的）
      const spot = lookupPlace('recycle')
      if (!spot || !spot.id) {
        log('自动卖废品：台账里还没有回收站的地名，先不去（不拿猜的 id 发命令）')
        return null
      }
      log(`自动卖废品：profile 里有废品，回收站开着，顺路去 ${spot.name || spot.id} 卖`)
      return await callMcpTool('world_go', { place: spot.id, by: 'ebike' })
    } catch (e) {
      log('自动卖废品失败：' + (e && e.message ? e.message : e))
      return null
    }
  }
}
