// 世界命令队列（2026-12-07 从 index.js 拆出）：去重、上限、限速期排队、回执叫醒
import { noteTrace } from './traceback.mjs'
import { noteCall, budgetHint } from './tool-budget.mjs'
import { addManualTask } from './manual-tasks.mjs'
import { parseUnknownCandidates, isAlreadyDone, pickRepairCandidate } from './err-repair.mjs'
import { SPOT_WINDOWS } from './delivery-window.mjs'

// 2026-12-11 master 定：出行抢道时按这个比重要性。
// 外卖贴单店最急（有时效、直接进账）；取车是为了能跑，其次；菜园/其他居中；回家随时能回，排最后。
const DELIVERY_SPOT_IDS = [
  'laojie-noodle', 'seafood-stall', 'cafe-corner', 'wanli-home', 'yuhuo-bbq',
  'qiantan-tea', 'canteen', 'beimen-snack', 'rongxia-noodle', 'baozi-shop',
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

function enqueueWorldCall(toolName, argumentsObj) {
  return new Promise((resolve, reject) => {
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
          w.news.push(`出行抢道：「${oldPlace}」(${op.why}) vs 「${place}」(${np.why})，我先按「${pick}」走；要改说一声`)
          if (w.news.length > 40) w.news = w.news.slice(-40)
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
      if (_lastGo && _lastGo.place !== place && Date.now() - _lastGo.at < 90_000) {
        const left = Math.ceil((90_000 - (Date.now() - _lastGo.at)) / 1000)
        return reject(new Error(`刚定了去「${_lastGo.place}」，${left} 秒内不换目的地（防来回改道）`))
      }
      const dupInQueue = _worldQueue.some((j) => j.toolName === 'world_go' && String((j.argumentsObj || {}).place || '') === place)
      const recent = _lastGo && _lastGo.place === place && Date.now() - _lastGo.at < 3 * 60_000
      if (dupInQueue || recent) {
        return reject(new Error(`已经在去「${place}」的路上了，等到站或回执再发，别重复发`))
      }
      _lastGo = { place, at: Date.now() }
    }
    if (_worldQueue.some((j) => j.key === key)) {
      return reject(new Error('同一条命令已经在排队了，等它回来再发，别重复排'))
    }
    if (_worldQueue.length >= QUEUE_MAX) {
      try { noteTrace({ kind: 'queue-full', what: `排队已满：${toolName}`, detail: `队列 ${QUEUE_MAX} 条上限，这条被拒` }) } catch (e) { silent('index.js', e) }
      return reject(new Error(`排队命令已经满了（${QUEUE_MAX} 条），这条先不发，等前面的回来`))
    }
    _worldQueue.push({ toolName, argumentsObj, key, resolve, reject })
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
  resolve(`已排队·未确认：${toolName}（只是排进队列了，还没回执；要说「做成了」得等回执或再拉一次 world_now）${budgetHint(noteCall())}`)
    }
  })
}

// 2026-12-10 master 定（Y41 落地成闸）：世界拒了命令，自动指出该查说明书哪一节。
// 只写 news 提示、不去自动调 world_guide（避免递归排队），下一拍唤醒会带着这句。
function noteGuideHint(toolName, argumentsObj, e) {
  const msg = String((e && e.message) || e || '')
  if (!msg || /超时/.test(msg)) return
  let topic = 'do'
  if (/没有这个动作|动作/.test(msg)) topic = 'do'
  else if (/没开门|营业时间|打烊/.test(msg)) topic = 'do'
  else if (/拿不下|放不下|最多|格/.test(msg)) topic = 'money'
  else if (/一次只能带一单|外卖/.test(msg)) topic = 'delivery'
  else if (/不饿|饱了|吃撑|别点饭/.test(msg)) topic = 'food'
  else if (/额度|E_QUOTA|次数/.test(msg)) topic = 'limits'
  else if (/电|充电|车|路上/.test(msg)) topic = 'go'
  else if (/鱼竿|饵|潮汐|钓/.test(msg)) topic = 'fishing'
  else if (/贝|钱|价格/.test(msg)) topic = 'money'
  const w = readWake()
  w.news = Array.isArray(w.news) ? w.news : []
  const line = `命令被拒：${toolName} ${JSON.stringify(argumentsObj || {}).slice(0, 60)} → ${msg.slice(0, 80)}；按 Y41 先查说明书 world_guide topic=${topic} 再动`
  if (w.news.some((n) => String(n).includes('按 Y41 先查说明书') && String(n).includes(msg.slice(0, 40)))) return
  w.news.push(line)
  if (w.news.length > 40) w.news = w.news.slice(-40)
  saveWake(w)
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
    if (w.news.length > 40) w.news = w.news.slice(-40)
    saveWake(w)
  } catch (e) { silent('world-queue/arrival-save', e) }
}

async function pumpWorldQueue() {
  if (_worldQueueBusy) return
  _worldQueueBusy = true
  try {
    while (_worldQueue.length) {
      const limited = isRateLimited()
      // 限速期：上一条回执回来才能发下一条（2026-12-04 master 定）；平时立即发
      if (limited && _worldQueueInflight) {
        try { await _worldQueueInflight } catch (e) { /* 回执失败也算这条结束 */ }
      }
      if (!_worldQueue.length) break
      const job = _worldQueue.shift()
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
          // 2026-12-11 master 定：world_now 回执落一份结构化快照，别处只读快照（治「车在家楼下」这类旧口径）
          try {
            if (/^world_now$/.test(String(job.toolName || ''))) {
              import('./world-state.mjs').then((m) => { try { m.noteWorldNow(out) } catch (e) { silent('world-state/save', e) } }).catch(() => {})
            }
          } catch (eS) { silent('world-state/note', eS) }
          // 2026-12-05 master 定：回执回来、手上没活就主动叫一次，接着排下一步
          // （治「买完书 3 分钟没人动」：回执只记账，没触发下一步）
          noteReceiptWake(job.toolName)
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
            // ② E_UNKNOWN 且世界给了候选 id（「你是不是想找：街角咖啡 cafe-corner」）→ 按候选改参数重发一次。
            const cands = parseUnknownCandidates(msgF)
            const alt = pickRepairCandidate(String((job.argumentsObj && job.argumentsObj.place) || ''), cands)
            if (cands.length && alt && !job._repaired) {
              job._repaired = true
              try {
                const out2 = await sendMcpCall(job.toolName, { ...job.argumentsObj, place: alt })
                log(`查错当场修：place ${job.argumentsObj.place || ''} → ${alt}（世界给的候选），重发成功`)
                job.resolve(out2)
                noteReceiptWake(job.toolName)
                return
              } catch (e2) {
                log(`查错当场修没成：${alt} → ${String(e2?.message || e2).slice(0, 120)}`)
              }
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
        })
        .finally(() => { if (_t) clearTimeout(_t) })
    }
  } finally {
    _worldQueueBusy = false
  }
}

// 2026-12-10 master 定（治「发失败就当没发生、人忘了」）：把失败的世界命令收进手动队列，
// 下一拍由插件自动重试；同一条最多 3 次，超了标记 failed 并写 news，等人看见。
function rememberFailedIntent(toolName, argumentsObj, e) {
  if (!/^world_(go|do)$/.test(toolName)) return
  const w = readWake()
  const list = Array.isArray(w.manualTasks) ? w.manualTasks : []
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
    if (dup.failCount >= 3) {
      dup.done = true
      dup.stage = 'failed'
      w.news = Array.isArray(w.news) ? w.news : []
      w.news.push(`重试 3 次没成，先放下：${key.slice(0, 100)}（${reason}）`)
    }
  } else {
    const t = addManualTask(w, { text: `重试：${key.slice(0, 100)}`, place: toolName === 'world_go' ? place : '', do: toolName === 'world_do' ? id : '', at: '' })
    if (t) { t.retry = true; t.failCount = 1; t.lastError = reason }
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
