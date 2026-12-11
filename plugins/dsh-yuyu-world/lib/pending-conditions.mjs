// 等条件的命令（2026-12-07 从 index.js 拆出）
import fs from 'node:fs'
import path from 'node:path'

export function createPendingConditions({ stateFile, max = 5, ttl = 10 * 60_000, log, silent, readWake, saveWake, enqueueWorldCall, noteTrace }) {
  let pending = []
function persistPending() {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify(pending.slice(0, max)), 'utf8')
  } catch (e) { silent('index.js/pending-save', e) }
}
function loadPending() {
  try {
    if (!fs.existsSync(stateFile)) return
    const arr = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    const now = Date.now()
    pending = (Array.isArray(arr) ? arr : [])
      .filter((j) => j && j.key && !(j.deadline && now > j.deadline) && now - Number(j.at || 0) < ttl)
      .slice(0, max)
    if (pending.length) log(`重启前挂起的命令 ${pending.length} 条，条件到了补发`)
  } catch (e) { silent('index.js/pending-load', e) }
}
function missingCondition(toolName, argumentsObj, nowText) {
  const t = String(nowText || '')
  if (!t) return null // 没状态原文就不卡，信息不足时放行
  // world_go 不挂起（2026-12-04 修）：world_now 只列地名不列 id，用 id 匹配永远过不了，
  // 结果「去织岸服装店」这种被误挂。去哪由 world_find 给的 id 说了算，游戏自己会报错。
  if (toolName === 'world_do') {
    const id = String((argumentsObj && argumentsObj.id) || '').trim()
    if (!id) return null
    if (t.includes(id)) return null
    // 2026-12-10 修（master 抓到「一个一个卖」被挂起）：sell-scrap-bottle 这种「动作前缀+东西 id」，
    // world_now 里只出现「scrap-bottle」和「world_do 填 sell-」两截，整串永远匹配不上；
    // 前缀是已知动作的，去掉前缀再对一次就算有。
    if (id.startsWith('task-')) return null
    const ID_PREFIX = ['sell-', 'buy-', 'order-', 'eat-', 'throw-', 'leave-', 'put-', 'read-', 'take-', 'scratch-', 'use-', 'cast-', 'watch-']
      .find((p) => id.startsWith(p) && id.length > p.length)
    if (ID_PREFIX && t.includes(id.slice(ID_PREFIX.length))) return null
    return `「${id}」这儿现在没有这个动作`
  }
  return null
}
function bikeMismatch(nowText) {
  const t = String(nowText || '')
  // 2026-12-06 修：状态文本太旧（超过 10 分钟）就不拿来拦人——今天 world_now 结果没回写，
  // 车明明骑到门口了还按十几分钟前的「车在家楼下」拦，反复卡接单。
  const mt = t.match(/^\s*\d{2}-\d{2}\s*周.\s*(\d{1,2}):(\d{2})/)
  if (mt) {
    const bj = new Date(Date.now() + 8 * 3600e3)
    const ago = (bj.getUTCHours() * 60 + bj.getUTCMinutes()) - (Number(mt[1]) * 60 + Number(mt[2]))
    if (ago > 5 && ago < 24 * 60) return null
  }
  const here = (t.match(/你在：([^\n（(]+)/) || [])[1] || ''
  const bike = (t.match(/电动车：停在([^\n（(]+)/) || [])[1] || ''
  const h = here.trim()
  const b = bike.trim()
  if (!h || !b) return null
  if (b.includes(h) || h.includes(b)) return null
  return { here: h, bike: b }
}
function baitLeftNum(text) {
  const nums = [...String(text || '').matchAll(/cast-bait-[a-z-]+[^\n]*?还剩\s*(\d+)/g)].map((m) => Number(m[1]))
  if (!nums.length) return null
  return nums.reduce((a, b) => a + b, 0)
}
function eatPortionBlock(nowText, id) {
  const t = String(nowText || '')
  const rows = [...t.matchAll(/( eat-[a-z0-9-]+)[^\n]*?(\d{1,3})\s*贝/g)].map((m) => ({ id: m[1].trim(), price: Number(m[2]) }))
  if (rows.length < 2) return null
  const pick = rows.find((r) => r.id === id)
  if (!pick) return null
  const max = Math.max(...rows.map((r) => r.price))
  const min = Math.min(...rows.map((r) => r.price))
  if (max === min || pick.price < max) return null
  const body = (t.match(/身体：([^\n]+)/) || [])[1] || ''
  if (/很饿|饿坏了|非常饿/.test(body)) return null
  if (/有点饿|微饿|不太饿/.test(body)) {
    return `被硬拦：有点饿就别点最贵那档（${pick.id} ${pick.price} 贝，这家最贵），先点便宜的/小的，不够再补`
  }
  return null
}
function suspendUntilCondition(toolName, argumentsObj, reason) {
  const key = toolName + '|' + JSON.stringify(argumentsObj || {})
  if (pending.some((j) => j.key === key)) {
    return `这条已经在等条件了：${reason}；到了自动补发`
  }
  if (pending.length >= max) {
    return `等条件的命令已经 ${max} 条了，这条先不发：${reason}`
  }
  // 2026-12-05 master 定：可续的也有时限——从状态里抠「xx:xx 结束 / xx:xx 前送到」存 deadline，
  // 过了时限还没补发就作废，补了也是白忙（送单超时、饭凉了都算）。
  let deadline = 0
  try {
    const t = String(readWake().lastNowText || '')
    const m = t.match(/(\d{1,2}):(\d{2})\s*(?:结束|前送到|送到)/)
    if (m) {
      const bj = new Date(Date.now() + 8 * 3600e3)
      const hh = Number(m[1])
      const mm = Number(m[2])
      if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
        bj.setUTCHours(hh, mm, 0, 0)
        deadline = bj.getTime() - 8 * 3600e3
        if (deadline < Date.now()) deadline += 24 * 3600e3
      }
    }
  } catch {}
  pending.push({ toolName, argumentsObj, key, reason, at: Date.now(), deadline })
  persistPending()
  try { log(`条件没到，先挂着：${toolName} ${JSON.stringify(argumentsObj)}（${reason}）`) } catch (e) { silent('index.js', e) }
  return `条件没到，先挂着了：${reason}；到地方/条件够了自动补发，不凭空调用`
}
function flushPendingConditions() {
  if (!pending.length) return
  let nowText = ''
  try { nowText = String(readWake().lastNowText || '') } catch (e) { silent('index.js', e) }
  if (!nowText) return
  // 2026-12-04 修（送单途中被旧命令拽回）：手上还有外卖时，挂起的走位一律丢掉，
  // 别让过期命令把当前行程盖掉；反方向同理，正在做别的事时不补发走位。
  const delivering = /手上的外卖|在送外卖|配送中/.test(nowText)
  const left = []
  for (const job of pending) {
    // 2026-12-05 master 定：可续的也有时限——过了时限再补发也是白忙（单超时、饭凉糊），直接作废
    if (job.deadline && Date.now() > job.deadline) {
      try { log(`过了时限，作废不补发：${job.toolName} ${JSON.stringify(job.argumentsObj)}（${job.reason}）`) } catch (e) { silent('index.js', e) }
      continue
    }
    if (Date.now() - job.at > ttl) {
      try { log(`等条件超时，丢掉：${job.toolName} ${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
      continue
    }
    if (job.toolName === 'world_go' && delivering) {
      try { log(`手上还有外卖，丢掉挂起的走位：${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
      continue
    }
    // 2026-12-05 master 定（折中）：等做完再走的走位——做完之前一直留在队列，做完（在做变了）就补发
    if (job.reason && /等做完再走/.test(job.reason)) {
      const doingNow = (nowText.match(/在做：([^\n（(]+)/) || [])[1] || ''
      if (/送|外卖|上班|打零|钓鱼|吃|洗漱|刷牙|洗脸|换衣|洗澡|上厕所|收拾|洗碗/.test(doingNow)) {
        left.push(job)
        continue
      }
    }
    if (missingCondition(job.toolName, job.argumentsObj, nowText)) {
      left.push(job)
      continue
    }
    try { log(`条件到了，补发：${job.toolName} ${JSON.stringify(job.argumentsObj)}`) } catch (e) { silent('index.js', e) }
    // 2026-12-06 master 定：补发不受 2 分钟间隔限制——到站补发完才开始计时。
    // 2026-12-08 修接线体检：原来这里赋值一个没声明的 bypassGapOnce，严格模式下会抛错；
    // 这个变量本来也没人读，直接去掉。
    enqueueWorldCall(job.toolName, job.argumentsObj).catch(() => {})
  }
  pending = left
  persistPending()
}
  return { loadPending, persistPending, missingCondition, bikeMismatch, baitLeftNum, eatPortionBlock, suspendUntilCondition, flushPendingConditions, count: () => pending.length }
}
