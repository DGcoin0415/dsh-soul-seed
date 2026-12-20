/**
 * 鱼世界 · 被拦 / 出错之后第一步（2026-12-06 master 定）
 *
 * 原则：拦下来或报错时，必须给一句「马上该干什么」，不许原地重试、不许傻站着。
 * 依据：world_guide 的「次数和出错」（E_FORMAT/E_UNKNOWN/E_RULE/E_QUOTA/E_RATE、每日次数）、
 * 「送外卖」「时间和天气」「你自己和家」「钱和东西」各节。
 *
 * 纯函数，sim-suite 直接测。
 */
import { BAT } from '../../../im/shared/lib/thresholds.mjs'

export function nextStep({ reason = '', nowText = '' } = {}) {
  const r = String(reason || '')
  const t = String(nowText || '')
  const doing = String((t.match(/在做：([^\n]+)/) || [])[1] || '').trim()
  const where = String((t.match(/你在：([^\n]+)/) || [])[1] || '').trim()
  const pocket = String((t.match(/钱包：(\d+)\s*贝/) || [])[1] || '')
  const battery = Number((t.match(/电还有\s*(\d+)%/) || [])[1])

  // 0) 次数/速率/格式类错误（E_QUOTA / E_RATE / E_FORMAT / E_UNKNOWN）
  if (/E_QUOTA|次数用完|今天.*用完了/.test(r)) {
    return { kind: 'quota', text: '今天这项到顶了（外卖 6 单/钓鱼 20 竿/零工 4 班等），换别的事做，0 点才重置' }
  }
  if (/E_RATE|太快/.test(r)) return { kind: 'rate', text: '隔一分钟再发同一条，别连发；期间可以先做不用发的动作' }
  if (/E_FORMAT|格式/.test(r)) return { kind: 'format', text: '停手，去说明书/问人确认参数，别再照原样试（格式错误累计会被限速甚至暂停）' }
  if (/E_UNKNOWN|没有这个东西|没有这个人/.test(r)) return { kind: 'unknown', text: '这个 id/人不认得：先 world_find 或问人，确认后再发' }

  // 1) 包满（master 的例子：回家放东西再回来买）
  if (/包满|携带快满|最多 12 样|最多 5 件/.test(r + t)) {
    return { kind: 'unload', text: '先回家/找存柜把不用的 leave- 存掉，腾出位置再回来买/再捡' }
  }
  // 2) 钱不够
  if (/钱不够|贝不够|钱包不到|余额不足/.test(r)) {
    return { kind: 'money', text: `先挣一笔（外卖/零工/卖东西）或换便宜的，钱包别花到见底${pocket ? `（现在 ${pocket} 贝）` : ''}` }
  }
  // 3) 正在做不能打断的事
  if (/^正在/.test(r) || (doing && /洗澡|上班|送外卖|钓鱼|吃饭/.test(doing))) {
    return { kind: 'wait', text: `先把「${doing || '手头的事'}」做完，做完再发下一条（不原地重试）` }
  }
  // 4) 车不在身边 / 没电
  if (/电动车不在身边/.test(r)) return { kind: 'fetch-bike', text: '先回家/去停车点把车骑上，再回来接单' }
  if (/(电动车|车).{0,10}(没电|电量|不到两成|只剩)/.test(r) || (Number.isFinite(battery) && battery < BAT.CHARGE_NUDGE)) {
    return { kind: 'charge', text: '就近找车行/修车铺充电，等两成以上再跑远的' }
  }
  // 5) 菜园
  if (/没说要捉虫/.test(r)) return { kind: 'garden-other', text: '菜地没虫就不捉，改浇水/除草，或收工去下一件事' }
  if (/租到|到期/.test(r + t)) return { kind: 'garden-lease', text: '菜地到期前找柴叔续租（renew-plot），或收完这茬就不再租' }
  // 6) 地点/参数
  if (/不在最近一次 world_now/.test(r)) return { kind: 'refresh', text: '先拉一次 world_now，确认地名/编号再发' }
  if (!/到的时候[^。；;]*关着门|到了[^。；;]*关着门/.test(r) && /关门|关着门|打烊|还没开门/.test(r)) return { kind: 'closed', text: '换一家能做的，或按营业时间改到别的时候来' }
  // 7) 说话主语
  if (/主语错位/.test(r)) return { kind: 'rephrase', text: '把主语改回「咱自己」再说一遍，别原样重发' }
  // 8) 身体
  if (/不舒服|受伤|病了|发烧|起泡/.test(r + t)) return { kind: 'body', text: '先吃药/休息/回家，别接活别跑远' }
  if (/很饿|饿得/.test(t)) return { kind: 'eat', text: '先找地方吃，吃完再干活' }
  if (/很累|累得|困/.test(t)) return { kind: 'rest', text: '先歇/回家睡，重活放一放' }
  // 9) 天气/衣着
  if (/天气：.*雨|天气：.*雪|下雨|下雪|雨雪/.test(t)) return { kind: 'weather', text: '先套雨衣（衣柜有才套得上），雪天路滑别骑远' }
  if (/有点热|热得/.test(t)) return { kind: 'off-layer', text: '先脱一层/摘配件，再出门' }
  if (/有点冷|冷得/.test(t)) return { kind: 'on-layer', text: '先加一件/戴上配件，再出门' }
  // 10) 太晚
  if (/22 点|太晚|晚上/.test(r)) return { kind: 'home', text: '往家走，今晚不再接出门的活' }
  // 兜底
  return { kind: 'replan', text: `换一条路：先拉 world_now（现在在${where || '外面'}）看能做什么，再挑一件发出去` }
}
