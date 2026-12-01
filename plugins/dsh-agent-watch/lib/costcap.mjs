/**
 * dsh-agent-watch · 子代理单任务费用熔断（2026-11-30 master 定）
 *
 * 规则：
 *   - 单个子代理累计花费到 costWarnCny（默认 ¥1.2）：只往主会话提一条醒，不停；
 *   - 到 costCapCny（默认 ¥2）：中断这个子代理，注入一条「花了多少 + 最后在做什么」，
 *     并往 cost-cap.log 追一行；
 *   - 拿不到费用（没有账本 / 读失败）：不报错、不误停，只按「费用未知」放过。
 *
 * 这个文件是纯计算模块：不读文件、不碰宿主会话，费用、最后几步、中断动作都由
 * 调用方通过 deps / 参数注入。这样 selftest 不用装 DSH 也能把三条路都跑一遍。
 */

export const COSTCAP_DEFAULTS = Object.freeze({
  /** 关掉整个熔断：config.costCap === false */
  enabled: true,
  costCapCny: 2,
  costWarnCny: 1.2,
})

function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/**
 * 归一化费用熔断配置。也认 dshAgentWatch 子对象里的同名键。
 * 阈值非法回退默认值；warn 不小于 cap 时压到 cap 的 60%，保证「先提醒后停」。
 */
export function normalizeCostConfig(config = {}) {
  const merged = {
    ...(config !== null && typeof config === 'object' ? config : {}),
    ...(config?.dshAgentWatch !== null && typeof config?.dshAgentWatch === 'object' ? config.dshAgentWatch : {}),
  }
  const cap = positive(merged.costCapCny, COSTCAP_DEFAULTS.costCapCny)
  const rawWarn = positive(merged.costWarnCny, COSTCAP_DEFAULTS.costWarnCny)
  const warn = rawWarn >= cap ? cap * 0.6 : rawWarn
  return {
    enabled: merged.costCap !== false,
    costCapCny: cap,
    costWarnCny: warn,
  }
}

function yuan(n) {
  return `¥${Number(n).toFixed(2)}`
}

/**
 * 判断一个在跑的子代理要不要提醒 / 停。
 *
 * @param {{id?:string,name?:string,parentId?:string,rootId?:string,since?:number}} agentRecord
 * @param {{config?:object,getSpent?:(record:object,)=>Promise<{spentCny?:number,source?:string}|number>|({spentCny?:number,source?:string}|number),steps?:object[]}} [deps]
 * @returns {Promise<{ok:boolean,spentCny:number|null,level:'ok'|'warn'|'stop',reason:string,source:string}>}
 *   ok=false 只表示「该停了」，不代表出错；拿不到费用时恒为 ok:true / level:'ok'。
 */
export async function checkSubagentCost(agentRecord, deps = {}) {
  const record = agentRecord !== null && typeof agentRecord === 'object' ? agentRecord : {}
  const config = normalizeCostConfig(deps?.config ?? {})
  const out = { ok: true, spentCny: null, level: 'ok', reason: '', source: 'none' }

  if (!config.enabled) {
    out.reason = 'cost-cap-disabled'
    return out
  }

  let spent
  try {
    const got = typeof deps?.getSpent === 'function' ? await deps.getSpent(record) : undefined
    if (typeof got === 'number') {
      spent = got
      out.source = 'number'
    } else if (got !== null && typeof got === 'object') {
      spent = got.spentCny
      out.source = typeof got.source === 'string' && got.source !== '' ? got.source : 'object'
    }
  } catch (error) {
    // 查费用失败：不报错、不误停，交给调用方记日志。
    out.reason = `cost-lookup-failed: ${error?.message ?? error}`
    return out
  }

  if (typeof spent !== 'number' || !Number.isFinite(spent) || spent < 0) {
    out.reason = 'cost-unavailable'
    return out
  }

  out.spentCny = spent
  if (spent >= config.costCapCny) {
    out.ok = false
    out.level = 'stop'
    out.reason = `spent ${yuan(spent)} >= cap ${yuan(config.costCapCny)}`
    return out
  }
  if (spent >= config.costWarnCny) {
    out.level = 'warn'
    out.reason = `spent ${yuan(spent)} >= warn ${yuan(config.costWarnCny)}`
    return out
  }
  out.reason = `under ${yuan(config.costWarnCny)}`
  return out
}

/**
 * 用插件里已在用的那套中断方式（interrupt / abort / cancel 依次试，见 index.js
 * 重复检测那段），不要另造。返回实际用上的方法名，没有可用方法时返回 ''。
 */
export async function interruptAgent(agent, reason = 'cost cap reached by dsh-agent-watch') {
  if (agent === null || typeof agent !== 'object') return ''
  for (const method of ['interrupt', 'abort', 'cancel']) {
    try {
      if (typeof agent[method] !== 'function') continue
      const ret = agent[method](reason)
      if (ret !== null && typeof ret?.then === 'function') await ret.catch(() => {})
      return method
    } catch {
      // 换下一个方法
    }
  }
  return ''
}

/** 把「最后几步」整理成短摘要数组；拿不到就空数组，由调用方补一句说明。 */
export function summarizeSteps(steps, limit = 6) {
  const list = Array.isArray(steps) ? steps.slice(-Math.max(1, limit)) : []
  const parts = []
  for (const step of list) {
    if (typeof step === 'string') {
      if (step.trim() !== '') parts.push(step.trim())
      continue
    }
    if (step === null || typeof step !== 'object') continue
    const name = typeof step.tool === 'string' ? step.tool : typeof step.name === 'string' ? step.name : ''
    const detail = typeof step.detail === 'string' ? step.detail : ''
    if (name !== '') parts.push(detail !== '' ? `${name}(${detail})` : name)
  }
  return parts
}

/**
 * 生成要注入主会话的文案。level 为 warn / stop。
 * steps 是 summarizeSteps 的结果；stop 时拿不到就明说拿不到，不编。
 */
export function formatCostMessage({ record, level, spentCny, config, steps = [], stoppedWith = '' } = {}) {
  const cfg = config ?? normalizeCostConfig({})
  const name = typeof record?.name === 'string' && record.name !== '' ? record.name : record?.id ?? '(未知子代理)'
  if (level === 'warn') {
    return `[子代理看护·费用] 子代理「${name}」已花 ${yuan(spentCny)}（提醒线 ${yuan(cfg.costWarnCny)}，上限 ${yuan(cfg.costCapCny)}），注意。`
      + '还在跑、没停；先看它是不是在空转或反复重试。'
  }
  const list = Array.isArray(steps) ? steps.filter((s) => typeof s === 'string' && s !== '') : []
  const tail = list.length > 0 ? list.join(' → ') : '（拿不到工具记录，只能到会话 id）'
  const stopNote = stoppedWith !== '' ? `已停（${stoppedWith}）` : '没找到中断接口，没停成——需要你手动停'
  return `[子代理看护·费用] 子代理「${name}」花了 ${yuan(spentCny)}（上限 ${yuan(cfg.costCapCny)}），${stopNote}。`
    + `最后在做什么：${tail}。查一下是卡住还是在空转，要接着干就自己接手，别原样重跑。`
}
