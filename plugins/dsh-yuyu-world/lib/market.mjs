// 2026-12-10 master 定：股票行情/快讯/因果从外部脚本搬进插件，接到鱼世界身上。
// 行情接口照旧走 api.yuyuworld.app（每个 IP 每分钟 60 次）；周末不开盘直接跳过。
// 用法（由 index.js 的例行步骤调用）：
//   { "market": "open" }  → 抓行情 + 快讯，存 state/market-<日期>.csv / news-<日期>.csv
//   { "market": "close" } → 同上，再给快讯对因果（state/stock-causals-<日期>.csv）+ 开盘→收盘变动表
import fs from 'node:fs'
import path from 'node:path'

const API = 'https://api.yuyuworld.app/v1/public/market'

// 快讯判定：按词给个方向。澄清/否认/没定→偏空（砸盘），签约/中标/涨价→偏多。
const BEAR_WORDS = ['澄清', '尚未确定', '未确定', '否认', '框架协议', '辟谣', '没有实质', '暂不', '低于预期', '下滑', '亏损', '处罚', '投诉', '延期', '补偿']
const NEG_WORDS = ['澄清', '辟谣', '否认', '尚未确定', '未确定', '框架协议', '没有实质', '投诉', '延期', '补偿', '处罚', '亏损', '下滑', '低于预期']
const BULL_WORDS = ['签约', '签订', '中标', '合同', '订单', '涨价', '提价', '合作', '收购', '增持', '扭亏', '超预期', '扩产', '新厂']

// 因果规则：快讯 → 标的 → 方向 → 理由。偏空规则放前面：「按合同补偿」里的「合同」不是订单。
const CAUSAL_RULES = [
  { re: /投诉|延期|补偿|处罚|亏损|下滑|低于预期|召回|罚款/, why: '支出/损失增加，盈利受压', dir: '偏空' },
  { re: /澄清|辟谣|否认|尚未确定|未确定|框架协议|没有实质/, why: '传闻落空，预期回摆', dir: '偏空' },
  { re: /涨价|提价/, why: '售价升、毛利增', dir: '偏多' },
  { re: /签约|签订|中标|订单|合作|收购|增持|扭亏|超预期|扩产|新厂/, why: '拿到订单/合同，收入预期增', dir: '偏多' },
  { re: /新供应商|到货|补齐|回落/, why: '供给增加、价格回落，成本降但收入端平', dir: '中性' },
  { re: /指数|大盘/, why: '影响整体，不针对单一标的', dir: '中性' },
]

function stateDir(workspaceDir) {
  const dir = path.join(workspaceDir, 'state')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function bjDayKey(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}

function isWeekend(now = Date.now()) {
  const dow = new Date(now + 8 * 3600_000).getUTCDay()
  return dow === 0 || dow === 6
}

export function judgeNews(text) {
  const t = String(text || '')
  if (NEG_WORDS.some((w) => t.includes(w))) return '偏空'
  const bear = BEAR_WORDS.some((w) => t.includes(w))
  const bull = BULL_WORDS.some((w) => t.includes(w))
  if (bear && !bull) return '偏空'
  if (bull && !bear) return '偏多'
  if (bear && bull) return '混合'
  return '中性'
}

async function fetchMarket() {
  const res = await fetch(API, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

function buildCausals(dir, day, d) {
  const f = path.join(dir, `news-${day}.csv`)
  if (!fs.existsSync(f)) return []
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').slice(1)
  const byCode = new Map((d.stocks || []).map((s) => [s.id, s.name]))
  const out = []
  for (const line of lines) {
    if (!line) continue
    const [time, code, name0, text0, bias0] = line.split(',')
    const text = text0 || ''
    const name = name0 || byCode.get(code) || ''
    const rule = CAUSAL_RULES.find((r) => r.re.test(text))
    out.push({
      time,
      code,
      name,
      text,
      bias: bias0 || judgeNews(text),
      dir: rule ? rule.dir : '中性',
      why: rule ? rule.why : '没对上已知因果，按中性看',
    })
  }
  return out
}

function writeCausals(dir, day, rows) {
  if (!rows.length) return null
  const f = path.join(dir, `stock-causals-${day}.csv`)
  const header = 'time,code,name,bias,causal_dir,causal_why,text\n'
  const body = rows.map((r) => [r.time, r.code, r.name, r.bias, r.dir, r.why, String(r.text || '').replace(/,/g, '，')].join(',')).join('\n')
  fs.writeFileSync(f, header + body + '\n', 'utf8')
  return f
}

function dayMoveText(dir, day) {
  const f = path.join(dir, `market-${day}.csv`)
  if (!fs.existsSync(f)) return ''
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').slice(1)
  const byCode = new Map()
  for (const line of lines) {
    if (!line) continue
    const parts = line.split(',')
    if (parts.length < 6) continue
    const [, , code, name, price] = parts
    const p = Number(price)
    if (!Number.isFinite(p)) continue
    if (!byCode.has(code)) byCode.set(code, { name, first: p, last: p })
    byCode.get(code).last = p
  }
  if (!byCode.size) return ''
  const out = ['【今日变动】开盘 → 收盘：']
  for (const [code, it] of byCode) {
    const d = it.first ? ((it.last - it.first) / it.first) * 100 : 0
    out.push(`  ${it.name}(${code}) ${it.first} → ${it.last}（${d >= 0 ? '+' : ''}${d.toFixed(2)}%）`)
  }
  return out.join('\n')
}

function forecastPath(dir, day) {
  return path.join(dir, `stock-forecast-${day}.json`)
}

/** 2026-12-11 master 定：收盘顺手写「次日预判」，开盘拿它对一遍。 */
export function writeForecast(dir, day, causals, d) {
  const items = []
  const seen = new Set()
  for (const c of causals) {
    if (!c || !c.code || seen.has(c.code)) continue
    seen.add(c.code)
    const src = String(c.bias || c.dir || '')
    const view = /偏空/.test(src) ? '看跌' : /偏多/.test(src) ? '看涨' : '看平'
    items.push({ code: c.code, name: c.name || '', view, why: String(c.why || c.text || '').slice(0, 80) })
  }
  const rec = {
    day,
    madeAt: Date.now(),
    index: d && d.index ? d.index.price : null,
    indexChange: d && d.index ? d.index.change : null,
    items,
    note: items.length ? '依据当天快讯因果推的次日方向' : '今天没有快讯，没给方向',
  }
  try {
    fs.writeFileSync(forecastPath(dir, day), JSON.stringify(rec, null, 2), 'utf8')
  } catch {
    return ''
  }
  if (!items.length) return `【次日预判】${day} 没有快讯，明天不给方向`
  return `【次日预判】${items.map((x) => `${x.name}${x.view}`).join('、')} → stock-forecast-${day}.json`
}

/** 拿昨天写的预判，跟今天开盘对一遍（只报对错，不编）。 */
export function checkForecast(dir, today, d) {
  let files = []
  try {
    files = fs.readdirSync(dir).filter((x) => /^stock-forecast-.*\.json$/.test(x)).sort()
  } catch {
    return ''
  }
  const prevFile = files.filter((x) => x < `stock-forecast-${today}.json`).pop()
  if (!prevFile) return ''
  let prev = null
  try {
    prev = JSON.parse(fs.readFileSync(path.join(dir, prevFile), 'utf8'))
  } catch {
    return ''
  }
  if (!prev || !Array.isArray(prev.items) || !prev.items.length) return ''
  const now = new Map((d.stocks || []).map((s) => [s.id, Number(s.price)]))
  const hits = []
  for (const it of prev.items) {
    const p = now.get(it.code)
    if (!Number.isFinite(p)) continue
    // 昨天收盘价从 market-<prevDay>.csv 最后一条拿
    let prevClose = null
    try {
      const mf = path.join(dir, `market-${prev.day}.csv`)
      const rows = fs.readFileSync(mf, 'utf8').trim().split('\n').slice(1)
      for (const line of rows) {
        const parts = line.split(',')
        if (parts[2] === it.code && Number.isFinite(Number(parts[4]))) prevClose = Number(parts[4])
      }
    } catch {}
    if (!Number.isFinite(prevClose) || !prevClose) continue
    const move = ((p - prevClose) / prevClose) * 100
    const real = move > 0.5 ? '涨' : move < -0.5 ? '跌' : '平'
    const said = it.view === '看涨' ? '涨' : it.view === '看跌' ? '跌' : '平'
    hits.push(`${it.name}${it.view}→实际${real}（${move >= 0 ? '+' : ''}${move.toFixed(2)}%）${said === real ? '对' : '错'}`)
  }
  if (!hits.length) return ''
  return `【预判对账】${prev.day} 写的：${hits.join('；')}`
}

/**
 * 跑一次股票行情步骤。
 * @param {'open'|'close'|string} kind open=开盘抓一次；close=收盘（抓 + 因果对账 + 变动表）
 * @param {string} workspaceDir 工作区（state 目录在它下面）
 * @returns {Promise<string>} 给例行日志看的摘要
 */
export async function runMarketStep(kind, workspaceDir) {
  const k = String(kind || 'open').trim()
  if (isWeekend()) return '周末不开盘，跳过'
  const d = await fetchMarket()
  const dir = stateDir(workspaceDir)
  const day = d.day || bjDayKey()
  const out = []

  // 2026-12-11 master 定：开盘先把昨天写的预判对一遍
  const fcCheck = checkForecast(dir, day, d)
  if (fcCheck) out.push(fcCheck)

  // 行情落盘（只增不删）
  const f = path.join(dir, `market-${day}.csv`)
  if (!fs.existsSync(f)) fs.writeFileSync(f, 'time,phase,code,name,price,change\n', 'utf8')
  const rows = [d.index, ...(d.stocks || [])].map((s) => [d.time, d.phase, s.id, s.name, s.price, s.change].join(','))
  fs.appendFileSync(f, rows.join('\n') + '\n', 'utf8')
  out.push(`${d.time} ${d.phaseText} 指数 ${d.index.price} (${d.index.change}%) 共 ${(d.stocks || []).length + 1} 条`)

  // 快讯落盘（跨进程去重：先读文件里已有的 key）
  const nf = path.join(dir, `news-${day}.csv`)
  const seen = new Set()
  if (!fs.existsSync(nf)) fs.writeFileSync(nf, 'time,code,name,text,bias\n', 'utf8')
  else {
    for (const line of fs.readFileSync(nf, 'utf8').split('\n').slice(1)) {
      if (!line) continue
      const [t, c, , text] = line.split(',')
      if (t && c) seen.add(`${t}|${c}|${text}`)
    }
  }
  const byCode = new Map((d.stocks || []).map((s) => [s.id, s.name]))
  for (const n of Array.isArray(d.news) ? d.news : []) {
    const key = `${n.time}|${n.stock}|${n.text}`
    if (seen.has(key)) continue
    seen.add(key)
    const bias = judgeNews(n.text)
    const name = byCode.get(n.stock) || ''
    const text = String(n.text || '').replace(/,/g, '，')
    fs.appendFileSync(nf, [n.time, n.stock, name, text, bias].join(',') + '\n', 'utf8')
    out.push(`【快讯·${bias}】${n.time} ${name}(${n.stock}) ${text}`)
  }

  // 收盘：快讯对因果 + 开盘→收盘变动
  if (k === 'close' || d.phase === 'closed' || d.phase === 'after') {
    const causals = buildCausals(dir, day, d)
    const cf = writeCausals(dir, day, causals)
    if (cf) out.push(`【快讯因果】对账 ${causals.length} 条 → ${cf}`)
    const move = dayMoveText(dir, day)
    if (move) out.push(move)
    // 2026-12-11 master 定：收盘顺手写次日预判（方向 + 依据），明天开盘对账
    const fc = writeForecast(dir, day, causals, d)
    if (fc) out.push(fc)
  }
  return out.join('\n')
}
