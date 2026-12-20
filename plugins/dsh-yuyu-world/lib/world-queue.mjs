import { compactNews, remind, PRI } from './remind.mjs'
import { recordOk, hintFor } from './action-ok.mjs'
import { hasMoved } from './move-check.mjs'
import { addTimedTask, dueTimedTasks, markTimedDone } from './timed-tasks.mjs'
import { appendDecision } from './decide-log.mjs'
import { nextTrackCommand, markSent, tickDone, isAutoOk } from './track-run.mjs'
import { trackGate } from './track-gen.mjs'
// 世界命令队列（2026-12-07 从 index.js 拆出）：去重、上限、限速期排队、回执叫醒
import { noteTrace } from './traceback.mjs'
import { noteCall, budgetHint } from './tool-budget.mjs'
import { addManualTask } from './manual-tasks.mjs'
import { expireStaleRetries } from './self-heal.mjs'
import { parseUnknownCandidates, isAlreadyDone } from './err-repair.mjs'
import { SPOT_WINDOWS } from './delivery-window.mjs'
import { countIntercept } from './intercept-count.mjs'
import { isSession } from './cmd-origin.mjs'
// 2026-12-12 master 定：队列要能实时看——每次入队/出队写一份快照到 yuyu/queue.json
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const QUEUE_SNAPSHOT = path.join(os.homedir(), '.dsh', 'yuyu', 'queue.json')
import { checkAction as attCheckAction, recordFail as attRecordFail, recordOk as attRecordOk, recordSent as attRecordSent } from '../../../im/attention-guard.mjs'
function snapshotQueue(queue, lastSentAt) {
  try {
    const head = queue[0]
    const j = {
      at: Date.now(),
      size: queue.length,
      head: head ? { tool: head.toolName, args: head.argumentsObj, waitedSec: Math.round((Date.now() - (head.createdAt || Date.now())) / 1000) } : null,
      lastSentAt: lastSentAt || null,
      items: queue.slice(0, 10).map((q) => ({ tool: q.toolName, args: q.argumentsObj })),
    }
    fs.writeFileSync(QUEUE_SNAPSHOT, JSON.stringify(j, null, 1), 'utf8')
  } catch { /* 写不了就算了，不影响队列 */ }
}

// 2026-12-11 master 定：出行抢道时按这个比重要性。
// 外卖贴单店最急（有时效、直接进账）；取车是为了能跑，其次；菜园/其他居中；回家随时能回，排最后。
const DELIVERY_SPOT_IDS = [
  'oldtown-noodles', 'seafood', 'street-coffee', 'wanli', 'yuhuo',
  'milk-tea', 'canteen', 'snack-street', 'rongxia-rice', 'zaochun-buns',
]
function goPriority(place) {
  const p = String(place || '')
  if (DELIVERY_SPOT_IDS.includes(p)) return { p: 90, why: '外卖贴单店（有时效、直接进账）' }
  if (/bike-shop|repair|chehang|xiuche/.test(p)) return { p: 70, why: '取车/修车（没车就跑不了单）' }
  if (p === 'garden' || /garden/.test(p)) return { p: 60, why: '菜园（固定点，可稍后）' }
  if (p === 'home') return { p: 20, why: '回家（随时能回，最不急）' }
  return { p: 50, why: '其他' }
}

// 2026-12-11 master 定：一分钟内同一条命令最多重试 2 次，别把队列刷爆。
const _retryTimes = new Map()

export function createWorldQueue({ log, silent, sendMcpCall, isRateLimited, hasPending, readWake, saveWake }) {
const QUEUE_TIMEOUT_MS = 30_000
const QUEUE_MAX = 10
let _worldQueue = []
let _worldQueueBusy = false
let _worldQueueLastSentAt = 0
let _worldQueueInflight = null
let _lastGo = null
// 2026-12-12 master 定（治「同一类命令被反复重排、把队列堵死」）：
// 同一条命令（同 tool+同参数）15 秒内只放行一次——不管是谁（会话/插件/重试/核对）发起的，
// 都在这个唯一出口被挡；这是给所有"自己重发自己"的循环兜底，不靠每个调用点各自自觉。
const _recentSends = new Map()

function enqueueWorldCall(toolName, argumentsObj, opts = {}) {
  return new Promise((resolve, reject) => {
    // 2026-12-19 master 定（注意力计数闸 A）：同一动作连续失败 2 次硬拦
    try {
      const g = attCheckAction(toolName, argumentsObj)
      if (g && g.blocked) {
        try { log('注意力闸硬拦：' + g.reason) } catch {}
        return resolve('没发出：' + g.reason)
      }
      try { attRecordSent(toolName, argumentsObj) } catch {}
    } catch {}
    // 2026-12-18 master 定（会话优先）：会话发起的命令插到队首——在途那条回来后先发它，插件的排队动作让到后面
    const fromSession = isSession()
    try {
      const gk = toolName + '|' + JSON.stringify(argumentsObj || {})
      const last = _recentSends.get(gk) || 0
      if (Date.now() - last < 15_000) {
        try { log('同一命令 15 秒内重复，丢弃：' + gk.slice(0, 70)) } catch {}
        countIntercept('15秒重复丢弃')
        return resolve('没发出：（同一条命令刚发过，15 秒内不重复）；等 15 秒后再发，或先 world_now 看状态。')
      }
      _recentSends.set(gk, Date.now())
      if (_recentSends.size > 200) _recentSends.clear()
    } catch {}
    // 不能一个命令把排命令的表塞满（2026-12-04 master 定）：
    // ①同一条命令（同 tool + 同参数）在队里最多一条，不重复排；
    // ②队列到上限（10 条）直接拒，谁也别想一次灌满。
    const key = toolName + '|' + JSON.stringify(argumentsObj || {})
    // 2026-12-05 修（今晚连发三次去海鲜排档）：带 by 和不带 by 算两条不同的 key，
    // 于是同一目的地排了三条。同一目的地 3 分钟内只留一条，别重复跑。
    if (toolName === 'world_go') {
      // 2026-12-11 master 定（14:07 回家指令把 14:17 才吃完的饭打断）：出行别打断手上没做完的短事。
      // 只拦「在做：…（HH:MM 结束）」且还剩 3 分钟以上的；快吃完了（≤3 分钟）就让它吃完再走。
      // 去贴单店接单这类有时限的急事不拦。
      try {
        const t = String((readWake() || {}).lastNowText || '')
        const m = t.match(/在做：([^\n（(]{1,40})[（(](\d{1,2}):(\d{2})\s*结束/)
        const urgent = DELIVERY_SPOT_IDS.includes(String((argumentsObj && argumentsObj.place) || ''))
        if (m && !urgent) {
          const now = new Date(Date.now() + 8 * 3600e3)
          const endMin = Number(m[2]) * 60 + Number(m[3])
          const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes()
          const left = endMin - nowMin
          if (left > 10) {
            return reject(new Error(`「${m[1].trim()}」还剩 ${left} 分钟才完（${m[2]}:${m[3]} 结束），等它做完再走，别打断`))
          }
        }
      } catch {}
      const place = String((argumentsObj && argumentsObj.place) || '')
      // 2026-12-11 master 定（不是简单丢，是看理由挑重要的）：
      // 队列里已有一条没发的 world_go 时，按目的地判这次出行的重要性——
      // 外卖贴单店（有时效、有钱）> 取车 > 菜园 > 其他 > 回家（随时能回，最不急）。
      // 新的更重要就顶掉旧的，并记下「谁顶了谁、为什么」；同级保留先来的。
      const goInQueue = _worldQueue.find((j) => j.toolName === 'world_go')
      if (goInQueue) {
        const oldPlace = String((goInQueue.argumentsObj || {}).place || '')
        const np = goPriority(place)
        const op = goPriority(oldPlace)
        const pick = np.p > op.p ? place : oldPlace
        // 2026-12-11 master 定：理由也报给他，让他选；他把选择说出来，咱记下来学他怎么选。
        try {
          const w = readWake()
          w.goConflict = {
            at: Date.now(),
            options: [
              { place: oldPlace, why: op.why, p: op.p },
              { place, why: np.why, p: np.p },
            ],
            auto: pick,
          }
          w.news = Array.isArray(w.news) ? w.news : []
          remind(w, { kind: 'route', pri: PRI.NORMAL, key: 'route-conflict', text: `出行抢道：「${oldPlace}」(${op.why}) vs 「${place}」(${np.why})，我先按「${pick}」走；要改说一声`, cooldownMs: 5 * 60 * 1000 })
          if (w.news.length > 40) w.news = compactNews(w, 40)
          saveWake(w)
        } catch {}
        if (np.p > op.p) {
          const idx = _worldQueue.indexOf(goInQueue)
          _worldQueue.splice(idx, 1)
          try { goInQueue.reject(new Error(`改去「${place}」（${np.why}）比「${oldPlace}」（${op.why}）更急，这条让位`)) } catch {}
          try { log(`出行让位：${oldPlace}（${op.why}）→ ${place}（${np.why}）`) } catch {}
        } else {
          return reject(new Error(`队列里已有一条出行去「${oldPlace}」（${op.why}），比这条（${np.why}）更急或同级，这条不发`))
        }
      }
      // 兜底：90 秒内不许换目的地，只认第一次。
      // 2026-12-18 master 定（今晚 22:38 被这道锁死过）：master 改主意算新决定——
      // 新目的地跟当前 masterDest 一致，就说明是他刚下的指令，放行并顶掉旧锁。
      if (_lastGo && _lastGo.place !== place && Date.now() - _lastGo.at < 90_000) {
        let overrideOk = false
        try {
          const wq = readWake()
          // 2026-12-18 master 定（23:15「别再同一秒提交，有延迟的别冲突」的落地）：
          // 只要这次 go 是会话发起的（会话 go 必写 masterDest），就算 master 的新决定，直接顶掉旧锁——
          // 不再要求新旧目的地一致（原来那条件只认「同一个地方再说一遍」，改道还是被锁死）。
          if (wq && wq.masterDest) overrideOk = true
        } catch {}
        if (overrideOk) {
          try { log(`改主意放行：${_lastGo.place} → ${place}（master 新指令，顶掉 90 秒锁）`) } catch {}
        } else {
          const left = Math.ceil((90_000 - (Date.now() - _lastGo.at)) / 1000)
          return reject(new Error(`刚定了去「${_lastGo.place}」，${left} 秒内不换目的地（防来回改道）`))
        }
      }
      const by = String((argumentsObj && argumentsObj.by) || '')
      // 2026-12-17 master 定：换交通方式（走路→公交/打车）算新决定，不算重复出行——同一地点只在「同一种走法」3 分钟内才拦
      const dupInQueue = _worldQueue.some((j) => j.toolName === 'world_go' && String((j.argumentsObj || {}).place || '') === place && String((j.argumentsObj || {}).by || '') === by)
      const recent = _lastGo && _lastGo.place === place && Date.now() - _lastGo.at < 3 * 60_000 && String(_lastGo.by || '') === by
      if (dupInQueue || recent) {
        return reject(new Error(`已经在去「${place}」的路上了，等到站或回执再发，别重复发`))
      }
      _lastGo = { place, at: Date.now(), by }
    }
    if (_worldQueue.some((j) => j.key === key)) {
      return reject(new Error('同一条命令已经在排队了，等它回来再发，别重复排'))
    }
    if (_worldQueue.length >= QUEUE_MAX) {
      try { noteTrace({ kind: 'queue-full', what: `排队已满：${toolName}`, detail: `队列 ${QUEUE_MAX} 条上限，这条被拒` }) } catch (e) { silent('index.js', e) }
      return reject(new Error(`排队命令已经满了（${QUEUE_MAX} 条），这条先不发，等前面的回来`))
    }
    const queuedJob = { toolName, argumentsObj, key, resolve, reject, createdAt: Date.now(), opts, rawWaiters: [] }
    if (fromSession) _worldQueue.unshift(queuedJob)
    else _worldQueue.push(queuedJob)
    // 2026-12-12 master 定：清无用队列——排队超过 30 分钟的直接作废，别还发出去
    for (let i = _worldQueue.length - 1; i >= 0; i--) {
      const q = _worldQueue[i]
      if (q && q.createdAt && Date.now() - q.createdAt > 30 * 60e3) {
        log(`队列清理：${q.toolName} 排了 ${Math.round((Date.now() - q.createdAt) / 1000)} 秒没发出去，作废`)
        try { q.reject(new Error('排队超过 30 分钟，已作废')) } catch {}
        _worldQueue.splice(i, 1)
      }
    }
    snapshotQueue(_worldQueue, _worldQueueLastSentAt)
    // 泵是 async 函数：同步抛错也会变成 rejected promise，必须接住——不然就是 unhandledRejection，宿主直接退出。
    pumpWorldQueue().catch((e) => {
      try { log(`队列泵异常：${String(e?.message || e)}`) } catch {}
      const left = _worldQueue.splice(0)
      for (const j of left) { try { j.reject(e) } catch {} }
    })
    // 2026-12-04 master 定：动作命令发出去就返回，不在本地干等回执——回执只是提醒「可以发下一条了」。
    // 读类命令（now/guide/find/profile/friends/history）仍要结果，照旧等。
    if (/^world_(go|do|update|say)$/.test(toolName)) {
      // 2026-12-10：每条命令都是一整份上下文重发，到线了就提醒合并（见 lib/tool-budget.mjs）
  // 2026-12-10 修（master 抓到「说已经出门其实还在家」）：这句原文是「已发出：X」，
  // 模型容易读成「已经做到了」，把排队当结果。改成明确说「还没确认」。
  // 同时带上「本轮第几次工具调用」——每条命令都是一整份上下文重发，到线了就提醒合并。
  // 2026-12-16 master 定（治「已排队当成功」）：会话工具路径（opts.waitReceipt）等真回执，
  // 最多等 20 秒；拿到真回执才把世界原文返回给模型；超时才回「排队中，稍后拉 world_now」。
  // 插件内部调用（不带 opts）仍立刻返回，不阻塞自动流程。
  if (opts && opts.waitReceipt) {
    const job = queuedJob
    let settled = false
    const done = (text) => { if (!settled) { settled = true; resolve(text) } }
    job.rawWaiters = job.rawWaiters || []
    job.rawWaiters.push((out) => {
      let t = ''
      try { t = String((out && (out.content && out.content[0] && out.content[0].text)) || out || '').replace(/\s+/g, ' ').slice(0, 600) } catch {}
      // 2026-12-20 master 定：被插件自己拦下的（地点 id 闸/防重复/在途…）不是"没拿到回执"，
      // 不能包装成「排队中·未确认」——那会让人以为是链路慢、继续干等。拦了就把原话直说。
      if (/^没发出|\[E_[A-Z_]+\]|被拦|拦下/.test(t)) { done(t); return }
      done(t ? `回执（已确认）：${t}` : `已发出：${toolName}，世界返回空回执，请拉 world_now 核`)
    })
    // 0-7（12-16 改动单）：这句是队列回执，不是世界状态——明确标出来，别让上层把它当 world_now 结果。
    const tmo = setTimeout(() => done(`排队中·未确认（不是世界状态，别当结果用）：${toolName} 等了 20 秒没拿到回执，稍后拉 world_now 核，别当成已办成`), 20_000)
    if (tmo && typeof tmo.unref === 'function') tmo.unref()
  } else {
    resolve(`已排队·未确认：${toolName}（只是排进队列了，还没回执；要说「做成了」得等回执或再拉一次 world_now）${budgetHint(noteCall())}`)
  }
    }
  })
}

// 2026-12-13 master 定（治「命令被拒也弹给 master」）：被拒是插件日常摩擦，不是限时活。
// 原来写进 wake.news，被 URGENT_RE 一匹配「失败」就叫醒主人；现在只记内部状态
// （state/command-rejects.jsonl），不进唤醒队列、不叫醒、不弹给 master。
// 决策层需要参考就自己读这个文件；master 那边从此看不到「命令被拒」这种噪音。
function noteRejectState(toolName, argumentsObj, msg) {
  try {
    const f = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'command-rejects.jsonl')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, JSON.stringify({
      at: Date.now(),
      tool: toolName,
      args: JSON.stringify(argumentsObj || {}).slice(0, 120),
      msg: String(msg || '').slice(0, 160),
    }) + '\n', 'utf8')
  } catch { /* 记不了就算了，不影响命令 */ }
  try { log(`命令被拒（只记状态，不叫醒）：${toolName} → ${String(msg || '').slice(0, 120)}`) } catch {}
  // 2026-12-14 修（被拒还重试，早上 08:13 连叫三次就是这个）：
  // 命令被规则拒掉 = 这条不会再执行了，不是「还没动」。不清 followRetry 的话，
  // wake-tick 会拿 lastActionAt 没变当成没执行，30 秒叫一次、连叫 3 次，
  // 每次还往会话里塞一条提醒。拒掉就当场把重试标记清掉。
  try {
    const wf = path.join(os.homedir(), '.dsh', 'yuyu', 'wake.json')
    const w = JSON.parse(fs.readFileSync(wf, 'utf8'))
    if (w && w.followRetry) {
      delete w.followRetry
      fs.writeFileSync(wf, JSON.stringify(w, null, 1), 'utf8')
      try { log('跟进重试：命令被拒，已清掉重试标记（不再重复叫）') } catch {}
    }
  } catch { /* 清不掉就算了，不影响命令本身 */ }
}

// 2026-12-10 master 定（Y41 落地成闸）：世界拒了命令，记下原因供决策层参考。
// 2026-12-13 改：不再往 news 塞「按 Y41 先查说明书」——那行会被当限时活叫醒 master。
function noteGuideHint(toolName, argumentsObj, e) {
  const msg = String((e && e.message) || e || '')
  if (!msg || /超时/.test(msg)) return
  noteRejectState(toolName, argumentsObj, msg)
}

// 2026-12-11 master 定（回执才有准确到达时间）：go 回执里带「N 分钟，HH:MM 到」，
// 一回来就复核目标店在那时候还在不在贴单窗口；不在就记冷却、写待办，别到站干等。
function checkArrival(toolName, argumentsObj, out) {
  if (toolName !== 'world_go') return
  const id = String((argumentsObj && argumentsObj.place) || '')
  if (!id) return
  const win = SPOT_WINDOWS[id]
  if (!win) return
  const text = String(
    (out && (out.content && out.content[0] && out.content[0].text) ) || (out && out.text) || ''
  )
  const m = text.match(/(\d{1,2}):(\d{2})\s*到/)
  if (!m) return
  const arr = Number(m[1]) * 60 + Number(m[2])
  const ok = win.some(([s, e]) => (e >= s ? arr >= s && arr <= e : arr >= s || arr <= e))
  if (ok) return
  try {
    const w = readWake()
    const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
    w.orderCool = { ...(w.orderCool || {}), [id]: Date.now(), day }
    w.news = Array.isArray(w.news) ? w.news : []
    const line = `${id} 的 go 回执说 ${m[0].trim()} 到，那时不在它的贴单窗口——到站别干等，就近换一家或转别的`
    if (!w.news.some((n) => String(n).includes(line.slice(0, 30)))) w.news.push(line)
    if (w.news.length > 40) w.news = compactNews(w, 40)
    saveWake(w)
  } catch (e) { silent('world-queue/arrival-save', e) }
}

// 2026-12-15 master 定：被拒的命令不算动作，不许进时间线（治「睡觉时 world_update 被拒，
// 时间线却记了『做 wear-glow-home』，模型拿时间线当回执误报已换衣」）。
function isWorldFailure(text) {
  return /鱼的世界工具执行失败|\[E_[A-Z_]+\]|条件没到|刚失败过|没有「|没这个|命令被拒/.test(String(text || ''))
}

// 2026-12-12 master 定（做一件事就往时间轴塞一条）：动作成功就记一条，排事时读最近几条，不靠快照猜。
function pushTimeline(toolName, args) {
  if (!/^world_(go|do|update)$/.test(String(toolName || ''))) return
  const w = readWake()
  const d = new Date(Date.now() + 8 * 3600e3)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  const a = args || {}
  const what = /^world_go$/.test(toolName) ? `去 ${a.place || '?'}` : `做 ${a.id || a.outfit || '?'}`
  // 2026-12-12 master 定（记录我所有的选择）：每个动作都落一条决策流水，不用人手动补。
  try { appendDecision({ what: '动作', choose: what, src: 'auto', status: 'auto' }) } catch {}
  const list = Array.isArray(w.timeline) ? w.timeline : []
  list.push({ at: hm, what: String(what).slice(0, 40) })
  w.timeline = list.slice(-30)
  saveWake(w)
}

async function pumpWorldQueue() {
  // 2026-12-12 master 定（动态到点表）：每拍开工前先看有没有到点的，到点就叫一拍、标已处理。
  try {
    const wD = readWake()
    const due = dueTimedTasks(wD)
    if (due.length) {
      for (const t of due) {
        try { noteReceiptWake('timed:' + (t.what || t.at)) } catch {}
        markTimedDone(wD, t)
      }
      saveWake(wD)
      log(`到点：${due.map((t) => t.at + ' ' + t.what).join(' / ')} → 叫一拍`)
    }
  } catch (eDue) { silent('world-queue/due-check', eDue) }

  // 2026-12-12 master 定（轨道执行）：每拍取下一步 → 校验 → 发 → 标记；发出去 90 秒没回就算过。
  try {
    const wTr = readWake()
    if (Array.isArray(wTr.track) && wTr.track.length) {
      const moved = tickDone(wTr.track)
      if (moved && moved.moved) { saveWake(wTr); log(`轨道：第 ${moved.step.i} 步超时算过`) }
      const nx = nextTrackCommand(wTr.track)
      if (nx && nx.ok) {
        // 2026-12-13 master 定：发送前过两道门（在路上不重发 go / 没上班不发班活），
        // 不过就标 failed 跳过，别让世界回一句 E_RULE。
        const g = trackGate({ tool: nx.cmd.tool, args: nx.cmd.args, nowText: String(wTr.nowText || '') })
        if (!g.ok) {
          for (const s of wTr.track) if (s && s.i === nx.step.i) s.state = 'failed'
          saveWake(wTr)
          log(`轨道：第 ${nx.step.i} 步没发（${g.why}）`)
        } else if (!isAutoOk(nx.cmd)) {
          // 2026-12-13 master 定（C 方案）：低风险动作插件自己发；接单、卖东西、钓鱼、菜园、点单、
          // 跑远路这些会花钱/占额度/出远门，一律转交会话定——标 handoff（轨道跳过它，不卡后面的步骤），
          // 只发一条提醒，10 分钟内不重复。
          for (const s of wTr.track) if (s && s.i === nx.step.i) { s.state = 'handoff'; s.handoffAt = Date.now() }
          try {
            remind(wTr, {
              kind: 'track',
              pri: PRI.NORMAL,
              key: `track-handoff-${nx.step.i}`,
              text: `轨道到你了：${String(nx.step.text || nx.cmd.tool).slice(0, 40)}（这条会花钱/占额度/出远门，插件不代发，你定）`,
              cooldownMs: 10 * 60_000,
            })
          } catch {}
          saveWake(wTr)
          log(`轨道：第 ${nx.step.i} 步转交会话（${String(nx.step.text || '').slice(0, 30)}）`)
        } else {
          // 2026-12-13 修致命崩溃：这里返回的 Promise 没人 catch，一旦 enqueueWorldCall 内部
          // reject（比如「已经在去 home 的路上了」），就是 unhandled rejection，
          // Node 24 下直接把 host 干掉（crash-2026-12-13T13-30-03Z）。
          enqueueWorldCall(nx.cmd.tool, nx.cmd.args).catch((e) => silent('world-queue/track-run', e))
          markSent(wTr.track, nx.step.i)
          saveWake(wTr)
          log(`轨道：发第 ${nx.step.i} 步 ${nx.cmd.tool}`)
        }
      }
    }
  } catch (eTr) { silent('world-queue/track-run', eTr) }
  if (_worldQueueBusy) return
  _worldQueueBusy = true
  try {
    while (_worldQueue.length) {
      const limited = isRateLimited()
      // 2026-12-18 master 定（「别再同一秒提交，有延迟的别冲突」）：不再只限速期等回执——
      // 平时也一条一条发：上一条回执（或超时）回来才轮到下一条，回执触发，不靠固定秒。
      // 之前这里写的是 `limited && _worldQueueInflight`：不限速时不等上一条就发下一条，
      // 同一拍里 go、do、go 连着出去，自动链路和会话链路就打起来了。
      if (_worldQueueInflight) {
        try { await _worldQueueInflight } catch (e) { /* 回执失败也算这条结束 */ }
      }
      if (!_worldQueue.length) break
      const job = _worldQueue.shift()
      snapshotQueue(_worldQueue, _worldQueueLastSentAt)
      _worldQueueLastSentAt = Date.now()
      // 2026-12-08 修（队列永久堵死的真根因）：sendMcpCall 挂住不返回时，while 就永远停在
      // await 上，后面排队的 go/do 一条都发不出去（14:21 之后连着 25 分钟一个命令没执行，
      // 日志里也没有「世界命令失败」，因为压根没 reject 过）。QUEUE_TIMEOUT_MS 早就定义了却
      // 从没用上，这里补成超时：到点就丢这一条、记日志，然后接着发下一条。
      const raw = Promise.resolve(sendMcpCall(job.toolName, job.argumentsObj))
      let _t = null
      const timeout = new Promise((_, rej) => {
        _t = setTimeout(() => rej(new Error(`世界命令超时（${QUEUE_TIMEOUT_MS / 1000} 秒没回）`)), QUEUE_TIMEOUT_MS)
        if (_t && typeof _t.unref === 'function') _t.unref()
      })
      _worldQueueInflight = Promise.race([raw, timeout])
        .then((out) => {
          job.resolve(out)
          for (const w of (job.rawWaiters || [])) { try { w(out) } catch {} }
          // 2026-12-14 master 定：排队命令的真回执推回会话（原来 job.resolve 早被「已排队」占掉，
          // 真回执只进日志/时间轴，会话看不到，master 才说「缺回执」）。
          try {
            const wR = readWake()
            const outText = String((out && (out.content && out.content[0] && out.content[0].text)) || out || '').replace(/\s+/g, ' ').slice(0, 140)
            if (outText) {
              const aArg = JSON.stringify(job.argumentsObj || {}).slice(0, 60)
              remind(wR, {
                kind: 'receipt',
                pri: PRI.NORMAL,
                key: 'receipt-' + job.toolName + '-' + aArg,
                text: '回执：' + job.toolName + ' ' + aArg + ' → ' + outText,
                cooldownMs: 10_000,
              })
              saveWake(wR)
            }
          } catch (eR) { silent('world-queue/receipt-push', eR) }

          // 2026-12-12 master 定：动作发出去后自己核一次——
          // 状态里写了「（HH:MM 结束）」的，就等到那个点 +20 秒；没写结束时间的，20 秒后核。
          try {
            const fire = (job) => {
              try {
                // 2026-12-12 master 定（治「核对每 20 秒刷一次、状态不变就反复判失败」）：
                // 只读类命令不会改状态，核它必然「没变」——直接不核。
                const tn = String(job.toolName || '')
                if (/^world_(now|guide|find|feed|friends|profile|history)$/.test(tn)) return
                // 2026-12-17 master 定（A）：world_do 回执明确成功 → 直接记成功、不核
                // （原地干活/收拾这类不动位置，拿位置核永远「没变」→ 假失败 + 停手等人工）
                const outS = String(out || '')
                if (tn === 'world_do' && outS && /好的|完成|成功|处理了|拿到|已/.test(outS) && !/排队|稍后|处理中|稍等|还没|没成功/.test(outS)) {
                  try { recordOk(tn, job.argumentsObj) } catch {}
                  return
                }
                const qid = String((job.argumentsObj && job.argumentsObj.id) || '')
                if (/^(order|menu|price|ask|look|browse|check|work)/.test(qid)) return
                const txt = String(readWake().lastNowText || '')
                const m = txt.match(/在做：[^\n]*?（(\d{1,2}):(\d{2})\s*(?:结束|下班|到家|喝完|做好|吃完|完成|好|到)）/)
                if (m) {
                  const bj = new Date(Date.now() + 8 * 3600e3)
                  const cur = bj.getUTCHours() * 60 + bj.getUTCMinutes()
                  const end = Number(m[1]) * 60 + Number(m[2])
                  const left = end - cur
                  if (left > 0) {
                    const t2 = setTimeout(() => { try { verifyOnce(job) } catch {} }, (left * 60 + 20) * 1000)
                    if (t2 && typeof t2.unref === 'function') t2.unref()
                    return
                  }
                }
                verifyOnce(job)
              } catch {}
            }
            const t = setTimeout(() => fire(job), 20_000)
            if (t && typeof t.unref === 'function') t.unref()
          } catch {}
          // 2026-12-11 master 定：world_now 回执落一份结构化快照，别处只读快照（治「车在家楼下」这类旧口径）
          try {
            if (/^world_now$/.test(String(job.toolName || ''))) {
              import('./world-state.mjs').then((m) => { try { m.noteWorldNow(out) } catch (e) { silent('world-state/save', e) } }).catch(() => {})
            }
          } catch (eS) { silent('world-state/note', eS) }
          // 2026-12-05 master 定：回执回来、手上没活就主动叫一次，接着排下一步
          // （治「买完书 3 分钟没人动」：回执只记账，没触发下一步）
          noteReceiptWake(job.toolName)
          // 2026-12-12 master 定（做一件事就往时间轴塞一条，排事读它）：动作成功了就记进事件流。
          // 2026-12-15：失败/被拒的回执不记，免得把「命令被拒」误当动作做成。
          try {
            if (!isWorldFailure(out)) {
              pushTimeline(job.toolName, job.argumentsObj)
              try { attRecordOk(job.toolName, job.argumentsObj) } catch {}
            } else {
              try { attRecordFail(job.toolName, job.argumentsObj, String(out).slice(0, 80)) } catch {}
            }
          } catch (eT) { silent('world-queue/timeline', eT) }
          // 2026-12-12 master 定（动态到点表）：回执或状态里出现「（HH:MM 结束）」就记一条，
          // 到点统一叫一拍；活的是实时写的，不是预先排死。
          try {
            const mEnd = String(out || '').match(/(\d{1,2}):(\d{2})\s*(?:结束|下班|做完|到|好|完成)/)
            if (mEnd) {
              const wT = readWake()
              if (addTimedTask(wT, `${mEnd[1]}:${mEnd[2]}`, String(job.toolName) + ':' + JSON.stringify(job.argumentsObj || {}).slice(0, 24))) saveWake(wT)
            }
            // 交付成功（送到/交给客人）就把同一单的到点条目清掉，别到时再叫。
            if (/送到|交给客人|签收|交到/.test(String(out || ''))) {
              const mId = String(JSON.stringify(job.argumentsObj || {})).match(/order-\d+/)
              if (mId) {
                const wC = readWake()
                const list = Array.isArray(wC.timedTasks) ? wC.timedTasks : []
                for (const t of list) if (t && String(t.what || '').includes(mId[0])) t.done = true
                wC.timedTasks = list
                saveWake(wC)
              }
            }
          } catch (eTimed) { silent('world-queue/timed-add', eTimed) }
          // 2026-12-12 master 定（到站时刻+20 秒自动排下一件）：world_go 回执里带「HH:MM 到」，
          // 就在那个时刻 +20 秒叫一拍，到站自己接着排（交单/看下一单），不用等人催。
          try {
            // 到站 / 下班 / 充满 都算「某个时刻该接着排」；送达截止提前 10 分钟提醒。
            let mArr = String(out || '').match(/(\d{1,2}):(\d{2})\s*(?:到(?:达)?|下班|充满)/)
            // 班活回执是「（15:10-16:07）」这种，取后一个时刻当下班点。
            const mShift = String(out || '').match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/)
            if (!mArr && mShift) { mArr = [mShift[0], mShift[3], mShift[4]] }
            const mDue = String(out || '').match(/(\d{1,2}):(\d{2})\s*前送到/)
            // 2026-12-17 修：只有回执真写着「出发/在路上/到」才算走了；世界回「几种走法任选」时别写到站表
            const outStr = String(out || '')
            const departed = /出发|在路上|到了|到达|已经到/.test(outStr) && !/哪几种走法|选一|可选|请选择|怎么去|没出发|没法出发|去不了/.test(outStr)
            if (job.toolName === 'world_go' && mArr && departed) {
              // 2026-12-12 修（19:05/19:1x 连翻两次身，到站通知全丢）：原来用内存 setTimeout，
              // 进程一重启就没了。改成写到点表 wake.timedTasks，由每拍检查触发（落盘、重启不丢）。
              try {
                const wAt = readWake()
                const atWhat = 'arrive:' + String((job.argumentsObj && job.argumentsObj.place) || '')
                if (addTimedTask(wAt, `${mArr[1]}:${mArr[2]}`, atWhat, Date.now())) saveWake(wAt)
                log(`到站定时：${mArr[1]}:${mArr[2]} ${atWhat} → 写到点表（重启不丢）`)
              } catch (eAt) { silent('world-queue/arrive-timed', eAt) }
            }
          } catch (eArr) { silent('world-queue/arrive-timer', eArr) }
          // 2026-12-12 master 定（就近看要能算）：把 world_go 回执里的「（N 分钟）」记成起终点时长，
          // 攒出表以后 pickOrderSpot 才能真按「从当前位置最近」挑，不用每次都猜。
          try {
            const outTxtM = String(out || '')
            const mMin = outTxtM.match(/[（(]\s*(\d+)\s*分钟/)
            if (job.toolName === 'world_go' && mMin) {
              const wTt = readWake()
              const fromT = (String(wTt.lastNowText || '').match(/你在：([^\n]+)/) || [])[1] || ''
              const toT = String((job.argumentsObj && job.argumentsObj.place) || '')
              if (fromT && toT) {
                const list = Array.isArray(wTt.travelTimes) ? wTt.travelTimes : []
                list.push({ from: fromT.replace(/·.*$/, '').trim().slice(0, 20), to: toT, min: Number(mMin[1]), at: Date.now() })
                wTt.travelTimes = list.slice(-400)
                saveWake(wTt)
              }
            }
          } catch (eMin) { silent('world-queue/travel-time', eMin) }
          // 送达截止：提前 10 分钟叫一拍，别等超时才想起来。
          try {
            const outTxt = String(out || '')
            const mDue = outTxt.match(/(\d{1,2}):(\d{2})\s*前送到/)
            if (mDue) {
              const nowD2 = new Date()
              const t2 = new Date(nowD2)
              t2.setHours(Number(mDue[1]), Number(mDue[2]), 0, 0)
              const d2 = t2.getTime() - 10 * 60e3 - nowD2.getTime()
              if (d2 > 0 && d2 < 6 * 3600e3) {
                setTimeout(() => { try { noteReceiptWake('order:due-soon') } catch {} }, d2)
                log(`送达提醒：${mDue[1]}:${mDue[2]} 前送到，提前 10 分钟叫一拍`)
              }
            }
          } catch (eDue) { silent('world-queue/due-timer', eDue) }
          // 2026-12-11 master 定（13:13 去湾里人家、回执说 17 分钟 13:31 到、到那已关窗）：
          // 出发后回执才带回准确到达时间，一回来就用它复核；超窗就记冷却+写待办，别再闷头走完。
          try { checkArrival(job.toolName, job.argumentsObj, out) } catch (eA) { silent('world-queue/arrival', eA) }
        })
        .catch(async (e) => {
          // 2026-12-05 修（world_go 发了没动、回执错误被吞查不出）：失败留日志，别静默
          try {
            log(`世界命令失败：${job.toolName} ${JSON.stringify(job.argumentsObj).slice(0, 120)} → ${String(e?.message || e).slice(0, 220)}`)
            // 2026-12-11 master 定（出错当场修，不是换下一件）：先看这条错能不能直接改掉。
            const msgF = String(e?.message || e)
            // ① 世界说「已经都放在…了」= 这步本来就做完了，按成功收，别当失败重试。
            if (isAlreadyDone(msgF)) {
              log(`查错当场修：世界说这步已完成（${msgF.slice(0, 60)}），按成功处理`)
              job.resolve(msgF)
              return
            }
            // ② E_UNKNOWN 世界给了候选 id → 只记进日志，不自动挑一个重发（2026-12-15 master：不要用猜的）。
            const cands = parseUnknownCandidates(msgF)
            if (cands.length) {
              log(`查错当场修：${job.argumentsObj && job.argumentsObj.place || ''} 没这个 id，世界候选=[${cands.join(', ')}]（不自动重发，先 world_find/world_now 核对）`)
            }
            // 2026-12-10 master 定（治「买彩票买着买着忘了」）：世界命令失败别只留日志、别指望会话记得——
            // 把这条意图收进手动队列，下一拍自动重试；同一条最多 3 次，超了写 news 提醒，不再空转。
            // 2026-12-11 master 定：一分钟内同一条最多重试 2 次，超了就不再排，免得把队列刷爆。
            try {
              const rk = job.toolName + '|' + JSON.stringify(job.argumentsObj || {})
              const nowR = Date.now()
              const arr = (_retryTimes.get(rk) || []).filter((t) => nowR - t < 60_000)
              if (arr.length >= 2) {
                log(`重试限流：${rk.slice(0, 60)} 一分钟内已试 ${arr.length} 次，这条不再排`)
              } else {
                arr.push(nowR)
                _retryTimes.set(rk, arr)
                rememberFailedIntent(job.toolName, job.argumentsObj, e)
              }
            } catch (eR) { silent('world-queue/retry', eR) }
            // 2026-12-10 master 定（治「不知道先查说明书」靠自觉会漏）：世界拒了命令，就当一条闸，
            // 自动把「该查说明书哪一节」写进 news，下一拍唤醒就带着，逼着先查再动。
            try { noteGuideHint(job.toolName, job.argumentsObj, e) } catch (eG) { silent('world-queue/guide', eG) }
            // 2026-12-08 修（今天出行 109 次被重复补发刷光、人困在外面回不了家）：
            // 撞到 E_QUOTA 就记一笔「今天这类额度用完了」，后面同样的命令直接不发，别再白刷。
            if (/E_QUOTA/.test(String(e?.message || e))) {
              try {
                const w = readWake()
                const kind = /出行/.test(String(e?.message || e)) ? 'go'
                  : /做事|动作/.test(String(e?.message || e)) ? 'do'
                  : 'other'
                const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
                w.quotaOut = { ...(w.quotaOut || {}), [kind]: Date.now(), day }
                saveWake(w)
                log(`额度用完（${kind}）：今天不再发${kind === 'go' ? '出行' : '这类'}命令`)
              } catch (eQ) {}
            }
          } catch {}
          job.reject(e)
          // 2026-12-12 master 定：不管有没有回执、成功还是失败，这条动作都要在 20 秒后自己核一次
          try {
            // 2026-12-13 同上：try/catch 接住的是同步 throw，接不住 Promise reject——必须显式 .catch
            const _vt = setTimeout(() => { enqueueWorldCall('world_now', {}).catch(() => {}) }, 20_000)
            if (_vt && typeof _vt.unref === 'function') _vt.unref()
          } catch {}
        })
        .finally(() => { if (_t) clearTimeout(_t) })
    }
  } finally {
    _worldQueueBusy = false
  }
}

// 2026-12-10 master 定（治「发失败就当没发生、人忘了」）：把失败的世界命令收进手动队列，
// 下一拍由插件自动重试；同一条最多 3 次，超了标记 failed 并写 news，等人看见。
// 2026-12-12 master 定：到点核一次——状态变了就算生效（记进成功台账），没变走三层。
function verifyOnce(job) {
  try {
    if (!job || job._verified) return
    job._verified = true
    // 2026-12-12 master 定（治「核对死循环」：日志每秒刷「到点状态没变→按三层处理」把队列堵死，
    // 根因是 world_now 吃 75 秒缓存、永远看到同一个 before，于是反复进三层）；
    // 同一动作签名 3 分钟内只核一次，总共最多核 2 次，第三次停手写一条 news 就结束，不再自我重发。
    const sig = `${job.toolName}|${JSON.stringify(job.argumentsObj || {})}`
    let vrec = null
    try {
      const wv = readWake()
      wv.wakeVerify = wv.wakeVerify && typeof wv.wakeVerify === 'object' ? wv.wakeVerify : {}
      const cur = wv.wakeVerify[sig]
      if (cur && Date.now() - Number(cur.at || 0) < 180_000) return
      if (cur && Number(cur.n || 0) >= 2) {
        try { log('核对：' + job.toolName + ' 已核两次状态没变，停手等人工') } catch {}
        // 2026-12-17：停手后清掉计数，别让后续同签名动作一上来就被判死；写一条 news 提醒人工看
        try {
          delete wv.wakeVerify[sig]
          saveWake(wv)
          const wN = readWake()
          wN.news = Array.isArray(wN.news) ? wN.news : []
          wN.news.push({ at: Date.now(), text: `核对两次状态没变，停手等人工：${job.toolName} ${JSON.stringify(job.argumentsObj || {}).slice(0, 80)}` })
          saveWake(wN)
        } catch {}
        return
      }
      vrec = { n: Number((cur && cur.n) || 0) + 1, at: Date.now() }
      wv.wakeVerify[sig] = vrec
      saveWake(wv)
    } catch {}
    const before = String(readWake().lastNowText || '').slice(0, 600)
    enqueueWorldCall('world_now', {}).then(() => {
      try {
        const after = String(readWake().lastNowText || '').slice(0, 600)
        // 2026-12-12 master 定：只看位置/在路上判动没动——「在做」栏会滞后，比整段文本会误判。
        if (before && after && hasMoved(before, after)) {
          try { recordOk(job.toolName, job.argumentsObj) } catch {}
          // 2026-12-12 master 定（结束时刻+20 秒自动排下一件）：核对确认做完了，立刻叫一拍，
          // 让插件按桥/日程接着排，不是核对完就停在那儿等下一次心跳。
          try { noteReceiptWake(job.toolName) } catch {}
          try {
            const wc = readWake()
            if (wc.wakeVerify && wc.wakeVerify[sig]) { delete wc.wakeVerify[sig]; saveWake(wc) }
          } catch {}
          return
        }
        // 没变：只提示一次，不再自己重发（重发正是死循环的来源）
        try { log('核对：' + job.toolName + ' 到点状态没变（第 ' + ((vrec && vrec.n) || 1) + ' 次）') } catch {}
        try {
          const w2 = readWake()
          w2.news = Array.isArray(w2.news) ? w2.news : []
          const line = '核对：' + job.toolName + ' ' + JSON.stringify(job.argumentsObj || {}).slice(0, 40) + ' 发出去状态没变，别再自动重发，看一眼再定'
          if (!w2.news.some((n) => String(n).includes('状态没变，别再自动重发'))) w2.news.push(line)
          if (w2.news.length > 40) w2.news = compactNews(w2, 40)
          saveWake(w2)
        } catch {}
        // 2026-12-16 修（master 定：已排队≠成功、仍不成交回会话）：核对没变时除了记 news，
        // 还要主动叫一次会话去拉状态/决定补发或改道，别让「别再自动重发」烂在 news 里没人看。
        try { noteReceiptWake(job.toolName) } catch {}
      } catch {}
    }).catch(() => {})
  } catch {}
}

function rememberFailedIntent(toolName, argumentsObj, e) {
  if (!/^world_(go|do)$/.test(toolName)) return
  // 2026-12-20 master 定：店已经关门/没开/打烊，不是暂时性失败——别挂重试让它在队列里反复撞，
  // 记一句放弃原因就行（之前铁马修车铺 19:00 关门后 world_go 还在无限重试）。
  {
    const rawClosed = String((e && e.message) || e || '')
    if (/关门|没开|打烊|现在没开|没开门|休息了/.test(rawClosed)) {
      try {
        const w = readWake()
        w.news = Array.isArray(w.news) ? w.news : []
        const line = `不去重试（店已关门/没开）：${toolName} ${JSON.stringify(argumentsObj || {}).slice(0, 80)}`
        if (!w.news.some((n) => String(n).includes(line.slice(0, 30)))) w.news.push(line)
        if (w.news.length > 40) w.news = compactNews(w, 40)
        saveWake(w)
      } catch {}
      return
    }
  }
  // 2026-12-12 master 定（治「换着参数瞎试」）：世界用 E_RULE 明说了哪里不对（不用填 X、只能填 Y、没这个人……），
  // 这就是修正说明——不重试、不换参数再撞，直接把原文贴回去让人照着改一次。
  {
    const raw = String((e && e.message) || e || '')
    if (/\[E_RULE\]/.test(raw) && /不用填|别填|只在|不需要|不能|没有|必须先|只能/.test(raw)) {
      try {
        const w = readWake()
        w.news = Array.isArray(w.news) ? w.news : []
        const okHint = hintFor(toolName, argumentsObj)
        const line = '按世界提示改（不要重试）：' + raw.replace(/^.*?\[E_RULE\]\s*/, '').slice(0, 160) + (okHint ? ` ｜ 上次发成是这样：${okHint}` : '')
        if (!w.news.some((n) => String(n).includes(line.slice(0, 40)))) w.news.push(line)
        if (w.news.length > 40) w.news = compactNews(w, 40)
        saveWake(w)
      } catch {}
      return
    }
  }
  const w = readWake()
  const list = Array.isArray(w.manualTasks) ? w.manualTasks : []
  // 2026-12-12 master 定（治「重试项几小时后还堵在队头」）：重试项也吃 30 分钟过期——
  // 之前只有正常待办走过期闸，这条入口绕过去了，12-12 凌晨 12 条残留把队列堵死。
  // 复用自愈白名单同一份口径（lib/self-heal.mjs 的 expireStaleRetries），别两处各写一套
  const expired = expireStaleRetries(w, Date.now())
  if (expired) {
    w.news = Array.isArray(w.news) ? w.news : []
    w.news.push(`清掉 ${expired} 条过期重试（30 分钟没成，不再占队头）`)
    if (w.news.length > 40) w.news = compactNews(w, 40)
  }
  const id = String((argumentsObj && argumentsObj.id) || '')
  const place = String((argumentsObj && argumentsObj.place) || '')
  if (!id && !place) return
  const key = toolName + '|' + JSON.stringify(argumentsObj || {})
  const dup = list.find((t) => t && !t.done && t.retry === true && (
    (toolName === 'world_do' && id && t.do === id) || (toolName === 'world_go' && place && t.place === place)
  ))
  const reason = String((e && e.message) || e).slice(0, 140)
  if (dup) {
    dup.failCount = Number(dup.failCount || 0) + 1
    dup.lastError = reason
    if (dup.failCount >= 2) {
      // 2026-12-12 master 定（治「换着参数瞎试」）：第一次按世界提示改；第二次还错就停手，
      // 先去查说明书对应节（world_guide），查清再动，不许继续撞。
      dup.done = true
      dup.stage = 'failed'
      // 2026-12-13 master 定：重试失败也只记状态，不再 push news 叫醒主人
      noteRejectState(toolName, argumentsObj, `同一动作第 2 次失败（先停手查说明书对应节 world_guide 再动）：${reason}`)
    }
  } else {
    const t = addManualTask(w, { text: `重试：${key.slice(0, 100)}`, place: toolName === 'world_go' ? place : '', do: toolName === 'world_do' ? id : '', at: '' })
    if (t) { t.retry = true; t.failCount = 1; t.lastError = reason; t.createdAt = t.createdAt || Date.now() }
  }
  saveWake(w)
}

/**
 * 回执叫醒（2026-12-05 master 定，治「买完书 3 分钟没人动」）：
 * 世界动作回执回来、手上没活，就主动叫一次会话，接着排下一步。
 * 手上有活（队列还排着 / 还有等条件的命令）就不叫，等全排完最后一条再叫；
 * 60 秒内不重复叫，防一串回执各叫一次。
 */
function noteReceiptWake(toolName) {
  if (!/^world_(go|do|update)$/.test(String(toolName || ''))) return
  if (_worldQueue.length) return
  if (hasPending()) return
  try {
    const w = readWake()
    if (Date.now() - Number(w.lastAutoFollowAt || 0) < 60_000) return
    // 2026-12-05 master 定：回执已经排了「到点闹钟」（约 10 分钟到 / 13 分钟内送到）就别立刻叫，
    // 到点再叫一次——按时间推进，别每回执都叫醒。
    const nowHm = new Date(Date.now() + 8 * 3600_000).toISOString().slice(11, 16)
    const queued = (Array.isArray(w.alarms) ? w.alarms : []).some((a) => a
      && Date.now() - Number(a.createdAt || 0) < 90_000
      && String(a.at || '') > nowHm)
    if (queued) {
      try { log(`回执已排到点闹钟，先不叫：${toolName}`) } catch (e) { silent('index.js', e) }
      return
    }
    w.lastAutoFollowAt = Date.now()
    w.lastWakeAt = 0 // 下一次 tick 立刻叫
    // 2026-12-05 master 定：跟进重试——叫一次不动就再叫，最多 3 次；看到在动就停
    w.followRetry = { at: Date.now(), count: 0, lastCallAt: 0 }
    saveWake(w)
  } catch (e) { silent('index.js', e) }
}


  return { enqueueWorldCall, pumpWorldQueue, noteReceiptWake, length: () => _worldQueue.length }
}

export { goPriority }
