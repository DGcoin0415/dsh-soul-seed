// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-evolve · 自进化引擎（通用，2026-12-09 master 定：这个算通用插件）
 *
 * 跟具体主体解耦：主体只要提供「怎么收证据」「哪些参数能自动调」「待批清单写哪」，
 * 引擎负责诊断、出建议、在白名单内调参、备份回滚、出报告。
 *
 * 三层（2026-12-08 定的框架）：
 *  ① 参数（能自动）——只动白名单、有上下界、可回滚、同一天只调一次
 *  ② 规矩（要人批）——写成待批条目，只增不删
 *  ③ 代码（不自动改）——只出候选
 *
 * 全程本地，不调模型、不花 token。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 通用：数日志里的信号。主体可覆盖 patterns。 */
export const DEFAULT_PATTERNS = {
  idle: ['没有能直接做的事', '空转'],
  dupSkip: ['跳过重复补发'],
  noGo: ['没走成'],
  cmdFail: ['命令失败', '调用失败'],
  alreadyThere: ['已经在'],
  paused: ['暂停中'],
  loopGuard: ['防循环'],
  masterLock: ['master 锁'],
  findLoop: ['找单循环'],
  depart: ['出发：'],
}

export function countSignals(logLines = [], patterns = DEFAULT_PATTERNS) {
  const s = {}
  for (const k of Object.keys(patterns)) s[k] = 0
  for (const l of logLines) {
    const line = String(l || '')
    for (const [k, pats] of Object.entries(patterns)) {
      if (pats.some((p) => line.includes(p))) {
        s[k]++
        break
      }
    }
  }
  return s
}

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v))

/**
 * 诊断：主体给的证据 → 问题清单。
 * 主体可以在 subject.diagnoseExtra(ev, sig) 里追加自己的判断。
 */
export function diagnose(ev, subject) {
  const sig = countSignals(ev.logLines, subject.patterns || DEFAULT_PATTERNS)
  const total = Math.max(1, ev.logLines.length)
  const out = []
  const push = (o) => out.push({ id: `f${out.length + 1}`, auto: false, ...o })

  const idleRate = sig.idle / total
  if (sig.idle >= 20 && idleRate >= 0.15) {
    push({
      kind: 'idle',
      severity: idleRate >= 0.4 ? 'P0' : 'P1',
      title: '空转太多',
      evidence: `今天 ${total} 条日志里「空转」${sig.idle} 条（${Math.round(idleRate * 100)}%）`,
      advice: '空转说明调度没给出可执行的事：要么时间窗没到、要么该做的事没接线。先查接线，再考虑缩间隔。',
    })
  }

  if (sig.cmdFail >= 5) {
    push({
      kind: 'cmd-fail',
      severity: sig.cmdFail >= 15 ? 'P0' : 'P1',
      title: '命令失败多',
      evidence: `今天失败 ${sig.cmdFail} 次，其中「已经在」${sig.alreadyThere} 次、「没走成」${sig.noGo} 次`,
      advice: '多数是重复发同一个命令（目标已经在路上/已经在目的地）。查去重是否生效，状态没变时别补发。',
    })
  }

  if (sig.loopGuard > 0 || sig.masterLock > 0) {
    push({
      kind: 'redirect',
      severity: 'P1',
      title: '目标被改过',
      evidence: `防循环拦 ${sig.loopGuard} 次、master 锁拦 ${sig.masterLock} 次`,
      advice: '有拦截就说明自动调度在跟人工指令抢方向盘。逐条看拦截日志，找出是谁在改。',
    })
  }

  if (subject.routines) {
    const did = String(ev.did || '')
    const missing = subject.routines.filter((r) => !r.test.test(did)).map((r) => r.name)
    if (missing.length) {
      push({
        kind: 'routine-miss',
        severity: missing.includes('吃') ? 'P0' : 'P2',
        title: '固定点漏了',
        evidence: `今天「做过」里没有：${missing.join('、')}`,
        advice: '固定点要在时间窗一到就排进去，别等有感觉了才想起来。',
      })
    }
  }

  const income = (ev.ledger || []).filter((r) => /income|work|delivery|sale|scrap/.test(String(r.kind || '')))
  const spent = (ev.ledger || []).filter((r) => /expense/.test(String(r.kind || '')))
  if (subject.expectLedger && income.length + spent.length === 0 && subject.expectLedger.test(String(ev.did || ''))) {
    push({
      kind: 'no-ledger',
      severity: 'P2',
      title: '干了活没记账',
      evidence: '有干活痕迹，但账本今天 0 条',
      advice: '收工回执一到就记账，别攒到晚上靠回忆。',
    })
  }

  const items = Array.isArray(ev.plan?.items) ? ev.plan.items : []
  const unrealized = items.filter((it) => {
    const t = String(it.text || '')
    const key = (t.match(/去\s*([^\s，,。]{2,8})/) || [])[1] || ''
    if (!key) return false
    return !String(ev.visited || '').includes(key) && !String(ev.did || '').includes(key)
  })
  if (unrealized.length >= 2) {
    push({
      kind: 'plan-gap',
      severity: 'P2',
      title: '日程排了但没去做',
      evidence: `${items.length} 条日程里 ${unrealized.length} 条看不到落地痕迹`,
      advice: '日程条目要能被认出来（带地点/动作）；认不出的别排，免得占着时间格。',
    })
  }

  if (typeof subject.diagnoseExtra === 'function') {
    try {
      for (const x of subject.diagnoseExtra(ev, sig) || []) push(x)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/engine.mjs", e) }
  }

  return { findings: out, signals: sig, total }
}

/**
 * 参数建议：空转多 → 缩间隔；失败多 → 拉间隔。
 * 只动 subject.paramBounds 里的键。
 */
export function proposeParams(ev, diag, subject) {
  const bounds = subject.paramBounds || {}
  const cfg = ev.state?.config || {}
  const sig = diag.signals || {}
  const total = Math.max(1, diag.total || 1)
  const props = []
  const add = (key, delta, why) => {
    if (!bounds[key]) return
    const cur = Number(cfg[key])
    if (!Number.isFinite(cur)) return
    const next = clamp(cur + delta, bounds[key])
    if (next === cur) return
    props.push({ key, from: cur, to: next, why })
  }

  const idleRate = (sig.idle || 0) / total
  if (idleRate >= 0.35) {
    add('idleMin', -2, `空转占 ${Math.round(idleRate * 100)}%，缩间隔更主动`)
    add('gapMin', -1, `空转占 ${Math.round(idleRate * 100)}%，两步之间别等太久`)
  }
  if ((sig.cmdFail || 0) >= 10) {
    add('gapMin', +2, `今天命令失败 ${sig.cmdFail} 次，间隔拉长避免重复补发`)
    add('urgentGapMin', +1, `今天命令失败 ${sig.cmdFail} 次，急事也缓一拍`)
  }
  if ((sig.paused || 0) >= 30) {
    add('gapMin', +1, `今天暂停 ${sig.paused} 拍，间隔略拉长`)
  }

  const byKey = new Map()
  for (const p of props) byKey.set(p.key, p)
  return [...byKey.values()]
}

/** 应用：备份旧值，只动白名单，返回变更记录。 */
export function applyParams(state, props, subject, now = Date.now()) {
  const applied = []
  if (!Array.isArray(props) || !props.length) return applied
  const bounds = subject.paramBounds || {}
  const cfg = (state.config = state.config || {})
  const historyKey = subject.historyKey || 'evolveHistory'
  const history = Array.isArray(state[historyKey]) ? state[historyKey] : []
  for (const p of props) {
    if (!bounds[p.key]) continue
    const cur = Number(cfg[p.key])
    if (cur !== Number(p.from)) continue
    const next = clamp(Number(p.to), bounds[p.key])
    if (!Number.isFinite(next) || next === cur) continue
    cfg[p.key] = next
    const row = { at: now, key: p.key, from: cur, to: next, why: p.why }
    applied.push(row)
    history.push(row)
  }
  state[historyKey] = history.slice(-60)
  return applied
}

/** 回滚最近一次参数调整。 */
export function rollbackLast(state, subject, now = Date.now()) {
  const historyKey = subject.historyKey || 'evolveHistory'
  const history = Array.isArray(state[historyKey]) ? state[historyKey] : []
  if (!history.length) return null
  const last = history[history.length - 1]
  const cfg = (state.config = state.config || {})
  cfg[last.key] = last.from
  state[historyKey] = history.slice(0, -1)
  return { key: last.key, restored: last.from, was: last.to, at: now }
}

/** 出报告（markdown）。 */
export function renderReport({ name, day, diag, props, applied, dryRun = false, skipped = '', now = Date.now() }) {
  const t = new Date(now + 8 * 3600e3).toISOString().slice(11, 16)
  const L = []
  L.push(`# ${name}自进化 · ${day} ${t}`)
  L.push('')
  const s = diag.signals || {}
  L.push(`今天日志 ${diag.total} 条；信号：${Object.entries(s).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join('、') || '无'}`)
  L.push('')
  L.push('## 查出来的问题')
  if (!diag.findings.length) L.push('- 没有发现明显问题')
  for (const f of diag.findings) {
    L.push(`- **[${f.severity}] ${f.title}**：${f.evidence}`)
    L.push(`  - 怎么办：${f.advice}`)
    L.push(`  - 能不能自动办：${f.auto ? '能' : '不能，要人看'}`)
  }
  L.push('')
  L.push('## 参数调整（本地、不花 token）')
  if (!props.length) L.push('- 这次不用调')
  for (const p of props) {
    const done = applied.find((a) => a.key === p.key && a.to === p.to)
    // 2026-12-09 修：原来「没生效」只有一种说法，其实两种原因差很远——
    // 今天已经调过一次（同一份报告里再跑必然这样）跟「值被别处改过/超界」要分开说。
    const mark = done
      ? '（已生效）'
      : dryRun
        ? '（干跑，没改）'
        : skipped === 'today-done'
          ? '（今天已经调过，没重复调）'
          : '（没生效：值被别处改过或超界）'
    L.push(`- ${p.key}: ${p.from} → ${p.to}${mark} —— ${p.why}`)
  }
  L.push('')
  L.push('## 要人批的（规矩/代码）')
  const need = diag.findings.filter((f) => !f.auto)
  if (!need.length) L.push('- 没有')
  for (const f of need) L.push(`- [ ] [${f.severity}] ${f.title} → ${f.advice}`)
  L.push('')
  return L.join('\n')
}

/**
 * 跑一轮。
 * @param {object} o
 *  - subject：主体适配器（collect/paramBounds/historyKey/suggestFile/name/routines…）
 *  - state：主体的状态对象（含 config），引擎会原地改并交给 subject.save
 */
export function runEvolution({ subject, state, day, now = Date.now(), dryRun = false, force = false, save } = {}) {
  if (!subject || typeof subject.collect !== 'function') throw new Error('subject 缺 collect()')
  const dayKey = day || new Date(now + 8 * 3600e3).toISOString().slice(0, 10)
  const ev = subject.collect({ day: dayKey, now })
  ev.state = state
  const diag = diagnose(ev, subject)
  const props = proposeParams(ev, diag, subject)

  const markerKey = subject.markerKey || 'lastEvolveDay'
  const already = state?.[markerKey] === dayKey
  const canApply = !dryRun && (force || !already)
  const applied = canApply ? applyParams(state, props, subject, now) : []
  const skippedReason = dryRun ? 'dry-run' : canApply ? '' : 'today-done'
  const report = renderReport({ name: subject.name || '自进化', day: dayKey, diag, props, applied, dryRun, skipped: skippedReason, now })

  // 待批清单
  let suggestWrote = ''
  if (!dryRun && subject.suggestFile) {
    try {
      fs.mkdirSync(path.dirname(subject.suggestFile), { recursive: true })
      const head = fs.existsSync(subject.suggestFile)
        ? ''
        : `# ${subject.name || ''}自进化待批（规矩/代码，只增不删）\n\n> 插件自己出的建议；人点头才改。参数那类不在这里，插件自己调、可回滚。\n\n`
      const need = diag.findings.filter((f) => !f.auto)
      if (need.length) {
        const old = fs.existsSync(subject.suggestFile) ? fs.readFileSync(subject.suggestFile, 'utf8') : ''
        const fresh = need.filter((f) => !old.includes(`${dayKey} [${f.severity}] ${f.title}`))
        if (fresh.length) {
          // 2026-12-14 横向搜索（master 定）：写待批前先横向查——同标题以前报过几次 + 因果库有没有相关边
          const causalFile = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'memory-index', 'causal.jsonl')
          let causalLines = []
          try {
            if (fs.existsSync(causalFile)) {
              causalLines = fs.readFileSync(causalFile, 'utf8').split('\n').filter(Boolean).slice(-3000)
            }
          } catch (e) { silent('C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/engine.mjs', e) }
          const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const related = (f) => {
            const bits = []
            const times = (old.match(new RegExp(`\\] ${esc(f.title)}：`, 'g')) || []).length
            if (times > 0) bits.push(`同标题待批里已出现 ${times} 次`)
            const ws = [...new Set((String(f.title).match(/[\u4e00-\u9fa5A-Za-z]{2,}/g) || []))].filter((w) => w.length >= 2).slice(0, 4)
            if (ws.length) {
              const hit = causalLines.filter((l) => ws.some((w) => l.includes(w))).slice(-1)[0]
              if (hit) {
                try {
                  const o = JSON.parse(hit)
                  const from = String(o.from || o.cause || '').slice(0, 40)
                  const to = String(o.to || o.effect || '').slice(0, 40)
                  if (from || to) bits.push(`因果：${from} → ${to}`)
                } catch { /* 不是 json 就跳过 */ }
              }
            }
            return bits.length ? `｜相关：${bits.join('；')}` : ''
          }
          fs.appendFileSync(
            subject.suggestFile,
            head + fresh.map((f) => `- [ ] ${dayKey} [${f.severity}] ${f.title}：${f.advice}（依据：${f.evidence}）${related(f)}`).join('\n') + '\n',
            'utf8',
          )
        }
      }
      suggestWrote = subject.suggestFile
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/engine.mjs", e) }
  }

  // 报告落盘
  let reportFile = ''
  if (!dryRun && subject.stateDir) {
    try {
      fs.mkdirSync(subject.stateDir, { recursive: true })
      reportFile = path.join(subject.stateDir, `evolve-${dayKey}.md`)
      fs.writeFileSync(reportFile, report, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/engine.mjs", e) }
  }

  if (state) {
    state[markerKey] = canApply && applied.length ? dayKey : state[markerKey]
    state.lastEvolve = { day: dayKey, at: now, findings: diag.findings.length, applied: applied.length }
    if (typeof save === 'function') {
      try { save(state) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-evolve/lib/engine.mjs", e) }
    }
  }

  return {
    day: dayKey,
    report,
    findings: diag.findings,
    proposals: props,
    applied,
    reportFile,
    suggestFile: suggestWrote,
    skipped: canApply ? '' : dryRun ? 'dry-run' : 'today-done',
  }
}

// 引擎保持纯逻辑：文件读写走 node:fs / node:path（顶部 import），
// 宿主不用再注入 IO。

export default {
  DEFAULT_PATTERNS,
  countSignals,
  diagnose,
  proposeParams,
  applyParams,
  rollbackLast,
  renderReport,
  runEvolution,
}
