/**
 * 鱼世界 · 动作执行链（2026-12-05 master 定）
 *
 * 「按动作顺序排代码」：一件事从想到到做成，中间是物理步骤链，每一步都要判断，
 * 缺哪步补哪步，不能跳。车只是其中一环——吃饭、上班、钓鱼、送单、买东西、睡觉各有各的链。
 *
 * 这里只做「链上检查」：给任务类型 + 当前状态，返回这条链和缺的步骤，由调用方发命令。
 */

import { bikeIsHere } from './travel-by.mjs'
import { BAT } from '../../../im/shared/lib/thresholds.mjs'

/** 从 world_now 文本里取「你在」，取不到返回 ''。 */
export function placeOf(text) {
  const m = String(text || '').match(/你在：([^\n·]+)/)
  return m ? m[1].trim() : ''
}

/** 从 world_now 文本里取电动车状态行，取不到返回 null。 */
export function bikeStateOf(text) {
  const line = (String(text || '').match(/电动车：([^\n]+)/) || [])[1] || ''
  if (!line) return null
  // 2026-12-08 修（全库统一）：车在不在身边用 bikeIsHere，别只认几种写法
  const here = bikeIsHere(text)
  const where = (line.match(/停在([^（(，,\s]+)/) || [])[1] || ''
  const battery = Number((line.match(/电还有\s*(\d+)%/) || [])[1] || NaN)
  return { raw: line.trim(), here, where, battery: Number.isFinite(battery) ? battery : null }
}

/** 要出门办的事（走远路、送单、跑腿）：这种才需要取车/骑车判断。 */
export function needBikeFor(what) {
  return /送单|外卖|跑腿|去|上班|打工|钓鱼|卖|买|取|送货|拜访/.test(String(what || ''))
}

/**
 * 解析 world_go 不带 by 时列出的走法，返回 [{ by, minutes, cost }]。
 * 说明书 go 节：「不填 by 时列出这次能用的几种走法（怎么走、多久、几点到、多少钱），不出发」。
 * 2026-12-05 master 定：选花时间最少的那种。
 */
export function parseTravelOptions(text) {
  const out = []
  const s = String(text || '')
  const re = /·\s*[^\n]*?\s(walk|taxi|ebike|bike|bus|metro|subway)\s*——[^\n]*?约\s*(\d+)\s*分钟([^\n]*)/g
  let m
  while ((m = re.exec(s))) {
    // 2026-12-07 修：世界只认 subway，不认 metro——把 subway 改写成 metro 会让出发直接被
    // E_FORMAT 拒（11:21 接外卖单后就是卡在这，人一直停在面馆）。
    const by = m[1] === 'metro' ? 'subway' : m[1]
    const minutes = Number(m[2])
    const cost = Number((m[3].match(/(\d+)\s*贝/) || [])[1] || 0)
    if (Number.isFinite(minutes)) out.push({ by, minutes, cost })
  }
  return out
}

/**
 * 每类事的标准步骤链（按顺序）。只用来核对「走到哪一步、缺哪步」，
 * 具体发什么命令由调用方按当前状态定。
 *
 * 2026-12-05 master 定：链是参考不是锁——步骤可以带 optional + when，
 * 可选步子看心情和状态决定做不做（比如睡前洗不洗澡看累不累、脏不脏）。
 * 步骤写字符串 = 必走；写 { step, optional, when } = 到那步再判断。
 */
export const TASK_CHAINS = {
  deliver: {
    name: '送外卖',
    steps: ['接单', '出门穿衣', '取车', '骑车到目的地', '交给客人'],
  },
  eat: {
    name: '吃饭',
    steps: ['定去哪吃（在家做/去店）', '到店/到厨房', '点单/做饭', '吃完'],
  },
  work: {
    name: '打零工',
    steps: ['到店', '上班接活', '处理班活', '下班领钱'],
  },
  fish: {
    name: '钓鱼',
    steps: ['到水边', '挂饵', '甩竿', '咬钩收线', '卖鱼'],
  },
  buy: {
    name: '买东西',
    steps: ['到店', '看货', '买', '带走/放进柜子'],
  },
  sleep: {
    name: '睡觉',
    steps: [
      '回家',
      '洗漱',
      { step: '洗澡', optional: true, when: (s) => /有点累|很累|累|出汗|脏|热/.test(s) }, // 看心情和状态
      '换睡衣',
      '上床',
    ],
  },
  doctor: {
    name: '看病买药',
    steps: ['到药房/医院', '问诊/买药', '拿药', '吃'],
  },
}

/** 取某类任务的步骤链（不认识的任务返回空表）。 */
export function chainOf(task) {
  const c = TASK_CHAINS[String(task || '')]
  return c ? c.steps : []
}

/**
 * 出门链检查：给「现在在哪、车在哪、要干嘛」，返回要补的步骤。
 * 返回 { place, bike, steps: [{ kind, why, args }] }，调用方按顺序补发。
 */
export function outsideChainSteps({ nowText = '', target = '', errand = '' } = {}) {
  const steps = []
  const place = placeOf(nowText)
  const bike = bikeStateOf(nowText)
  const needBike = needBikeFor(errand || target)

  if (needBike && bike && !bike.here) {
    // ① 车不在身边：先走到停车点（到了再骑，别隔空骑车）
    if (bike.where) {
      steps.push({
        kind: 'fetch-bike',
        why: `车停在${bike.where}，人现在在${place || '外面'}——先走过去取车，再骑去${target}`,
        args: { place: bike.where },
      })
    }
  } else if (needBike && bike && bike.here && bike.battery != null && bike.battery < BAT.MIN_RIDE) {
    // ② 车在身边但电量太低：先充电（充电点顺路/就近）
    steps.push({
      kind: 'low-battery',
      why: `车在身边但电只剩 ${bike.battery}%，先充一会儿再跑远活`,
      args: {},
    })
  }
  return { place, bike, steps }
}

/**
 * 任务链当前缺哪步：给任务类型 + 当前状态文本，按步骤表顺序判断。
 * 只做「提示层」检查，返回 { taskName, done, missing, optional }。
 * optional 是可选步子（比如洗澡）——看心情/状态，when 条件满足才建议补。
 */
export function chainProgress(task, nowText = '') {
  const def = TASK_CHAINS[String(task || '')]
  if (!def) return { taskName: '', done: [], missing: [], optional: [] }
  const s = String(nowText || '')
  const done = []
  const missing = []
  const optional = []
  // 通用的完成信号：状态里出现「在做」「做到」「处理了」「拿到」「交给了」这类词就认为走过了
  const passed = /在做：|处理了|拿到|得到|交给了|送到|吃完了|付了|睡下|上鱼|收竿/.test(s)
  def.steps.forEach((raw, i) => {
    const step = typeof raw === 'string' ? { step: raw } : raw
    if (step.optional) {
      // 可选步子：看 when 条件（心情/状态）决定做不做
      if (!step.when || step.when(s)) optional.push(step.step)
      return
    }
    if (i === 0 || passed) done.push(step.step)
    else missing.push(step.step)
  })
  return { taskName: def.name, done, missing, optional }
}

/**
 * 中断判定（2026-12-05 master 定）：手头的事该不该为急事打断。
 * 返回 { action, why }：abort 作废 | interrupt 可打断（回来补） | finish 等做完。
 * 判断看「已干多久、还剩多久、总共多长」。
 */
export function interruptPolicy({ elapsedMin = 0, remainMin = null, totalMin = null } = {}) {
  const el = Math.max(0, Number(elapsedMin) || 0)
  const remain = remainMin == null || remainMin === '' ? null : Number(remainMin)
  const total = totalMin == null || totalMin === '' ? null : Number(totalMin)
  // ① 已经超时（跑过头了）：作废，不补做
  if (Number.isFinite(total) && total > 0 && el > total + 1) {
    return { action: 'abort', why: `已超时 ${Math.round(el - total)} 分钟，作废不再补` }
  }
  // ② 快结束：剩 5 分钟内，等它做完
  if (Number.isFinite(remain) && remain >= 0 && remain <= 5) {
    return { action: 'finish', why: `还剩 ${remain} 分钟，等做完` }
  }
  // ③ 刚开始：干了 10 分钟以内，可以打断，回来补
  if (el <= 10) {
    return { action: 'interrupt', why: `才干了 ${Math.round(el)} 分钟，可以打断，回来补` }
  }
  // ④ 干过一半了：等做完
  return { action: 'finish', why: `已经干了 ${Math.round(el)} 分钟，等做完` }
}

/**
 * 兜底：world_go 没带 by 且是出门（去家以外），补上 ebike（车在身边时）。
 * 返回新的 args（不改原对象）。
 */
export function withBikeBy({ args = {}, nowText = '', target = '' } = {}) {
  const a = { ...args }
  if (a.by) return a
  if (!target || target === 'home') return a
  const bike = bikeStateOf(nowText)
  if (bike && bike.here && (bike.battery == null || bike.battery >= BAT.MIN_UNPLUG)) {
    a.by = 'ebike'
  }
  return a
}
