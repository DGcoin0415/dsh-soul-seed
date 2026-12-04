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
  if (toolName === 'world_go') {
    const place = String((args && args.place) || '').trim()
    const homeish = /^(home|jia|家|银杏里)$/.test(place)
    if (place && !homeish && text && !text.includes(place)) {
      return { blocked: true, message: `地点「${place}」不在最近一次 world_now 里：先 world_now 看一眼地名再发，别拿猜的 id 发命令` }
    }
  }
  // 2) 累了/病了：不跑远
  if ((tired || sick) && toolName === 'world_go' && FAR_PLACES.test(argsStr)) {
    const spot = (argsStr.match(FAR_PLACES) || [])[0] || '远点'
    return { blocked: true, message: `身体${sick ? '不舒服' : '累'}，别往${spot}跑` }
  }
  return { blocked: false }
}
