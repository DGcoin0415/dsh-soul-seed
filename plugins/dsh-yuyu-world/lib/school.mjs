/**
 * 鱼世界 · 驾校（2026-12-04 补，按说明书 driving 节）
 *
 * 稳途驾校（北山区坡前街，08:00–18:00，地图上写「学车」）。
 * 说明书动作：报名 880（含四科课程和每科第一次考试）、上课 lesson（一天最多 2 节）、
 * 考试 exam（每科一天一回，补考 100 贝）、加练 practice（科目二/三 50 贝一节）、
 * 刷题 drill（在家也能 free）。
 *
 * 两条硬规矩（2026-12-04 master 定）：
 *  - 报名 880、加练/补考这类花钱的，插件只往 news 推一句提醒，不动手——大件和报名由 master 定；
 *  - 动作 id 一律从 world_now 的「这里能做的」列表解析，不硬编。
 */
import { bjDateKey } from './time.mjs'

/**
 * world_now 的「能做的」列表项：「· 说明文字 动作id」→ [{ label, id }]
 * 也兼容单个词的 id（如 drill）。只认以「·」开头的列表行，避免把正文别的英文词当动作。
 */
export function parseActionList(nowText) {
  const out = []
  const t = String(nowText || '')
  const re = /·\s*([^\n]+?)\s+([a-z][a-z0-9-]*[a-z0-9])(?=\s|$)/g
  let m
  while ((m = re.exec(t))) {
    const label = String(m[1] || '').trim()
    const id = String(m[2] || '').trim()
    if (!label || !id) continue
    if (out.some((x) => x.id === id)) continue
    out.push({ label, id })
  }
  return out
}

/** 把驾校的动作按类别分好：报名 / 上课 / 考试 / 加练 / 刷题 */
export function classifySchoolActions(list) {
  const c = { enroll: [], lesson: [], exam: [], practice: [], drill: [] }
  for (const a of Array.isArray(list) ? list : []) {
    const s = `${a.label || ''} ${a.id || ''}`
    if (/报名|入学|缴费|enroll|signup/i.test(s)) c.enroll.push(a)
    else if (/刷题|drill/i.test(s)) c.drill.push(a)
    else if (/加练|练车|practice/i.test(s)) c.practice.push(a)
    else if (/考试|补考|exam/i.test(s)) c.exam.push(a)
    else if (/上课|教练|科目|lesson|课/i.test(s)) c.lesson.push(a)
  }
  return c
}

/** 动作 label 里带钱（报名 880、补考 100、加练 50 这类）→ 只提醒不动手 */
export function actionCosts(label) {
  const m = String(label || '').match(/([0-9]{2,4})\s*贝/)
  return m ? Number(m[1]) : 0
}

function news(wake) {
  if (!Array.isArray(wake.news)) wake.news = []
  return wake.news
}

export function makeSchool() {
  /**
   * @param {object} ctx { busy, dec, decideText, wake, now, callMcpTool, log, saveWake, markDoing }
   */
  return async function handleSchool(ctx = {}) {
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

    // 刷题（免费，在家也能做）：world_now 提示「刷题」时一天做一回
    if (/刷题/.test(t) && String(wake.schoolDrillDay || '') !== date) {
      try {
        await callMcpTool('world_do', { id: 'drill' })
        wake.schoolDrillDay = date
        saveWake(wake)
        log('驾校：刷了一套题')
        did += 1
      } catch (eD) {
        log(`驾校刷题失败：${eD?.message || eD}`)
      }
      return did
    }

    if (!/你在：[^\n]*驾校/.test(t)) return did
    if (bjHour < 8 || bjHour >= 18) {
      log('驾校：还没开门或已下班（08:00–18:00）')
      return did
    }

    const acts = classifySchoolActions(parseActionList(t))

    // 上课：一天最多 2 节（本地计数，游戏里也会拦，这里防重复）
    if (acts.lesson.length) {
      if (String(wake.schoolLessonDay || '') !== date) {
        wake.schoolLessonDay = date
        wake.schoolLessonCount = 0
      }
      const n = Number(wake.schoolLessonCount || 0)
      if (n < 2) {
        const a = acts.lesson[0]
        try {
          await callMcpTool('world_do', { id: a.id })
          wake.schoolLessonCount = n + 1
          saveWake(wake)
          log(`驾校上课：${a.label}（今天第 ${n + 1} 节）`)
          news(wake).push(`驾校上课：${a.label}`)
          did += 1
        } catch (eL) {
          log(`驾校上课失败：${eL?.message || eL}`)
        }
      } else {
        log('驾校：今天已经上满 2 节课，别再上了')
      }
    }

    // 考试：每科一天一回；label 带「补考/100 贝」的只提醒不自己花钱
    if (acts.exam.length && String(wake.schoolExamDay || '') !== date) {
      const free = acts.exam.find((a) => !/补考/.test(a.label) && actionCosts(a.label) === 0)
      if (free) {
        try {
          await callMcpTool('world_do', { id: free.id })
          wake.schoolExamDay = date
          saveWake(wake)
          log(`驾校考试：${free.label}`)
          news(wake).push(`驾校考试：${free.label}`)
          did += 1
        } catch (eE) {
          log(`驾校考试失败：${eE?.message || eE}`)
        }
      } else {
        const paid = acts.exam[0]
        const tip = `驾校：要补考了（${paid.label}，${actionCosts(paid.label) || 100} 贝），要考你说一声，咱不自己花`
        if (!news(wake).includes(tip)) {
          news(wake).push(tip)
          saveWake(wake)
          log(tip)
        }
      }
    }

    // 报名 880：只提醒，绝不动手（master 定：大件和报名别自己花钱）
    if (acts.enroll.length && String(wake.schoolEnrollTipDay || '') !== date) {
      const label = acts.enroll[0].label
      const tip = `驾校：能报名了（${label}，880 贝含四科），要报你说一声，咱不自己花`
      if (!news(wake).includes(tip)) {
        news(wake).push(tip)
        wake.schoolEnrollTipDay = date
        saveWake(wake)
        log(tip)
      }
    }

    // 加练（科目二/三，50 贝一节）：花小钱也要 master 点头，只提醒
    if (acts.practice.length && String(wake.schoolPracticeTipDay || '') !== date) {
      const label = acts.practice[0].label
      const tip = `驾校：能加练（${label}，${actionCosts(label) || 50} 贝一节），要练你说一声`
      if (!news(wake).includes(tip)) {
        news(wake).push(tip)
        wake.schoolPracticeTipDay = date
        saveWake(wake)
        log(tip)
      }
    }

    return did
  }
}
