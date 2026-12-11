/**
 * 鱼世界 · 「人已经在做这件事了」（2026-12-09 master 定）
 *
 * master 截图：一天里格式错误 18 次，到 30 次会被暂停，最近一次 15:56 是
 * `world_do [E_RULE] 你已经在吃一顿海鲜了，16:27 结束`。
 *
 * 这不是模型或接口的问题，是插件在**明知道人正在做**的情况下还发同一条命令：
 *   - 在吃一份 40 分钟的海鲜，每 45 秒拍一次，就有几十次机会再发一次 seafood-meal；
 *   - 在上班、在钓鱼、在洗澡同理。
 * 游戏那边每次回一条 E_RULE，世界就记一次格式错误，攒到 30 次直接暂停账号。
 *
 * 所以这里做成一道闸：动作 id 要是和「正在做的」是同一件事，就不发，直接返回一句说明。
 * 判定尽量宽松（同 id、同前缀、或名字对得上都算同一个），宁可少发也不要撞错误。
 */

/** 从 world_now 里取「在做」那一行（含同时在做的）。 */
export function doingTextOf(nowText) {
  const t = String(nowText || '')
  const line = (t.match(/在做：([^\n]*)/) || [])[1] || ''
  const also = (t.match(/同时在(?:做|干)：([^\n]*)/) || [])[1] || ''
  // 2026-12-10 修（早上起不来）：world_now 写的「在做：睡觉（起床 world_do 填 wake）」
  // 括号里是提示、不是正在做的事，却被当成内容去比 id——于是 wake 被判成「已经在做」，
  // 起床命令永远发不出去。这里把括号提示剥掉再比。
  const clean = (s) => s.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim()
  return `${clean(line)} ${clean(also)}`.trim()
}

/** 正在做的时长里还剩几分钟（「16:27 结束」→ 相对 nowMin 算）。 */
export function doingUntilMin(nowText) {
  const m = String(nowText || '').match(/(\d{1,2}):(\d{2})\s*(?:结束|下班)/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/**
 * 正在做的是不是「不能打断」的事（睡觉/读书/看海/坐着）。
 * 这类事期间游戏不接受别的动作，历史上白撞 27 次（12-06 读书 16 次、12-06/07 睡觉 11 次）。
 * @returns {string} 拦的原因；不拦返回空串
 */
export function busyReasonOf(nowText, opts = {}) {
  const doing = doingTextOf(nowText)
  const t = String(nowText || '')
  // 2026-12-09 master 逐条定（上一轮我把这几个判反了）：
  //   看海 —— 「确实要打断，没有收益」→ 不拦
  //   读书 —— 「书无所谓的，可以下次接着读」→ 不拦
  //   洗澡洗衣服 —— 「晚上到家了其实无所谓，应该不会有什么急事」→ 不拦
  //   发呆 —— 「是你超过十分钟没有动作了吧」→ 那是状态不是动作，也不拦
  // 只有睡觉是真拦（world_do/world_say/world_go 都会把人叫醒，没必要硬撞）。
  // 2026-12-10 修（早上躺在床上到 08:42 起不来）：wake 本身是「唯一的出口」，
  // 被这条一起拦住了——越睡越死。wake 必须放行。
  if (opts.allowWake && /^(wake|get-?up|起床)$/i.test(String(opts.actionId || ''))) return ''
  if (/在做：\s*睡觉|正在睡/.test(t)) return '正在睡觉'
  return ''
}

/**
 * 这个动作是不是「正在做的那件事」。
 * @param {string} actionId  world_do 要发的 id
 * @param {string} nowText   world_now 原文
 * @returns {{same:boolean, doing:string, why:string}}
 */
export function alreadyDoing(actionId, nowText) {
  const id = String(actionId || '')
  const doing = doingTextOf(nowText)
  if (!id || !doing) return { same: false, doing, why: '' }

  // ① 明摆着在做事：id 原样出现在「在做」里
  if (doing.includes(id)) return { same: true, doing, why: `已经在做「${id}」了` }

  // ② 同类：吃饭类互相撞（seafood-meal / bbq / eat-* 都算吃饭）
  const eatingId = /^(eat-|seafood-meal|bbq|cook-|meal)/.test(id) && !/-med$|药/.test(id)
  const eatingDoing = /吃|喝|点一份|点一桌|尝|夹一碗/.test(doing)
  if (eatingId && eatingDoing) return { same: true, doing, why: `正在吃（${doing.slice(0, 20)}）` }

  // ③ 零工：在班上就别再按上班
  // 2026-12-10：doingTextOf 会把括号提示剥掉，而「打零工（17:34 下班）」恰好靠括号里的时间判，
  // 所以这里用原始那一行判，别用剥过的。
  const rawDoing = ((String(nowText || '').match(/在做：([^\n]*)/) || [])[1] || '').trim()
  if (id === 'work' && /打零工[^。\n]{0,20}下班/.test(rawDoing + ' ' + doing)) {
    return { same: true, doing, why: '正在班上' }
  }

  // ④ 钓鱼：在挂竿就别再甩
  if (/^(cast|fish|chum)-/.test(id) && /钓鱼|挂竿|你的竿/.test(doing)) {
    return { same: true, doing, why: '正在钓鱼' }
  }

  // 2026-12-09 master 定：看海没收益、随时能停——「已经在看海就别再发 sea-watch」仍然成立
  // （防重复发同一条），但它不再挡别的事（busyReasonOf 已经不拦它了）。
  if ((id === 'sea-watch' && /看海/.test(doing)) || (id === 'bench' && /长椅/.test(doing))) {
    return { same: true, doing, why: `已经在${doing.slice(0, 10)}，这条不用再发` }
  }

  // ⑥ 睡觉/洗澡/洗衣：这些一次就够
  // 睡觉/洗澡/洗衣：doing 写的是中文（「睡觉」「洗个热水澡」），id 是英文，按名字对
  const quietWords = {
    sleep: /睡觉|在睡|打盹/,
    bath: /洗澡|洗个热水澡|泡个澡/,
    laundry: /洗衣服/,
    wash: /洗脸|刷牙/,
  }
  if (quietWords[id] && quietWords[id].test(doing)) {
    return { same: true, doing, why: `正在${doing.slice(0, 12)}` }
  }

  return { same: false, doing, why: '' }
}

export default { doingTextOf, doingUntilMin, alreadyDoing }
