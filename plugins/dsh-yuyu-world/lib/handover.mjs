/**
 * 鱼世界 · 换手交接（2026-12-06 master 定：被打断后再起，要有一份「刚才在干什么」）
 * 翻身 / 接管时写一份 shared/交接-鱼世界.md，同时给唤醒带一句摘要。
 *
 * 2026-12-08 master 定（「不要只看一个」）：交接不能只抄 world_now 的三行——
 * 手头那件事（doing）、接单循环（findLoop）、这一趟站点（tripQueue）、
 * 今天干到哪（fishCount/deliveryCount）、没办的约定（promises）、最近几条决策理由（news）
 * 都要汇进来；世界状态只是其中一路来源。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function bjStamp(ms = Date.now()) {
  const t = new Date(ms + 8 * 3600e3)
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`
}

function hhmm(ms) {
  if (!ms) return ''
  const t = new Date(Number(ms) + 8 * 3600e3)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`
}

/** 从 world_now 原文里抠地点/在做/身体三行。 */
export function summarizeNow(nowText = '') {
  const t = String(nowText || '')
  const at = (t.match(/你在：([^\n]+)/) || [])[1] || ''
  const doing = (t.match(/在做：([^\n（(]+)/) || [])[1] || ''
  const body = (t.match(/身体：([^\n]+)/) || [])[1] || ''
  return { at: at.trim(), doing: doing.trim(), body: body.trim() }
}

/** doing.kind → 人话（插件里的 kind 就这几种）。 */
const KIND_LABEL = {
  social: '应人（有人找，正在回话）',
  eat: '在吃饭',
  delivery: '跑外卖单',
  work: '打零工',
  fish: '钓鱼',
  buy: '买东西',
  sell: '卖东西',
  go: '在赶路',
  rest: '在歇着',
}

function doingLine(wake, liveDoing) {
  const d = wake.doing && typeof wake.doing === 'object' ? wake.doing : null
  const live = String(liveDoing || '').trim()
  const liveOk = live && !/^(无|空闲|暂无|发呆)/.test(live)
  if (!d || !d.kind) return liveOk ? live : ''
  const label = KIND_LABEL[d.kind] || d.kind
  const until = Number(d.until) || 0
  const now = Date.now()
  // 2026-12-08：doing 有过期时间——早过期的别报成「正在做」，要说是上次的
  const stale = until && now > until + 30 * 60_000
  if (stale) {
    const at = hhmm(d.at)
    if (liveOk) return `${live}（上次 ${at} 在${label}，早过了）`
    return `（上次 ${at} 在${label}，早过了；现在没记到在做什么）`
  }
  const left = until > now ? `，大概到 ${hhmm(until)}` : ''
  if (liveOk) return `${live}（${label}${left}）`
  return `${label}${left}`
}

/** 读没办的约定（promises.jsonl 里没 done 的）。 */
function readPromises() {
  try {
    const f = path.join(os.homedir(), '.dsh', 'yuyu', 'promises.jsonl')
    if (!fs.existsSync(f)) return []
    const rows = fs
      .readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
    return rows.filter((r) => !r.done && !r.cancelled).slice(-4)
  } catch {
    return []
  }
}

function promiseText(r) {
  const who = r.who || r.to || r.name || ''
  const what = String(r.what || r.text || r.title || '').split(/[（(]/)[0]
  const raw = String(r.at || r.due || '')
  const d = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const due = d ? `${d[2]}-${d[3]}` : raw.slice(0, 10)
  return `${who ? who + '：' : ''}${what.slice(0, 28)}${due ? `（${due}）` : ''}`
}

/** 最近几条决策理由：news 里带「决定：」的。 */
function recentReasons(wake, n = 2) {
  const rows = Array.isArray(wake.news) ? wake.news : []
  return rows
    .map((x) => (typeof x === 'string' ? x : x && (x.text || x.title || '')))
    .filter((x) => typeof x === 'string' && /决定：|为什么|因为/.test(x))
    .slice(-n)
    .map((x) => String(x).replace(/^决定：/, '').slice(0, 90))
}

/** 拼交接正文（纯文本，给人看也给唤醒用）。 */
export function buildHandover(wake = {}, nowText = '', extra = {}) {
  const s = summarizeNow(nowText)
  const tq = Array.isArray(wake.tripQueue) ? wake.tripQueue : []
  const lines = []
  lines.push(`# 交接-鱼世界（${bjStamp()}）`)
  lines.push('')

  // 一、世界当下（来源：world_now）
  lines.push(`- 人在：${s.at || '（没记到）'}`)
  const dl = doingLine(wake, s.doing)
  lines.push(`- 在做：${dl || '（没记到）'}`)
  if (s.body) lines.push(`- 身体：${s.body}`)
  if (wake.lastNowText) {
    const wallet = (String(wake.lastNowText).match(/钱包：([^\n]+)/) || [])[1] || ''
    const bike = (String(wake.lastNowText).match(/电动车：([^\n]+)/) || [])[1] || ''
    if (wallet) lines.push(`- 钱包：${wallet.trim()}`)
    if (bike) lines.push(`- 电动车：${bike.trim()}`)
  }

  // 二、手头的事与循环（来源：wake.doing / findLoop / tripQueue）
  if (tq.length) {
    lines.push(`- 这一趟还剩 ${tq.length} 站：${tq.map((x) => `${x.name || ''}（${x.errand || ''}）`).join(' → ')}`)
  } else {
    lines.push('- 这一趟：没有排着的站')
  }
  const fl = wake.findLoop
  if (fl && fl.stopName) {
    const tried = Array.isArray(fl.tried) ? fl.tried : []
    lines.push(
      `- 接单循环：在 ${fl.stopName} 找单${tried.length ? `（今天试过 ${tried.length} 家：${tried.slice(-4).join('/')}）` : ''}`,
    )
  }
  if (wake.resumeTarget && wake.resumeTarget.name) {
    lines.push(`- 被打断前要去：${wake.resumeTarget.name}`)
  }

  // 三、今天干到哪（来源：计数 + 上一个目的地）
  const bits = []
  if (Number(wake.deliveryCount) > 0) bits.push(`外卖 ${wake.deliveryCount} 单`)
  if (Number(wake.deliveryDone) > 0) bits.push(`送到 ${wake.deliveryDone} 单`)
  if (Number(wake.fishCount) > 0) bits.push(`钓鱼 ${wake.fishCount} 条`)
  if (wake.lastDest && wake.lastDest.place) bits.push(`上一个目的地 ${wake.lastDest.place}（${hhmm(wake.lastDest.at)}）`)
  if (bits.length) lines.push(`- 今天到这儿：${bits.join('；')}`)
  else lines.push('- 今天到这儿：还没接到单、也没钓到鱼（记到的只有赶路和吃饭）')

  // 四、没办的约定（来源：promises.jsonl）
  const ps = readPromises()
  if (ps.length) {
    lines.push(`- 还欠着的约定 ${ps.length} 条：${ps.map(promiseText).join('；')}`)
  }

  // 五、最近为什么这么走（来源：news 里的决策行）
  const rs = recentReasons(wake, 2)
  if (rs.length) {
    lines.push(`- 最近这么定的理由：${rs.join(' ／ ')}`)
  }

  // 六、怎么接着干（多路都要对一遍，别只看世界）
  lines.push('')
  lines.push('## 起来先做什么')
  lines.push('1. 先 `world_now` 对一遍上面「人在/在做/身体」——世界那三行可能已经变了')
  lines.push('2. 再看本地：`wake.json` 的 doing / findLoop / tripQueue，对不上以 world_now 为准、以回执为证')
  lines.push('3. 手上有事就接着做；做完了按轨道往下走（看单 → 钓鱼 → 卖 → 零工）')
  lines.push('4. 上面「还欠着的约定」逐条看一眼，别漏；「最近理由」错了就改决策，不是硬着头皮走')
  if (extra.note) lines.push(`5. ${extra.note}`)
  return lines.join('\n')
}

/** 摘要一句话，塞进唤醒 news。 */
export function handoverLine(wake = {}, nowText = '') {
  const s = summarizeNow(nowText)
  const tq = Array.isArray(wake.tripQueue) ? wake.tripQueue : []
  const where = s.at || '不知道在哪'
  const d = wake.doing && typeof wake.doing === 'object' ? wake.doing : null
  const live = String(s.doing || '').trim()
  const liveOk = live && !/^(无|空闲|暂无|发呆)/.test(live)
  const stale = d && d.until && Date.now() > Number(d.until) + 30 * 60_000
  let doing = ''
  if (liveOk) doing = `，在做${live}`
  else if (d && d.kind && !stale) doing = `，在做${KIND_LABEL[d.kind] || d.kind}`
  else if (d && d.kind && stale) doing = `；上次 ${hhmm(d.at)} 在${KIND_LABEL[d.kind] || d.kind}，早过了`
  const next = tq.length ? `；这一趟还剩 ${tq.length} 站（下一站 ${tq[0].name || ''}）` : ''
  const fl = wake.findLoop && wake.findLoop.stopName ? `；在 ${wake.findLoop.stopName} 找单` : ''
  const ps = readPromises().length
  const owe = ps ? `；还欠 ${ps} 条约定` : ''
  return `交接：上次在${where}${doing}${next}${fl}${owe}，起来先 world_now 对一遍再接着干`
}

/** 写到 shared/交接-鱼世界.md；失败不影响主流程。 */
export function writeHandover(wake = {}, nowText = '', extra = {}) {
  try {
    const dir = path.join(os.homedir(), '.dsh', 'im', 'shared')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, '交接-鱼世界.md')
    fs.writeFileSync(file, buildHandover(wake, nowText, extra), 'utf8')
    return file
  } catch {
    return ''
  }
}
