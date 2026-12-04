/**
 * 鱼世界 · 自动干活（电/单/卖货/娱乐的轮询判断）2026-12-03 从 index.js 拆出
 * 依赖（callMcpTool、充电点、唤醒读写、各 step）全部由 index.js 注入。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function makeAutoJob({
  callMcpTool,
  AUTO_CHARGE,
  AUTO_PICKUP,
  ZONE_OF,
  readWake,
  saveWake,
  autoSellStep,
  autoScrapStep,
  funStep,
  harvestChargePoints,
  pickOrderSpot,
  bootLog,
}) {
  async function runAutoJobCycle({ log = bootLog } = {}) {
    try {
      // 待办里有休息/看书/睡觉/在家这类：不找单、不巡店，但电还是要充——
      // 人在家就插着充（游戏自己充），人不在家就先回家再充（2026-12-02 master 定：
      // 在家一样要充电，只是不设电量门槛；四成那种门槛只给出门跑单用）
      let resting = false
      try {
        const tj = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json'), 'utf8'))
        const items = Array.isArray(tj && tj.items) ? tj.items : []
        resting = items.some((x) => x && !x.done && /休息|看书|睡觉|在家/.test(String(x.title || '')))
      } catch {}
      const text = String(await callMcpTool('world_now', {}) || '')
      if (resting) {
        const atHome = /银杏里|在家/.test(text)
        const bat0 = (text.match(/电(?:还有|量)?\s*(\d{1,3})\s*%/) || [])[1]
        if (!atHome && bat0 && Number(bat0) < 100) {
          log(`自动干活：待办是休息，回家充电（电 ${bat0}%）`)
          return await callMcpTool('world_go', { place: 'home', by: 'ebike' })
        }
        // 在家：游戏会自己插上充，这里什么都不用发
        log('自动干活：待办是休息，人在家就插着充，不找单')
        return null
      }
      const batMatch = text.match(/电(?:还有|量)?\s*(\d{1,3})\s*%/) || text.match(/电还有\s*(\d{1,3})/)
      const bat = batMatch ? batMatch[1] : ''
      if (!bat) log('自动干活：没认出电量（文本里没有「电 X%」），按有电处理，先记一笔')
      if (bat && Number(bat) < 20) {
        // 就近找充电点（2026-12-03 补：不再固定用列表第一个）
        let spot = AUTO_CHARGE[0]
        try {
          const findText = String((await callMcpTool('world_find', { query: '充电' })) || '')
          const m = findText.match(/·\s*\S+\s+([a-z0-9-]+)（/)
          if (m) spot = m[1]
        } catch {}
        log(`自动干活：电 ${bat}%，先去 ${spot} 充`)
        // 车插上就走人，别干等；记一条“电够了回来取车”（2026-12-02 master 定）
        try {
          const tf = path.join(os.homedir(), '.dsh', 'yuyu', 'tasks.json')
          const tj = JSON.parse(fs.readFileSync(tf, 'utf8'))
          const items = Array.isArray(tj.items) ? tj.items : (tj.items = [])
          const id = 't-pick-bike'
          const t = items.find((x) => x.id === id)
          const title = `去 ${spot} 取车（充上电就先走，去附近吃饭/办事，电够了再回来）`
          if (t) { t.title = title; t.done = false } else { items.push({ id, title, due: '', done: false, note: '2026-12-02 master 定：充电不干等' }) }
          fs.writeFileSync(tf, JSON.stringify(tj, null, 2), 'utf8')
        } catch {}
        return await callMcpTool('world_go', { place: spot, by: 'ebike' })
      }
      const order = (text.match(/order-\d+/g) || [])[0]
      if (order) {
        try { const w0 = readWake(); w0.noWorkRounds = 0; saveWake(w0) } catch {}
        log(`自动干活：能接 ${order}，接上`)
        return await callMcpTool('world_do', { id: order })
      }
      const wake = readWake()
      // 连着几轮扫接单点都没捞到单（2026-12-03）：0=刚接过单，越大越说明真没活；娱乐就看这个数
      const noWorkRounds = Number(wake.noWorkRounds || 0)
      // 自动卖东西（2026-12-03 master 定）：没单先看 profile，鲜鱼先去卖
      const sold = await autoSellStep({ text, log })
      if (sold) return sold
      // 自动卖废品（2026-12-03 master 定）：模块化到 lib/scrap.mjs；鱼卖完才轮到废品，
      // 还得先扫过接单点没单（rounds≥1）、回收站开着（08:00–18:00）、电 ≥30%、手上有活不跑
      const scrapped = await autoScrapStep({ text, log, rounds: noWorkRounds })
      if (scrapped) return scrapped
      // 娱乐（2026-12-03 master 定）：模块化到 lib/fun.mjs；赚钱排最前、娱乐排最后——
      // 连着两轮扫点都没单才轮到摆摊（赚钱）> 看电影 > 彩票只问价不买
      if (noWorkRounds >= 2) {
        const played = await funStep({ text, log })
        if (played) {
          wake.noWorkRounds = 0
          saveWake(wake)
          return played
        }
      }
      // 就近省电：按所在区挑接单点（判区/挑点都在 lib/travel.mjs 的 pickOrderSpot 里）
      const here = (text.match(/你在[：:]\s*([^\n]+)/) || [])[1] || ''
      const pick = pickOrderSpot({ here, bat, cursor: wake.autoJobCursor })
      wake.autoJobCursor = pick.cursor
      // 这一轮扫过接单点、没捞到单（废品/娱乐的门槛就看这个数）
      wake.noWorkRounds = noWorkRounds + 1
      saveWake(wake)
      log(`自动干活：没单，在${pick.zone || '不认识的地方'}，电 ${bat || '?'}%，去 ${pick.place} 看（同区优先）`)
      return await callMcpTool('world_go', { place: pick.place, by: 'ebike' })
    } catch (e) {
      log('自动干活失败：' + (e && e.message ? e.message : e))
      return null
    }
  }

  return { autoJobCycle: runAutoJobCycle }
}
