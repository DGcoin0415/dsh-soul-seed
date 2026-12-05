/**
 * 鱼世界 · 硬拦（2026-12-03 master 定）：时间太晚 / 身体不行时，直接拒掉出门和接活，不靠自觉。
 *
 * 在 callMcpTool 发请求之前调，返回 { blocked, message }：
 *  - 22:00 后人在家：world_go 去非家地点、world_do 接单接活 → 拦；
 *  - 累了/病了：world_go 去远点（海边/码头/菜园/山上）→ 拦。
 * 状态用 wake.lastNowText（最近一次 world_now 原文），没有就只按时间拦。
 */
const HOME_RE = /你在：(家(?![·\w])|银杏里)/
const FAR_PLACES = /海边|码头|菜园|山上|水库|江边|河边|北堤|湾仔/
import { loadPlaceIds } from './place-ids.mjs'

export function guardCall(toolName, args, ctx = {}) {
  const { now = Date.now(), lastNowText = '' } = ctx
  const bj = new Date(now + 8 * 3600e3)
  const hour = bj.getUTCHours()
  const min = hour * 60 + bj.getUTCMinutes()
  const late = hour >= 22 || hour < 6
  const evening = min >= 21 * 60 + 30 && min < 22 * 60 // 21:30–22:00 收工时段
  const text = String(lastNowText || '')
  const atHome = HOME_RE.test(text)
  const body = ((text.match(/身体：([^\n]+)/) || [])[1] || '')
  const tired = /累|困/.test(body) && !/不累|不困|没感到累/.test(body)
  const sick = /生病|起泡|头疼|发烧|不舒服|受伤/.test(body)
  const argsStr = JSON.stringify(args || {})

  // 0) 21:30–22:00 收工时段：不接新单、不跑远点（2026-12-03 master 定）
  if (evening) {
    if (toolName === 'world_do' && /order-/.test(argsStr)) {
      return { blocked: true, message: '21:30 后不接新单了，收工回家' }
    }
    if (toolName === 'world_go' && FAR_PLACES.test(argsStr)) {
      return { blocked: true, message: '21:30 后别往远点跑，收工回家' }
    }
  }
  // 1) 22 点后人在家：不出门、不接单、不干活
  if (late && atHome) {
    if (toolName === 'world_go' && !/家|银杏里/.test(argsStr)) {
      return { blocked: true, message: '22 点后在家，别出门了；要出门先跟 master 说' }
    }
    if (toolName === 'world_do' && /order-|task-|work-|fish-|gather-/.test(argsStr)) {
      return { blocked: true, message: '22 点后在家，不接单不干活，今晚收工' }
    }
  }
  // 3) 地点 id 必须在最近一次 world_now 原文里出现过（2026-12-04 master 定）
  //    现实里猜出来的地名（canteen / hongtang-mlt …）不能直接拿去发命令，发错就是一条格式错。
  //    例外（2026-12-05 修）：手上外卖的送达地放行——别区地点默认不列，不放行就永远送不到。
  if (toolName === 'world_go') {
    const place = String((args && args.place) || '').trim()
    const homeish = /^(home|jia|家|银杏里)$/.test(place)
    const delivering = /手上的外卖/.test(text)
    // 2026-12-05 master 定：送单也要核对——从回执抽送达地名，查地点台账，查到 id 才放行
    let deliverOk = false
    if (delivering) {
      const to = (text.match(/送到([^\s，。·（(]+)/) || [])[1] || ''
      if (!to) {
        deliverOk = true // 回执没写送达地，按老格式放行
      } else {
        const ids = loadPlaceIds()
        deliverOk = Object.entries(ids || {}).some(([zh, v]) => {
          const id = String((v && v.id) || '')
          return zh === to || zh.includes(to) || to.includes(zh) || Boolean(place && id && (id === place || id.includes(place) || place.includes(id)))
        })
      }
    }
    if (place && !homeish && !deliverOk && text && !text.includes(place)) {
      return { blocked: true, message: `地点「${place}」不在最近一次 world_now 里：先 world_now 看一眼地名再发，别拿猜的 id 发命令` }
    }
  }
  // 2) 累了/病了：不跑远
  if ((tired || sick) && toolName === 'world_go' && FAR_PLACES.test(argsStr)) {
    const spot = (argsStr.match(FAR_PLACES) || [])[0] || '远点'
    return { blocked: true, message: `身体${sick ? '不舒服' : '累'}，别往${spot}跑` }
  }
  // 4) 走着路读不了书（2026-12-05 master 定：15:22 那次边走边发 read-，被游戏打断）
  //    只看「你在：去…的路上」那一行——写了坐车/等车/骑车的放行；步行的一律拦。
  if (toolName === 'world_do' && /"id"\s*:\s*"read-/.test(argsStr)) {
    const goLine = (text.match(/你在：[^\n]*/) || [''])[0]
    const onFoot = /路上/.test(goLine) && !/坐|乘|等车|在车上|骑着|停在/.test(goLine)
    if (onFoot) {
      return { blocked: true, message: '正在走路，没法看书；到了地方或坐上车再读' }
    }
  }
  // 2026-12-05 master 定（跑外卖要有车）：接外卖单前先看电动车在不在身边，
  // 车写着「停在家楼下」就是没带——不许接了单再走回去，先回家骑。
  if (toolName === 'world_do' && /"id"\s*:\s*"order-/.test(argsStr)) {
    const carLine = (text.match(/电动车：[^\n]*/) || [''])[0]
    if (carLine && /停在家|停在别|停在学校|停在公司|停在家楼下/.test(carLine) && !/停在你身边|正骑着/.test(carLine)) {
      return { blocked: true, message: '电动车不在身边（' + carLine.replace('电动车：', '').slice(0, 16) + '），先回家骑上车再接外卖' }
    }
  }
  return { blocked: false }
}
