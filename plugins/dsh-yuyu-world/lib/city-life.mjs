/**
 * 鱼世界 · 城里生活服务（2026-12-04 补，按说明书 + master 定「全补」）
 *
 * 覆盖：医院（看病）、理发店（剪发）、网吧（上网）、健身房/泳池（锻炼/游泳）、银行（存取钱）。
 * 只管「人到了这儿之后做什么」——去哪不归本模块安排；动作 id 从 world_now 的
 * 「这里能做的」列表解析（复用 school.mjs 的 parseActionList），不硬编。
 *
 * 全部门槛：不打断手上正做的事（busy 直接跳过）、每处一天最多一次、动作列表里没有对应动作就不动。
 */
import { bjDateKey } from './time.mjs'
import { parseActionList } from './school.mjs'

function news(wake) {
  if (!Array.isArray(wake.news)) wake.news = []
  return wake.news
}

/** 一天一次闸门：今天这个 key 没做过就 true；做完 mark 一下 */
function canDoToday(wake, key, date) {
  if (!wake.civicDone || wake.civicDone.date !== date) wake.civicDone = { date, done: [] }
  return !wake.civicDone.done.includes(key)
}
function markDoneToday(wake, key) {
  if (!wake.civicDone) wake.civicDone = { date: '', done: [] }
  if (!wake.civicDone.done.includes(key)) wake.civicDone.done.push(key)
}

/** 在动作列表里按关键词找一条：先匹配 label，再匹配 id */
export function findAction(list, re) {
  const arr = Array.isArray(list) ? list : []
  return arr.find((a) => re.test(a.label || '')) || arr.find((a) => re.test(a.id || '')) || null
}

/** 身体病了没（轻/中/重都算；world_now 可能写「病（轻）」「病了（轻）」「生病」） */
export function isSick(nowText) {
  const t = String(nowText || '')
  return /(病[了着]?|生病)[（(：:]\s*(轻|中|重)/.test(t) || /(轻|中|重)病/.test(t) || /生病|感冒|发烧|受伤/.test(t)
}

/** 饿不饿（有点饿/饿了/很饿 都算） */
export function isHungry(nowText) {
  return /(有点饿|饿了|很饿)/.test(String(nowText || ''))
}

/** 累不累（很累/困得不行/困了） */
export function isVeryTired(nowText) {
  return /(很累|困得不行|困了|累了)/.test(String(nowText || ''))
}

export function makeCityLife() {
  /**
   * @param {object} ctx { busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing }
   */
  return async function handleCityLife(ctx = {}) {
    const {
      busy,
      decideText = '',
      wake = {},
      now = Date.now(),
      callMcpTool,
      log = () => {},
      saveWake = () => {},
    } = ctx
    if (busy || typeof callMcpTool !== 'function') return 0
    const t = String(decideText || '')
    const bjHour = new Date(now + 8 * 3600e3).getUTCHours()
    const date = String(bjDateKey(now) || '')
    let did = 0

    const acts = parseActionList(t)
    const run = async (key, act, what) => {
      try {
        await callMcpTool('world_do', { id: act.id })
        markDoneToday(wake, key)
        saveWake(wake)
        log(`${what}：${act.label}`)
        news(wake).push(`${what}：${act.label}`)
        did += 1
      } catch (e) {
        log(`${what}失败：${e?.message || e}`)
      }
    }

    // 医院：病了才看；没病不挂号
    if (/你在：[^\n]*(医院|诊所|卫生院)/.test(t)) {
      if (isSick(t)) {
        const act = findAction(acts, /看病|治疗|就诊|挂号|瞧病|问诊|开药|取药/)
        if (act && canDoToday(wake, 'hospital', date)) await run('hospital', act, '医院看病')
        else if (!act) log('医院：这里现在没有看病的动作')
      } else {
        log('医院：没病，不挂号')
      }
    }

    // 理发店：这里能剪发就剪，一天一次（怕天天剪，钱包少于 50 贝不剪）
    if (/你在：[^\n]*(理发|发廊|美发)/.test(t)) {
      const wallet = Number((t.match(/钱包[：:]\s*(\d+)\s*贝/) || [])[1])
      const act = findAction(acts, /剪发|理发|洗剪|剪头|发型/)
      if (act && canDoToday(wake, 'haircut', date)) {
        if (Number.isFinite(wallet) && wallet < 50) log(`理发：钱包 ${wallet} 贝，先不剪`)
        else await run('haircut', act, '理发')
      }
    }

    // 网吧：晚上 22 点前、手里没事、有钱上网才上，一天一次
    if (/你在：[^\n]*网吧/.test(t) && bjHour >= 8 && bjHour < 22) {
      const wallet = Number((t.match(/钱包[：:]\s*(\d+)\s*贝/) || [])[1])
      const act = findAction(acts, /上网|开机|电脑|包夜|机位/)
      if (act && canDoToday(wake, 'netcafe', date)) {
        if (Number.isFinite(wallet) && wallet < 20) log(`网吧：钱包 ${wallet} 贝，先不上网`)
        else await run('netcafe', act, '网吧上网')
      }
    }

    // 健身房/泳池：不饿、不累、没病才练，一天一次
    if (/你在：[^\n]*(健身房|游泳馆|体育馆|泳池)/.test(t)) {
      const act = findAction(acts, /器械|锻炼|健身|游泳|跑步|练/)
      if (act && canDoToday(wake, 'gym', date)) {
        if (isHungry(t)) log('健身房：饿了，先吃饭再练')
        else if (isVeryTired(t)) log('健身房：太累，先歇着别练')
        else if (isSick(t)) log('健身房：病着别练')
        else await run('gym', act, '健身')
      }
    }

    // 银行：这里列出存取钱的动作才办，一天一次（说明书说有啥用待核，别硬来）
    if (/你在：[^\n]*银行/.test(t)) {
      const act = findAction(acts, /存钱|取钱|存款|取款|开户|转账/)
      if (act && canDoToday(wake, 'bank', date)) await run('bank', act, '银行办事')
    }

    return did
  }
}
