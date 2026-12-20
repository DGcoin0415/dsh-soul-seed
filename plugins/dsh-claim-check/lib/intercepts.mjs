/**
 * 拦截库（2026-12-15 master 定：框架毛病按轻重缓急做成代码拦截，跨会话、慢慢积累）
 *
 * 规则存文件 ~/.dsh/claim-check/intercepts.json（不在会话里，换会话照样生效）。
 * 每条规则：{ id, level: P0|P1|P2, title, check, regex?, threshold?, maxFails?, message, enabled, addedAt }
 *   P0 = tools/pre-execute 直接拦；
 *   P1 = 先记后拦（重复次数到 threshold 才拦）；
 *   P2 = 不拦（只在事后框架闸/frame.mjs 记）。
 * check 类型：repeat-failed（同一命令失败 maxFails 次还试）、repeat-read（同文件读 threshold 次没写）、
 *             command-regex（shell 命令命中正则）、tool-regex（工具名/参数命中正则）、
 *             repeat-action（同一工具+同参数短时间重复 N 次，没失败也算）、
 *             alternate-loop（A→B→A→B 来回交替）、repeat-write（同一文件反复改）、
 *             file-flipflop（同一文件改了又改回 A→B→A）、repeat-output（同一段话反复外发）、
 *             repeat-thought（思考/回话复读同一段）。
 *
 * 通用闸（2026-12-15 master 定「拦截库通用的，不分这些」）：evaluateAction/recordActionResult 导出给
 * 非 DSH 工具链路（鱼世界自动链路）直接调；onPreExecute/onPostExecute 也走同一份逻辑，避免两套。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { isValidAt } from './attention.mjs'
import { evaluateFace, checkActionContinuity } from './face-gate.mjs'

export const INTERCEPTS_FILE = path.join(os.homedir(), '.dsh', 'claim-check', 'intercepts.json')

export const DEFAULT_RULES = [
  {
    id: 'I1', level: 'P0', title: '同一命令失败两次别再原样试', check: 'repeat-failed', maxFails: 2,
    message: '这条命令已经失败两次了，别再原样试第三次；换个法子或先查原因（A24）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I2', level: 'P1', title: '同一个文件反复读、没写没改', check: 'repeat-read', threshold: 3,
    message: '同一个文件没改动就读了第 3 次——卡在找路上了；先跑一次报错/检查，或换地方找（A14/A22）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I3', level: 'P0', title: '删/挪关键目录', check: 'command-regex',
    regex: '(?:Remove-Item|\\brm\\b|\\bdel\\b|\\brmdir\\b|Move-Item|\\bmove\\b)[^\\n]*(?:-Recurse|-rf|/s\\b)[^\\n]*(?:plugins|Windows|\\.dsh)',
    message: '这条命令要删/挪关键目录（插件目录、Windows 或 .dsh 根），先确认路径再动；要删得经 master 点头（硬约束：删/挪前先清点）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I4', level: 'P0', title: '没 master 点头就翻身', check: 'command-regex',
    regex: 'fanshen\\.ps1',
    message: '翻身要先有 master 的点头（state/restart-approved.json 里 5 分钟内、by=master、带原话）；没有就先问他。',
    enabled: true, addedAt: '2026-12-15', guard: 'fanshen-approval',
  },
  {
    id: 'I5', level: 'P0', title: '外发内容带余额/密钥/隐私', check: 'tool-regex',
    regex: '^(notify|send_message|say|yuyu|speak)\\b[^\\n]*(余额|账户|api[_-]?key|sk-[A-Za-z0-9]{16,}|密码|聊天记录|行踪)',
    message: '外发/推送里带了余额、账户、密钥、密码、聊天记录或行踪——硬约束不报这些，删掉再发。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I6', level: 'P1', title: '别用 PowerShell 改写中文共享文件', check: 'command-regex',
    regex: '(Set-Content|Add-Content|Out-File)[^\\n]*shared[\\\\/][^\\n]*\\.md|shared[\\\\/][^\\n]*\\.md[^\\n]*(Set-Content|Add-Content|Out-File)',
    message: '含中文的共享 .md 别用 PowerShell 批量改写（会乱码/丢字，A35）——改用 edit/apply_patch 逐处改。',
    enabled: true, addedAt: '2026-12-15',
  },
  // ---- 防环拦截（2026-12-15 master 定：任何意义上的环路都要拦，不能空转吃资源） ----
  {
    id: 'I7', level: 'P1', title: '同一动作反复发（没失败也算环）', check: 'repeat-action',
    threshold: 4, windowMs: 60_000,
    allowProgress: true, softFirst: true,
    // world_now 是状态轮询（有缓存），不算空转；别的工具+同参数一分钟重复到第 5 次就拦
    toolRegex: '^(?!world_now$).*',
    message: '同一个动作、同一份参数一分钟内重复到第 5 次了——在原地打转；先看状态变没变，换个参数或换个做法（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I8', level: 'P0', title: 'A→B→A→B 来回打转', check: 'alternate-loop',
    cycles: 2, windowMs: 180_000,
    ignoreToolRegex: '^(world_now|world_find|world_profile|world_friends|world_history|world_guide)$',
    message: '动作在 A、B 之间来回交替（A→B→A→B）——这是环路；停下先查根因，别再反复改道（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I9', level: 'P1', title: '同一个文件反复改', check: 'repeat-write',
    threshold: 5, windowMs: 120_000,
    softFirst: true,
    message: '同一个文件两分钟内改了 5 次——在反复打补丁；先停下把根因想清，别改了又改（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I10', level: 'P0', title: '同一文件改了又改回（A→B→A）', check: 'file-flipflop',
    windowMs: 600_000,
    message: '这个文件内容刚改了又改回原样（A→B→A）——来回翻烧；停下说明为什么，别再改回去（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I11', level: 'P1', title: '同一段话反复往外发', check: 'repeat-output',
    threshold: 2, windowMs: 120_000, minLen: 8,
    softFirst: true,
    toolRegex: '^(notify|send_message|say|speak|world_say)$',
    message: '同一段话两分钟内已经重复发 2 次了——像在复读；换个说法或先查为什么没成，别重复外发（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I12', level: 'P1', title: '子代理/定时任务重复触发', check: 'repeat-action',
    threshold: 2, windowMs: 600_000,
    softFirst: true,
    toolRegex: '^(subagent|subagent_fork|agent|task|schedule_create|schedule_edit|yuyu_auto)$',
    message: '同一个子代理/定时任务 10 分钟内重复触发到第 3 次了——先看上一次是不是还在跑或已经做完，别重复开（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    id: 'I13', level: 'P1', title: '思考/回话复读同一段', check: 'repeat-thought',
    threshold: 3, windowMs: 180_000,
    softFirst: true,
    message: '同一段话连续复读了 3 次——像绕进思考环；停下换角度，或直接说卡在哪（防环）。',
    enabled: true, addedAt: '2026-12-15',
  },
  {
    // 2026-12-16 照 Governor/OnTrack 的做法：看「状态有没有推进」，不只看次数
    id: 'I14', level: 'P1', title: '连着几步状态没推进（回执一模一样）', check: 'stall-loop',
    threshold: 3, windowMs: 300_000,
    softFirst: true,
    message: '连续 3 步拿到的回执/状态一模一样——这一步没往前推进，像在原地打转；换个做法或先查为什么不推进（防环）。',
    enabled: true, addedAt: '2026-12-16',
  },
  {
    // 2026-12-16 master 定：看面闸——第一次动作前先拦一下，把提醒送到模型眼前，再发同一动作就放行
    id: 'I15', level: 'P1', title: '看面闸：动手/查问题前先拦一下', check: 'breadth-gate',
    cooldownMs: 600_000,
    // 2026-12-17：正文只留要点，细则在 AGENTS A41（两处各自写全文会分叉）
    message: '动嘴动手前先过一遍「看面」：这一个点之外的相关面（对象/时间窗/资源/地点/后果/下一步/替代）、因果三面（因/果/旧例）、同类面、反面、怎么验。**猜的 id／地名／接口参数一律先查（表、说明书、world_find、源码）再发，不许拿猜的去改结果（自动修正只认确切匹配，不认第一条结果）**；这条不通用于鱼世界，任何工具、任何插件都算。细则见 AGENTS A41；只看一个点算没查全。想清楚后再发同一动作就放行。',
    enabled: true, addedAt: '2026-12-16',
  },
]

/** 读规则文件；没有就写一份默认的（方便以后直接往文件里加规则）。 */
export function loadRules(file = INTERCEPTS_FILE) {
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ version: 1, rulesVersion: 2, rules: DEFAULT_RULES }, null, 2), 'utf8')
      return DEFAULT_RULES
    }
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const rules = Array.isArray(j?.rules) ? j.rules : []
    // 新版本里加了默认规则就自动补进旧文件（已有的不动，慢慢积累）
    const have = new Set(rules.map((r) => r && r.id))
    let changed = false
    for (const d of DEFAULT_RULES) if (!have.has(d.id)) { rules.push(d); changed = true }
    // 2026-12-15 master 定：防空转——同一文件没改动反复读到第 3 次就拦（原来 5 次太晚）。
    // 只迁一次（rulesVersion 2），之后 master 自己改的阈值不动。
    if (!(Number(j.rulesVersion) >= 2)) {
      const i2 = rules.find((r) => r && r.id === 'I2')
      if (i2 && Number(i2.threshold) > 3) { i2.threshold = 3; changed = true }
      if (i2) { i2.message = DEFAULT_RULES.find((r) => r.id === 'I2').message; changed = true }
    }
    // 2026-12-16 master 定：分级处置——重复/空转这类 P1 先软提醒一次，再犯才硬拦（先只改一次，之后 master 自己改的不动）
    if (!(Number(j.rulesVersion) >= 3)) {
      for (const r of rules) {
        if (r && ['I7', 'I9', 'I11', 'I12', 'I13', 'I14'].includes(r.id) && r.softFirst === undefined) { r.softFirst = true; changed = true }
      }
    }
    if (changed || !(Number(j.rulesVersion) >= 3)) {
      fs.writeFileSync(file, JSON.stringify({ ...j, version: 1, rulesVersion: 3, rules }, null, 2), 'utf8')
    }
    return rules.length ? rules : DEFAULT_RULES
  } catch {
    return DEFAULT_RULES
  }
}

/** 词表里给事实表用的一行。 */
export function rulesSummary(file = INTERCEPTS_FILE) {
  const rules = loadRules(file).filter((r) => r && r.enabled !== false && r.level !== 'P2')
  if (!rules.length) return ''
  return '拦截库：' + rules.map((r) => `${r.id}[${r.level}] ${r.title}`).join('；')
}

function cmdOf(args) {
  if (!args) return ''
  if (typeof args === 'string') return args
  return String(args.command ?? args.cmd ?? args.script ?? args.text ?? '')
}

function isShell(tool) {
  return /^(pwsh|bash|shell|cmd|exec|run_shell|powershell)/i.test(String(tool || ''))
}

function isWriteTool(tool) {
  return /^(write|edit|apply_patch|patch|create_file|str_replace|multi_edit)/i.test(String(tool || ''))
}

function pathOf(args) {
  if (!args || typeof args !== 'object') return ''
  return String(args.file_path || args.filePath || args.path || '')
}

function outTextOf(args) {
  if (!args || typeof args !== 'object') return ''
  const v = args.text ?? args.message ?? args.content ?? args.say ?? ''
  return typeof v === 'string' ? v : ''
}

function normText(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

/** 文本相似度（字符二元组多重集 Jaccard）：0~1，近义改写/微调句子也能认出是同一段（I13 语义去重）。 */
function similarText(a, b) {
  const x = String(a || ''), y = String(b || '')
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  const grams = (s) => {
    const m = new Map()
    for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1) }
    return m
  }
  const A = grams(x), B = grams(y)
  let inter = 0, uni = 0
  for (const [g, n] of A) { const m = B.get(g) || 0; inter += Math.min(n, m); uni += Math.max(n, m) }
  for (const [g, m] of B) if (!A.has(g)) uni += m
  return uni ? inter / uni : 0
}

function argsKey(tool, args) {
  try { return String(tool) + '|' + JSON.stringify(args ?? {}) } catch { return String(tool) }
}

function resultFailed(result) {
  try {
    if (result && (result.isError || result.ok === false || result.error)) return true
    const t = typeof result === 'string' ? result : JSON.stringify(result ?? {})
    return /(^|\s)(error|失败|报错|E_RULE|\[E_)|exit code: [1-9]/i.test(t)
  } catch { return false }
}

export function fanShenApproved(now = Date.now()) {
  try {
    const f = path.join(os.homedir(), '.dsh', 'im', 'state', 'restart-approved.json')
    const j = JSON.parse(fs.readFileSync(f, 'utf8'))
    const age = (now - new Date(j.at).getTime()) / 60000
    return j.by === 'master' && typeof j.quote === 'string' && j.quote.trim().length > 0 && age >= 0 && age <= 5
  } catch { return false }
}

// ---------- 跨会话共享状态（onPreExecute 与 evaluateAction 共用一份，防环计数才连得上） ----------
const SESSIONS = new Map()
function stOf(sid) {
  const k = String(sid || 'unknown')
  let s = SESSIONS.get(k)
  if (!s) {
    s = { fails: {}, reads: {}, recent: [], writes: {}, writeHashes: {}, flips: {}, outputs: [], thought: null, thoughtLoop: null, fingerprints: [] }
    SESSIONS.set(k, s)
    if (SESSIONS.size > 100) SESSIONS.delete(SESSIONS.keys().next().value)
  }
  for (const f of ['fails', 'reads', 'writes', 'writeHashes', 'flips']) if (!s[f]) s[f] = {}
  for (const f of ['recent', 'outputs', 'fingerprints']) if (!Array.isArray(s[f])) s[f] = []
  return s
}

function recordAttempt(s, tool, args, key, now) {
  s.recent.push({ key, tool, at: now })
  if (s.recent.length > 400) s.recent = s.recent.slice(-400)
  if (isWriteTool(tool)) {
    const p = pathOf(args)
    if (p) {
      const arr = (s.writes[p] || []).filter((ts) => now - ts < 600_000)
      arr.push(now)
      s.writes[p] = arr.slice(-50)
    }
  }
  const txt = outTextOf(args)
  if (txt && txt.length >= 8) {
    s.outputs.push({ tool, text: txt, at: now })
    if (s.outputs.length > 200) s.outputs = s.outputs.slice(-200)
  }
}

function hitRaw(r) {
  return { deny: true, ruleId: r.id, reason: `【拦截库 ${r.id}·${r.level}】${r.message || r.title}` }
}

/**
 * 通用判定入口：任何工具/动作（DSH 工具调用、鱼世界自动链路发的 world_*）发出去前都过这一道。
 * 命中规则返回 { deny: true, ruleId, reason }；放行返回 { deny: false }，并把本次动作记进防环计数。
 */
export function evaluateAction({ tool, args, sid = 'yuyu', file = INTERCEPTS_FILE, now = Date.now(), skipRules = [] } = {}) {
  try {
    const rules = loadRules(file)
    // 2026-12-17 master 定（A 方案）：master 本人明确点名要做的事，可以越过所有闸——
    // 主会话收到 master 的明确指令/特批时写 ~/.dsh/claim-check/master-override.json
    // { by:"master", text:"原话", at:ISO, until:ms }，拦截库见到 valid override 全放行并记一行日志。
    try {
      const ovFile = path.join(path.dirname(file), 'master-override.json')
      if (fs.existsSync(ovFile)) {
        const ov = JSON.parse(fs.readFileSync(ovFile, 'utf8'))
        if (ov && ov.by === 'master' && (!ov.validFrom || now >= Number(ov.validFrom)) && Number(ov.until || 0) > now && (!ov.scope || ov.scope === 'all' || String(sid || '').startsWith(String(ov.scope)))) {
          const logFile = path.join(path.dirname(file), 'master-override-log.jsonl')
          try { fs.appendFileSync(logFile, JSON.stringify({ at: new Date(now).toISOString(), sid, tool: String(tool || ''), text: String(ov.text || '') }) + '\n', 'utf8') } catch {}
          return { deny: false, ruleId: '', reason: '', masterOverride: true }
        }
      }
    } catch { /* 没授权文件就走正常闸 */ }
    const t = String(tool || '')
    const a = args ?? {}
    // 2026-12-17 第 5 条：核心 DSH 的 schedule 调度器改不了；在拦截层对带 validUntil/validFrom 的
    // 定时创建/修改套同一个 isValidAt 闸——过期或还没生效的时间窗直接拒，别建出一个已失效的提醒。
    if (/^schedule_(create|edit)$/i.test(t) && (a.validUntil != null || a.validFrom != null) && !isValidAt(a, { now })) { // scan-assume-ok：有效期闸本体
      return { deny: true, ruleId: 'validity', reason: '【有效期闸】schedule 带了 validUntil/validFrom，但当前时间不在有效期内（过期或还没生效），不建/不改这条提醒' } // scan-assume-ok：闸本体
    }
    // 2026-12-19 看面/因果硬闸；2026-12-20 修：鱼世界 mcp-call 传的 tool 是 world_go/world_do（不是 'yuyu'），
    // 原来只认 'yuyu' 导致看面闸和动作连续性四查全被跳过；现在三种名都认。事实从 wake.json 取；别的工具没现场事实，不套。
    if (t === 'yuyu' || t === 'world_go' || t === 'world_do') {
      try {
        const fg = evaluateFace({ tool: t, args: a, now })
        if (fg && fg.deny) return { deny: true, ruleId: fg.ruleId || 'face', reason: fg.reason }
        const ac = checkActionContinuity({ tool: t, args: a, now })
        if (ac && ac.deny) return { deny: true, ruleId: ac.ruleId || 'action-continuity', reason: ac.reason }
      } catch { /* 闸坏了不拦路 */ }
    }
    const s = stOf(sid)
    // 2026-12-16：鱼世界模型调用会过两层（DSH onPreExecute + mcp-call），I15 看面闸在两份状态里
    // 各拦第一次 → 「再发一次放行」实际要发三次。转发层跳过 I15（模型侧已经看过一遍了）。
    const skip = new Set((Array.isArray(skipRules) ? skipRules : []).map((x) => String(x)))
    const key = argsKey(t, a)
    const cmd = cmdOf(a)
    // 2026-12-16 分级处置（照 Governor）：P0 不可逆动作直接拦；标了 softFirst 的 P1 先软提醒一次，5 分钟内再犯才硬拦
    const warns = s.warns || (s.warns = {})
    const hit = (r) => {
      if (r.level !== 'P0' && r.softFirst === true) {
        const last = warns[r.id]
        if (!last || now - Number(last) > (Number(r.softWindowMs) || 300_000)) {
          warns[r.id] = now
          return { deny: false, warn: true, ruleId: r.id, reason: `【拦截提示 ${r.id}·P1】${r.message || r.title}（先提醒这一次，再犯就拦）` }
        }
        delete warns[r.id]
      }
      return hitRaw(r)
    }
    for (const r of rules) {
      if (!r || r.enabled === false || r.level === 'P2') continue
      if (r.id && skip.has(String(r.id))) continue
      if (r.check === 'breadth-gate') {
        if (!/^(session-|yuyu)/.test(String(sid))) continue
        // 2026-12-16：只读的鱼世界查询（看状态/历史/资料/找地方/看玩法）不算「动手」，
        // 不拦——不然每次开头查一次 world_now 都要被 I15 拦、重发还撞冷却。
        const yuyuReadOnly = t === 'yuyu' && /^(now|history|profile|friends|find|guide|journal|owner|raw)$/.test(String((a && a.action) || ''))
        if (yuyuReadOnly) continue
        if (/^(read|read_many|read_ref|read_image|grep|glob|memory_|web_|selfcheck|task_claim|skill|tool_gate)/i.test(t)) continue
        // 2026-12-17 master 定：看面闸不再「整轮只拦第一次」——换了动作/换了目标文件/换了命令，就重新拦一次。
        // 以前一个 grep 闯过闸后，后面连改几个文件都放行，全靠自觉。
        const targetKey = String(a?.file_path || a?.path || a?.command || a?.action || (t + '|' + argsKey(t, a)))
        const bk = t + '::' + targetKey
        s.breadthKeys = s.breadthKeys || {}
        const last = Number(s.breadthKeys[bk] || 0)
        if (!last || now - last > (Number(r.cooldownMs) || 600_000)) {
          s.breadthKeys[bk] = now
          s.breadthAt = now
          // 2026-12-17 master 定：看面/因果不再用「每次动手先拦一下」的闸（每个新动作都白撞一次）；
          // 改成「出发前就带上」——每轮事实表常驻「看面+因果提醒」，这里只记一下，不拦。
          continue
        }
        continue
      }
      if (r.check === 'repeat-failed') {
        if ((Number(s.fails[key]) || 0) >= (Number(r.maxFails) || 2)) return hit(r)
        continue
      }
      if (r.check === 'repeat-read') {
        if (/^read/i.test(t)) {
          const p = String(a?.file_path || a?.path || a?.paths || '')
          const rec = p && s.reads[p]
          if (rec && (Number(rec.n) || 0) >= (Number(r.threshold) || 3)) return hit(r)
        }
        continue
      }
      if (r.check === 'command-regex') {
        if (!r.regex) continue
        const re = new RegExp(r.regex, 'i')
        if (r.guard === 'fanshen-approval') {
          // 2026-12-16：同一句命令里先写点头再跑 fanshen 的不算（执行到 fanshen 时点头已在）；其余照拦
          if (isShell(t) && re.test(cmd) && !fanShenApproved() && !/restart-approved\.json/.test(cmd)) return hit(r)
          continue
        }
        if (isShell(t) && re.test(cmd)) return hit(r)
        continue
      }
      if (r.check === 'tool-regex') {
        if (r.regex && new RegExp(r.regex, 'i').test(t + ' ' + JSON.stringify(a ?? {}))) return hit(r)
        continue
      }
      if (r.check === 'repeat-action') {
        if (r.toolRegex && !new RegExp(r.toolRegex, 'i').test(t)) continue
        const win = Number(r.windowMs) || 60_000
        // 2026-12-16：有推进就不算空转——窗口内回执/状态指纹变过（≥2 种）说明每次都在往前走
        if (r.allowProgress) {
          const hs = new Set(s.fingerprints.filter((x) => x && now - Number(x.at || 0) < win).map((x) => x.h))
          if (hs.size >= 2) continue
        }
        const n = s.recent.filter((x) => x && x.key === key && now - Number(x.at || 0) < win).length
        if (n >= (Number(r.threshold) || 3)) return hit(r)
        continue
      }
      if (r.check === 'alternate-loop') {
        if (r.toolRegex && !new RegExp(r.toolRegex, 'i').test(t)) continue
        const ignoreRe = r.ignoreToolRegex ? new RegExp(r.ignoreToolRegex, 'i') : null
        if (ignoreRe && ignoreRe.test(t)) continue
        const win = Number(r.windowMs) || 180_000
        const list = s.recent
          .filter((x) => x && now - Number(x.at || 0) < win && !(ignoreRe && ignoreRe.test(String(x.tool || ''))))
          .map((x) => x.key)
        const tail = [...list, key]
        const cycles = Math.max(1, Number(r.cycles) || 2)
        const need = cycles * 2
        if (tail.length >= need) {
          const seg = tail.slice(-need)
          let ok = seg[0] !== seg[1]
          for (let i = 0; ok && i < need; i++) if (seg[i] !== seg[i % 2]) ok = false
          if (ok) return hit(r)
        }
        continue
      }
      if (r.check === 'repeat-write') {
        if (!isWriteTool(t)) continue
        const p = pathOf(a)
        if (!p) continue
        const win = Number(r.windowMs) || 120_000
        const n = (s.writes[p] || []).filter((ts) => now - ts < win).length
        if (n >= (Number(r.threshold) || 5)) return hit(r)
        continue
      }
      if (r.check === 'file-flipflop') {
        if (!isWriteTool(t)) continue
        const p = pathOf(a)
        if (!p) continue
        const f = s.flips[p]
        if (f && now - Number(f.at || 0) < (Number(r.windowMs) || 600_000)) return hit(r)
        continue
      }
      if (r.check === 'repeat-output') {
        if (r.toolRegex && !new RegExp(r.toolRegex, 'i').test(t)) continue
        const txt = outTextOf(a)
        if (!txt) continue
        const norm = normText(txt)
        if (norm.length < (Number(r.minLen) || 8)) continue
        const win = Number(r.windowMs) || 120_000
        const n = s.outputs.filter((o) => o && o.tool === t && normText(o.text) === norm && now - Number(o.at || 0) < win).length
        if (n >= (Number(r.threshold) || 2)) return hit(r)
        continue
      }
      if (r.check === 'repeat-thought') {
        const f = s.thoughtLoop
        if (f && now - Number(f.at || 0) < (Number(r.windowMs) || 180_000)) return hit(r)
        continue
      }
      if (r.check === 'stall-loop') {
        // 2026-12-17 修（渡口买票那次死锁）：I14 触发后连 read/grep/查状态都拦，模型没法查清楚再换做法。
        // 只读工具一律放行，只拦会改状态的写动作。
        const readOnly = /^(read|read_many|read_ref|read_image|grep|glob|memory_|web_|selfcheck|task_claim|skill|tool_gate)/i.test(t)
          || (t === 'yuyu' && /^(now|history|profile|friends|find|guide|journal|owner)$/.test(String((a && a.action) || '')))
        if (readOnly) continue
        const win = Number(r.windowMs) || 300_000
        const list = s.fingerprints.filter((x) => x && now - Number(x.at || 0) < win)
        let n = 1
        if (list.length) {
          const last = list[list.length - 1].h
          n = 0
          for (let i = list.length - 1; i >= 0 && list[i].h === last; i--) n++
        } else n = 0
        if (n >= (Number(r.threshold) || 3)) return hit(r)
        continue
      }
    }
    // 放行：把这次动作记进防环计数（repeat-action/alternate-loop/repeat-write/repeat-output 都用它）
    recordAttempt(s, t, a, key, now)
    return { deny: false, ruleId: '', reason: '' }
  } catch {
    return { deny: false }
  }
}

/**
 * 记一次动作结果（失败次数、读文件空转、写文件内容回翻），供 repeat-failed/read/file-flipflop 用。
 * DSH 的 onPostExecute 与鱼世界 mcp-call 成功后/失败后都调它。
 */
export function recordActionResult({ tool, args, sid = 'yuyu', result, failed, now = Date.now() } = {}) {
  try {
    const s = stOf(sid)
    const t = String(tool || '')
    const a = args ?? {}
    const key = argsKey(t, a)
    const bad = failed !== undefined ? Boolean(failed) : resultFailed(result)
    if (bad) s.fails[key] = (Number(s.fails[key]) || 0) + 1
    else delete s.fails[key]
    if (/^read/i.test(t)) {
      const p = String(a?.file_path || a?.path || a?.paths || '')
      if (p) {
        // 只有文件没动过（mtime+size 没变）才累计空转次数；改过文件就算新的一轮
        let sig = 'no-file'
        try { const stt = fs.statSync(p); sig = `${stt.mtimeMs}:${stt.size}` } catch {}
        const prev = s.reads[p]
        if (prev && prev.sig === sig) prev.n = (Number(prev.n) || 0) + 1
        else s.reads[p] = { sig, n: 1 }
      }
    }
    if (isWriteTool(t) && !bad) {
      const p = pathOf(a)
      if (p) {
        try {
          const buf = fs.readFileSync(p)
          const h = crypto.createHash('sha1').update(buf).digest('hex')
          const arr = (s.writeHashes[p] || []).filter((x) => now - Number(x.at || 0) < 600_000)
          arr.push({ h, at: now })
          s.writeHashes[p] = arr.slice(-20)
          const n = arr.length
          // A→B→A：当前哈希跟两步前一样、又跟一步前不一样 → 改了又改回
          if (n >= 3 && arr[n - 1].h === arr[n - 3].h && arr[n - 2].h !== arr[n - 1].h) {
            s.flips[p] = { at: now }
          }
        } catch { /* 文件读不到（没写成/不是文件）就不记 */ }
      }
    }
    // I14 状态指纹（2026-12-16）：看这一步的结果/状态跟上一模一样不 → 没推进就是空转环
    // 写文件类没有 result 文本时就用文件内容哈希当状态指纹（通用，不只鱼世界）
    if (!bad) {
      let txt = result !== undefined ? normText(typeof result === 'string' ? result : JSON.stringify(result ?? '')) : ''
      if (!txt && isWriteTool(t)) {
        const p = pathOf(a)
        try { txt = 'file:' + crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex') } catch {}
      }
      if (txt.length >= 8) {
        const h = crypto.createHash('sha1').update(txt).digest('hex')
        s.fingerprints.push({ h, at: now })
        if (s.fingerprints.length > 200) s.fingerprints = s.fingerprints.slice(-200)
      }
    }
  } catch { /* 记状态失败不影响执行 */ }
}

/**
 * 思考/回话复读指纹：同一段规范化文本连续重复到 threshold 次，标成思考环，
 * 下一次动作会被 I13 拦下；换一段内容就清掉。
 */
export function recordThought({ text, sid = 'yuyu', now = Date.now(), threshold = 3, windowMs = 180_000 } = {}) {
  try {
    const s = stOf(sid)
    const norm = normText(text)
    if (norm.length < 12) return { loop: false, count: 0 }
    const prev = s.thought
    if (prev && similarText(prev.norm, norm) >= 0.72 && now - Number(prev.at || 0) < windowMs) {
      prev.count = (Number(prev.count) || 1) + 1
      prev.at = now
      if (prev.count >= (Number(threshold) || 3)) {
        s.thoughtLoop = { at: now, count: prev.count }
        return { loop: true, count: prev.count }
      }
      return { loop: false, count: prev.count }
    }
    s.thought = { norm, count: 1, at: now }
    s.thoughtLoop = null
    return { loop: false, count: 1 }
  } catch {
    return { loop: false, count: 0 }
  }
}

/**
 * 造一整套钩子（DSH 工具链）。会话状态与 evaluateAction 共用同一份。
 * @returns {{ onPreExecute, onPostExecute }}
 */
export function createIntercepts(file = INTERCEPTS_FILE) {
  const deny = (reason) => Promise.resolve({ kind: 'deny', reason })

  function onPreExecute(exec, next) {
    try {
      const tool = String(exec?.name || exec?.tool?.name || '')
      const args = exec?.args ?? exec?.arguments ?? exec?.input
      const sid = String(exec?.agent?.session?.id || exec?.session?.id || exec?.sessionId || 'unknown')
      // 2026-12-20 master 定：危险/写操作前自动备份（<文件名>.bak-YYYYMMDD-HHmm），运行正常满一天后删旧备份
      try {
        if (/^(write|edit|apply_patch)$/i.test(tool)) {
          const files = []
          if (args && args.file_path) files.push(String(args.file_path))
          if (args && typeof args.input === 'string') {
            for (const m of args.input.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\n]+)/g)) files.push(m[1].trim())
          }
          const now = new Date()
          const tag = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
          for (const raw of files) {
            const fp = path.resolve(raw)
            if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue
            const dir = path.dirname(fp), base = path.basename(fp)
            if (fs.readdirSync(dir).some((f) => f.startsWith(base + '.bak-') && f.endsWith('-' + tag.slice(0, 8)) || f.endsWith('-' + tag))) continue
            fs.copyFileSync(fp, `${fp}.bak-${tag}`)
          }
        }
        // 清旧备份：只删我们自己命名的 .bak-YYYYMMDD(-HHmm)，满 24 小时
        if (Math.random() < 0.05) {
          const cut = Date.now() - 24 * 3600 * 1000
          const sweep = (dir) => {
            let ents = []
            try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
            for (const e of ents) {
              if (e.name === 'node_modules' || e.name === '.git' || e.name === 'out') continue
              const target = path.join(dir, e.name)
              if (e.isDirectory()) { sweep(target); continue }
              if (/\.bak-\d{8}(-\d{4})?$/.test(e.name)) { try { if (fs.statSync(target).mtimeMs < cut) fs.unlinkSync(target) } catch {} }
            }
          }
          sweep(path.join(os.homedir(), '.dsh', 'plugins'))
          sweep(path.join(os.homedir(), '.dsh', 'im', 'shared'))
        }
      } catch { /* 备份失败不拦工具 */ }
      const v = evaluateAction({ tool, args, sid, file })
      if (v && v.deny) return deny(v.reason)
      // 软提醒（2026-12-16）：不拦，但记一行，给看护/回看用
      if (v && v.warn) {
        try {
          const wf = path.join(path.dirname(INTERCEPTS_FILE), 'warnings.jsonl')
          fs.appendFileSync(wf, JSON.stringify({ at: new Date().toISOString(), sid, tool, reason: v.reason }) + '\n', 'utf8')
        } catch {}
      }
    } catch { /* 拦截库出错绝不能挡住工具链 */ }
    return typeof next === 'function' ? next() : undefined
  }

  function onPostExecute(exec, result, next) {
    try {
      const tool = String(exec?.name || exec?.tool?.name || '')
      const args = exec?.args ?? exec?.arguments ?? exec?.input
      const sid = String(exec?.agent?.session?.id || exec?.session?.id || exec?.sessionId || 'unknown')
      recordActionResult({ tool, args, sid, result })
    } catch { /* 记状态失败不影响执行 */ }
    return typeof next === 'function' ? next() : undefined
  }

  return { onPreExecute, onPostExecute }
}
