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
import { bikeIsHere } from './travel-by.mjs'
import { inDeliveryWindow } from './delivery-window.mjs'

export function guardCall(toolName, args, ctx = {}) {
  const { now = Date.now(), lastNowText = '', lastNowAt = 0, lastCastAt = 0 } = ctx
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
  // 0.5) 2026-12-07 master 定（堵「饵没补够就下竿」）：下竿前先数手上饵+窝料，不够 20 竿先拦，
  //      先去渔具店补三种不同钓饵再钓——别钓两竿就断饵。
  if (toolName === 'world_do' && /^cast-/.test(String((args && args.id) || ''))) {
    const baitNums = [...text.matchAll(/cast-bait-[a-z-]+[^\n]*?还剩\s*(\d+)/g)].map((m) => Number(m[1]))
    const chumNums = [...text.matchAll(/chum-[a-z-]+[^\n]*?还剩\s*(\d+)/g)].map((m) => Number(m[1]))
    const total = baitNums.reduce((a, b) => a + b, 0) + chumNums.reduce((a, b) => a + b, 0)
    const atTackle = /你在：潮信渔具/.test(text)
    if (baitNums.length && total < 20 && !atTackle) {
      return { blocked: true, message: `手上饵+窝料只够 ${total} 竿，不够 20 竿：先去潮信渔具补三种不同钓饵再下竿` }
    }
  }
  // 0.6) 2026-12-07 master 定：竿刚甩下去（5 分钟内），先把这竿钓完再走——除非手上有外卖单。
  if (toolName === 'world_go' && lastCastAt && now - Number(lastCastAt) < 5.5 * 60_000 && !/手上的外卖/.test(text)) {
    return { blocked: true, message: '刚甩竿还没到 5 分钟，把这竿钓完再走（别把竿一扔就跑）' }
  }
  // 0.7) 2026-12-07 master 定（吃饭时间长了就先别吃）：手上有外卖单时，别点耗时的吃的/长活——
  //      一顿海鲜 40 分钟、学晒鱼干 30 分钟都别点；要点就点 20 分钟能打包的烧烤、5 分钟的汽水，先送单。
  if (toolName === 'world_do' && /手上的外卖/.test(text)) {
    const id = String((args && args.id) || '')
    if (/^(seafood-meal|learn-dried)/.test(id)) {
      return { blocked: true, message: '手上有外卖单，别点 30–40 分钟的长饭：点 20 分钟能打包的烧烤或 5 分钟的汽水，先送单' }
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
  // 2026-12-07 master 定（堵「出门看单忘了车」）：去外卖店看单之前先看车在不在身边，
  // 车停在家楼下就先回家取车——09:52 白跑一趟大学城站，到包子铺门口才发现没车。
  // 真打算走路去（吃饭/顺路）就在 by 里明写 walk，这条不拦。
  // 必须排在地点闸前面：人在路上时 world_now 不列附近地点，地点闸会先拦下再放行，轮不到这条。
  if (toolName === 'world_go') {
    const place = String((args && args.place) || '').trim()
    const DELIVERY_SPOTS = /^(zaochun-buns|canteen|snack-street|hongtang-mlt|rongxia-rice|res-kitchen)/
    const byWalk = String((args && args.by) || '') === 'walk'
    const mealWindow = inDeliveryWindow(min)
    const carMsg = carNotAround(text)
    if (DELIVERY_SPOTS.test(place) && !byWalk && !/手上的外卖/.test(text) && carMsg && mealWindow) {
      return { blocked: true, message: `去 ${place} 看外卖单前先取车：电动车${carMsg}——先 world_go 回家楼下骑车，真走路就在 by 里填 walk` }
    }
  }
  // 2.4) 人在屋里，跨区 world_go：不在这儿拦——由 mcp-call 先补一步 downstairs 再发（2026-12-08 master 定）。
  //      早上 07:30–07:51 连着几次在家直接发去面馆，命令全落空，人一直杵在厨房。
  // 2.5) 区不是地点（2026-12-07 修：去取车把「住宅区」当目的地，白走 56 分钟）。
  //      world_go 的 place 只能填具体地点或 home/银杏里；区名一律拦下，提示改填。
  if (toolName === 'world_go') {
    const place = String((args && args.place) || '').trim()
    const AREA_ONLY = /^(residential|oldtown|seaside|north|住宅区|老城区|海滨区|北山区)$/
    if (AREA_ONLY.test(place)) {
      return { blocked: true, message: `「${place}」是大区不是地点：回家填 home（或银杏里），去某家店填那家店的 id，别拿区名当目的地` }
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
  // 2026-12-06 修：状态文本超过 5 分钟就当过期，别拿旧位置拦（今天车骑到门口了还拦）。
  // 2026-12-07 修：世界时间和真实时钟对不齐（世界慢十几分钟），改用「上次拉 world_now 的时刻」
  // 判新鲜度；拿不到 lastNowAt 才退回看文本里那行时间。
  // 2026-12-07 把这段抽出来复用（下面去看单的 world_go 也要用）。
  function carNotAround(worldText) {
    let staleCar = false
    if (Number(lastNowAt) > 0) {
      staleCar = now - Number(lastNowAt) > 5 * 60_000
    } else {
      const mtG = String(worldText || '').match(/^\s*\d{2}-\d{2}\s*周.\s*(\d{1,2}):(\d{2})/)
      if (mtG) {
        const bjG = new Date(now + 8 * 3600e3)
        const agoG = bjG.getUTCHours() * 60 + bjG.getUTCMinutes() - (Number(mtG[1]) * 60 + Number(mtG[2]))
        if (agoG > 5 && agoG < 24 * 60) staleCar = true
      }
    }
    const carLine = (String(worldText || '').match(/电动车：[^\n]*/) || [''])[0]
    // 2026-12-07 修：人在家（客厅/楼下）都算「车就在脚边」——出去顺手就骑，不拦。
    // 10:19 人在银杏里楼下、车就在旁边，却因为 lastNowText 还停在上一条「家·客厅」被拦。
    const atHomeNow = /你在：(家(?![·\w])|家 ·|银杏里)/.test(String(worldText || ''))
    if (atHomeNow) return ''
    // 2026-12-08 修（全库统一）：车在不在身边用 bikeIsHere——车停在当前这家店就算在身边；
    // 原来只认「停在家/别/学校/公司」，车停店里也被当成没带。
    if (!staleCar && carLine && !bikeIsHere(String(worldText || ''))) {
      return carLine.replace('电动车：', '').slice(0, 16)
    }
    return ''
  }
  if (toolName === 'world_do' && /"id"\s*:\s*"order-/.test(argsStr)) {
    // 2026-12-08 master 定：车在家楼下（电够）可以正常接单，接完先回家取车再送；
    // 以前一律拦「没车别接」，结果漏单。只有车停在别处、拿不准时才算没车。
    const carMsg = carNotAround(text)
    const carAtHome = /电动车[：:][^\n]*停在家楼下/.test(String(text || ''))
    if (carMsg && !carAtHome) {
      return { blocked: true, message: '电动车不在身边（' + carMsg + '），先回家骑上车再接外卖' }
    }
  }
  // 2026-12-06 修（09:08 菜园盲发被拒：world_do bug → 「地里没看见虫」）：
  // 菜园动作先对上菜地那行——没说要捉虫就别发，白费一次还攒错。
  // 2026-12-09 修（看窄）：虫其实写在「N 号畦：…」那几行里，不在「菜地：」那行；
  // 原来只看菜地行，3 号畦明明有青虫也被拦（今早 09:12 连拦两次）。现在扫全部畦行 + 菜地行。
  if (toolName === 'world_do' && args && typeof args === 'object') {
    const id = String(args.id || '')
    const gtext = String(text || '')
    const garden = (gtext.match(/菜地：[^\n]*/) || [''])[0]
    const beds = gtext.split(/\r?\n/).filter((l) => /号畦[:：]/.test(l)).join('\n')
    if (id === 'bug' && (garden || beds) && !/虫/.test(`${garden}\n${beds}`)) {
      return { blocked: true, message: '菜地那行没说要捉虫，先看一眼世界状态再发' }
    }
  }
  // 2026-12-06 修（「锅里都塞不下了」）：说吃不下的时候主语容易甩到锅碗上——
  // 说出口的对象错位，读起来就不是人话。发 world_say 前先拦一下这类。
  if (toolName === 'world_say' && args && typeof args === 'object') {
    const t = String(args.text || args.content || '')
    // 2026-12-06 master 定：两个方向都拦。
    // 正向——物品当主语 + 人的状态/动作（锅塞不下、袋子吃饱了、鱼竿累了）。
    const OBJ_FWD = '(锅|碗|盆|盘|杯|壶|桌|椅|床|车|竿|袋|包|冰箱|菜|鱼|饭|手机|电脑|伞|门|窗|灯|鞋|衣|被|水|茶|酒|面|肉|店|摊|票)'
    const HUMAN_STATE = '(塞不下|装不下|吃不下|吃饱|饿了|困了|累了|睡着|走不动|跑不动|钓到|赚了|亏了|开心|难过|高兴|生气|偷懒|发呆)'
    if (new RegExp(OBJ_FWD + '[里子]?[^，。！？\\n]{0,6}' + HUMAN_STATE).test(t)) {
      return { blocked: true, message: '主语错位了：状态是咱自己的，不是锅碗物品的（该说「咱肚子塞不下了」）——改一句再发' }
    }
    // 反向——人的主语 + 物品专属状态（咱馊了、咱过期了、咱漏水了、咱爆胎了）。
    // 2026-12-06 修误伤：「咱的手机没电了」「咱的车爆胎了」是人话，带「的」就放行。
    const HUMAN_SUBJ = '(咱|我|你|他|她|大家|老板|阿饱)'
    const OBJ_STATE = '(馊|霉|碎了|断了|漏水|漏气|烧坏|过期|没油|没电|生锈|短路|爆胎|凉了)'
    const rev = t.match(new RegExp(HUMAN_SUBJ + '([^，。！？\\n]{0,4})' + OBJ_STATE))
    // 2026-12-06 再修误伤：中间夹着物品名（手机/车/饭/菜/奶/水）就是人话——「咱手机没电了」「咱车爆胎了」该放；
    // 只有中间是空的或纯程度词（真/好/太/有点）才算把物品状态安到人身上（咱馊了、咱真过期了）。
    const mid = String(rev?.[2] || '')
    const hasObjNoun = /(手机|车|饭|菜|奶|水|电瓶|电池|冰箱|门|窗|灯|鞋|衣|锅|碗|竿|袋)/.test(mid)
    if (rev && !mid.includes('的') && !hasObjNoun) {
      return { blocked: true, message: '主语错位了：这状态是东西的，不是人的（该说「手机没电了」「车爆胎了」）——改一句再发' }
    }
  }
  return { blocked: false }
}
