// 轨道（2026-12-12 master 定）：把「我为什么选它、下一步做什么」排成有序步骤，写进 wake.track。
// 每个动作成功就标记那一步 done，下一拍直接做下一步——不再靠临时想、也不反复试错。
//
// track 结构：[{ i, action:'go'|'do', place, id, text, state:'pending'|'doing'|'done'|'failed' }]

/** 从一句交代里拆步骤：支持「→」「；」「1.2.」和常见顺序词。 */
export function parseTrack(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (!t) return []
  let parts = t.split(/\s*(?:→|->|；|;|\n)\s*/).filter(Boolean)
  if (parts.length <= 1) parts = t.split(/\s*(?:，然后|再|接着|，之后|、)\s*/).filter(Boolean)
  return parts.map((p, i) => ({ i: i + 1, text: p.trim(), state: 'pending', action: guessAction(p) })).filter((p) => p.text)
}

function guessAction(s) {
  const t = String(s)
  if (/^(去|到|回|前往|赶去)/.test(t)) return 'go'
  if (/^(做|吃|喝|买|卖|钓|浇|洗|睡|看|读|扔|存|拿|交|上工|找)/.test(t)) return 'do'
  return 'auto'
}

/** 当前该做的那一步（第一个没做完的）。 */
export function currentStep(track) {
  const list = Array.isArray(track) ? track : []
  return list.find((s) => s && s.state !== 'done' && s.state !== 'failed') || null
}

/** 标记某一步的状态，并自动把前面的算完。 */
export function advance(track, i, state = 'done') {
  const list = Array.isArray(track) ? track : []
  for (const s of list) {
    if (!s) continue
    if (s.i < i && s.state !== 'done') s.state = 'done' // 前一步没标也当过了
    if (s.i === i) s.state = state
  }
  return list
}

/**
 * 2026-12-12 master 定：哪一步加晚了/做晚了，后面的 pending 步骤整体顺延，别挤在一起冲突。
 * @param {Array} track 轨道
 * @param {number} afterI 从哪一步之后开始顺延
 * @param {number} minutes 顺延多少分钟
 */
export function shiftAfter(track, afterI, minutes) {
  const m = Number(minutes)
  if (!Number.isFinite(m) || m === 0) return track
  for (const s of Array.isArray(track) ? track : []) {
    if (s && s.i > afterI && s.state === 'pending' && Number.isFinite(Number(s.at))) {
      s.at = Number(s.at) + m
    }
  }
  return track
}

/**
 * 2026-12-19 补：回执到了推进轨道（之前 advance() 没人调用，步永远 pending）。
 * 纯函数：给最新 world_now 文本，若当前步的 go 已经「到了」（文本出现到达/到家/你在：某地 且不在路上）就当 done；
 * do 步出现「做了/做完了/完成了」也当 done。返回 { track, cursor, advanced }。拿不准（还在路上）不动。
 */
export function advanceTrackByNow(track, nowText) {
  const list = Array.isArray(track) ? track : []
  const cur = currentStep(list)
  if (!cur) return { track: list, cursor: 0, advanced: false }
  const t = String(nowText || '')
  if (!t) return { track: list, cursor: cur.i, advanced: false }
  const onRoad = /在路上|去[^\n]{0,12}的路上/.test(t)
  const arrived = /到达：|到了[^\n]{0,10}楼下|到家/.test(t) || (/你在：/.test(t) && !onRoad)
  const action = cur.action || guessAction(cur.text)
  let done = false
  if (action === 'go' && arrived && !onRoad) done = true
  if (action === 'do' && /(做了|做完了|完成了|结束了|吃完了|洗完了|洗完|已经到了)/.test(t)) done = true
  if (!done) return { track: list, cursor: cur.i, advanced: false }
  advance(list, cur.i, 'done')
  const next = currentStep(list)
  return { track: list, cursor: next ? next.i : 0, advanced: true }
}

/** 给时间轴用的一行。 */
/**
 * 2026-12-20（goal ⑦ 线程=轨道 第一步）：步上可以带「下一步动作 / 条件 / 截止」：
 *   { i, action:'go'|'do', place, id, text, state, next:{action,place,id}|null, at: 毫秒时间戳|null, cond:'电>=30'|null }
 * dueTrackStep(track, now) 返回现在该执行的那一步（当前步且到了 at、条件为空或能判真）；没到点返回 null。
 * runTrackStep(track, now) 返回 {step, call}：call 是给执行器发 world_go/world_do 的参数（action='do' 需 id；
 *   action='go' 需 place）。纯函数，不碰世界、不读文件，执行/回执标 done 由 wake-tick 的 runner 做。
 */
export function dueTrackStep(track, now = Date.now()) {
  const cur = currentStep(track)
  if (!cur) return null
  if (Number.isFinite(Number(cur.at)) && Number(cur.at) > Number(now)) return null
  if (cur.cond && /电\s*<\s*(\d+)\s*%?/.test(String(cur.cond))) {
    const need = Number(RegExp.$1)
    const m = String(cur.batteryText || '').match(/电\s*(\d+)\s*%/)
    if (m && Number(m[1]) < need) return null
  }
  return cur
}

export function trackStepCall(step) {
  if (!step) return null
  const nx = step.next && typeof step.next === 'object' ? step.next : null
  const action = (nx && nx.action) || step.action
  const place = (nx && nx.place) || step.place
  const id = (nx && nx.id) || step.id
  if (action === 'go' && place) return { tool: 'world_go', args: { place } }
  if (action === 'do' && id) return { tool: 'world_do', args: { id } }
  return null
}

export function trackLine(track) {
  const list = Array.isArray(track) ? track : []
  if (!list.length) return ''
  list.length = list.length
  const cur = currentStep(list)
  // 每段开头直接写「哪一步 / 共几步」，谁也别再猜
  return `【轨道】${cur ? `${cur.i}/${list.length} ${cur.text}` : `全部做完（${list.length} 步）`}`
}
