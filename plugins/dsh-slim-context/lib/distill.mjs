// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * lib/distill.mjs —— 每天把归档原文提炼成「轨道草稿 + 问题草稿」，然后只留聊天正文（2026-12-01 master 定）
 * 纯本地规则，不调模型：抽命令、抽报错行，写成草稿等人审；原文里工具回传瘦掉，聊天正文保留。
 */
import fs from 'node:fs'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import zlib from 'node:zlib'
const CMD_RE = /^\s*(node|npm|pnpm|git|powershell|pwsh|python|7z|mklink|robocopy|Get-|Start-Process|Copy-Item|Select-String|Invoke-)/i
const ERR_RE = /\b(error|failed|失败|报错|异常|cannot|not found|E_|Exception|traceback|denied|锁定|超时)\b/i

/** 从会话事件里抽命令/报错：tool/call 的 command；tool/result 里的报错行 */
export function extractFromEvent(ev, out = { commands: [], errors: [] }) {
  try {
    if (!ev || typeof ev !== 'object') return out
    const t = ev.type
    const d = ev.data || {}
    if (t === 'tool/call') {
      // 真事件里 arguments 是 JSON 字符串：{"command": "..."}，先解析再取
      let args = d.arguments ?? d.input ?? d.args ?? {}
      if (typeof args === 'string') {
        try { args = JSON.parse(args) } catch { args = { command: args } }
      }
      const cmd = args?.command || args?.cmd || args?.script || ''
      if (typeof cmd === 'string') {
        for (const line of cmd.split('\n')) {
          const s = line.trim()
          if (s && CMD_RE.test(s)) { pushUnique(out.commands, s.slice(0, 200)); if (out.commands.length >= 200) break }
        }
      }
    } else if (t === 'tool/result' || t === 'tool/call-result') {
      const raw = typeof d.content === 'string' ? d.content : JSON.stringify(d.result ?? d.content ?? '')
      if (raw && ERR_RE.test(raw)) {
        for (const line of raw.split('\n')) {
          if (ERR_RE.test(line)) { pushUnique(out.errors, line.trim().slice(0, 180)); if (out.errors.length >= 80) break }
        }
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/distill.mjs", e) }
  return out
}

/** 从会话原始日志抽（主来源）：最近的会话文件里取 tool/call + tool/result */
export function distillFromSessions({ root, outDir, sinceMs = 24 * 3600 * 1000, now = Date.now(), maxFiles = 40 } = {}) {
  const out = { files: 0, events: 0, commands: [], errors: [], wrote: [] }
  try {
    if (!root || !fs.existsSync(root)) return out
    const files = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/^session\.v4\.jsonl(\.zstd)?$/.test(e.name)) files.push(p)
      }
    }
    walk(root)
    files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    const cut = Math.max(files.length, 0)
    let used = 0
    for (const f of files.slice(0, maxFiles)) {
      let text = ''
      try {
        const st = fs.statSync(f)
        if (now - st.mtimeMs > sinceMs && used > 0) continue
        text = f.endsWith('.zstd')
          ? zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8')
          : fs.readFileSync(f, 'utf8')
      } catch { continue }
      used += 1
      out.files += 1
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let ev
        try { ev = JSON.parse(line) } catch { continue }
        if (ev?.type !== 'tool/call' && ev?.type !== 'tool/result' && ev?.type !== 'tool/call-result') continue
        out.events += 1
        extractFromEvent(ev, out)
      }
    }
    if (outDir && (out.commands.length || out.errors.length)) {
      fs.mkdirSync(outDir, { recursive: true })
      const day = new Date(now).toISOString().slice(0, 10).replace(/-/g, '')
      const stamp = new Date(now).toISOString()
      if (out.commands.length) {
        const f = path.join(outDir, `track-draft-${day}.md`)
        writeDraft(f, [`# 轨道草稿 ${day}`, '', `> 生成 ${stamp}，从会话原始日志抽的 ${out.files} 个会话、${out.events} 条工具事件；人审过再进运维页固定轨道。`, '', '## 跑过的命令', '', ...out.commands.map((c) => `- \`${c}\``), ''])
        out.wrote.push(f)
      }
      if (out.errors.length) {
        const f = path.join(outDir, `issue-draft-${day}.md`)
        writeDraft(f, [`# 问题草稿 ${day}`, '', `> 生成 ${stamp}，从会话原始日志抽的报错行；人审过再进问题集。`, '', ...out.errors.map((e) => `- ${e}`), ''])
        out.wrote.push(f)
      }
    }
  } catch (e) {
    out.error = String(e?.message || e)
  }
  return out
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())
  } catch {
    return []
  }
}

function pushUnique(arr, val) {
  if (!val) return
  if (arr.includes(val)) return
  arr.push(val)
}

/** 从一条消息里抽命令与报错 */
export function extractFromMessage(msg, out = { commands: [], errors: [] }) {
  if (!msg || typeof msg !== 'object') return out
  const parts = Array.isArray(msg.content) ? msg.content : []
  const texts = []
  // 兜底：命令可能藏在任意 part 的 JSON 里，直接扫一遍原始串
  try {
    const blob = JSON.stringify(msg)
    for (const m of blob.matchAll(/"command":"((?:[^"\\]|\\.){4,240})"/g)) {
      const cmd = m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"')
      if (CMD_RE.test(cmd.trim())) pushUnique(out.commands, cmd.trim().slice(0, 200))
      if (out.commands.length >= 80) break
    }
  } catch { /* 忽略 */ }
  if (typeof msg.content === 'string') texts.push(msg.content)
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue
    if (p.type === 'text' && p.text) texts.push(p.text)
    if (p.type === 'tool_call' || p.type === 'tool-call') {
      const args = p.arguments || p.input || {}
      const cmd = typeof args === 'string' ? args : args.command || args.cmd || ''
      if (typeof cmd === 'string' && CMD_RE.test(cmd.trim())) pushUnique(out.commands, cmd.trim().split('\n')[0].slice(0, 200))
    }
    if (p.type === 'tool_result' || p.type === 'tool-result') {
      const raw = typeof p.content === 'string' ? p.content : JSON.stringify(p.content ?? '')
      for (const line of raw.split('\n')) {
        if (ERR_RE.test(line)) { pushUnique(out.errors, line.trim().slice(0, 180)); if (out.errors.length >= 40) break }
      }
    }
  }
  return out
}

/** 把一条消息瘦成「只留聊天正文」：去掉 tool_result 的大回传，保留文本 */
export function keepChatOnly(msg) {
  if (!msg || typeof msg !== 'object') return msg
  const role = String(msg.role || '')
  // 工具回传、系统消息不算「聊天」，瘦身时整条扔掉（2026-12-01 定）
  if (role === 'tool' || role === 'system') return null
  const parts = Array.isArray(msg.content) ? msg.content : []
  const texts = []
  if (typeof msg.content === 'string') texts.push(msg.content)
  for (const p of parts) if (p && p.type === 'text' && p.text) texts.push(p.text)
  const chat = texts.join('\n').trim()
  if (!chat) return null
  return { role: msg.role || msg.type || 'unknown', content: [{ type: 'text', text: chat.slice(0, 4000) }] }
}

/** 把抽到的命令聚合成轨道条目，直接追加进运维页「固定轨道」区（全自动，2026-12-01 master 定） */
export function appendTracks({ commands = [], date, trackFile, now = Date.now() } = {}) {
  if (!trackFile || !commands.length) return 0
  try {
    const byHead = new Map()
    for (const c of commands) {
      const head = (c.split(/\s+/)[0] || 'cmd').replace(/[^\w.-]/g, '')
      if (!byHead.has(head)) byHead.set(head, [])
      const arr = byHead.get(head)
      if (arr.length < 3 && !arr.includes(c)) arr.push(c)
    }
    const day = date || new Date(now).toISOString().slice(0, 10)
    const lines = [...byHead.entries()].map(([head, list]) =>
      `- 自动轨道·${head}（${day}，机器抽的，可直接照跑）：${list.map((x) => `\`${x}\``).join('　→　')}`)
    if (!lines.length) return 0
    const block = `\n<!-- AUTO-TRACKS:${day} BEGIN -->\n${lines.join('\n')}\n<!-- AUTO-TRACKS:${day} END -->\n`
    const cur0 = fs.existsSync(trackFile) ? fs.readFileSync(trackFile, 'utf8') : ''
    // 运维页只留最新一天的自动区：旧日期的自动区清掉，别让同一批命令一天天堆上去
    const cur = cur0.replace(/\n?<!-- AUTO-TRACKS:\d{4}-\d{2}-\d{2} BEGIN -->[\s\S]*?<!-- AUTO-TRACKS:\d{4}-\d{2}-\d{2} END -->\n?/g, '\n')
    const marker = `<!-- AUTO-TRACKS:${day} BEGIN -->`
    let next
    if (cur.includes(marker)) {
      next = cur.replace(new RegExp(`\\n?${marker}[\\s\\S]*?<!-- AUTO-TRACKS:${day} END -->\\n?`), block)
    } else {
      next = `${cur.trimEnd()}\n${block}`
    }
    fs.writeFileSync(trackFile, next, 'utf8')
    return lines.length
  } catch {
    return 0
  }
}

/** 把抽到的报错行追加进问题集的「自动错题」区（全自动） */
export function appendIssues({ errors = [], date, issueFile, now = Date.now() } = {}) {
  if (!issueFile || !errors.length) return 0
  try {
    const day = date || new Date(now).toISOString().slice(0, 10)
    const uniq = [...new Set(errors)].slice(0, 40)
    const block = `\n<!-- AUTO-ISSUES:${day} BEGIN -->\n## 自动错题 ${day}（机器从报错行抽的，等人工归并）\n\n${uniq.map((e) => `- ${e}`).join('\n')}\n<!-- AUTO-ISSUES:${day} END -->\n`
    const cur = fs.existsSync(issueFile) ? fs.readFileSync(issueFile, 'utf8') : ''
    const marker = `<!-- AUTO-ISSUES:${day} BEGIN -->`
    let next = cur.includes(marker)
      ? cur.replace(new RegExp(`\\n?${marker}[\\s\\S]*?<!-- AUTO-ISSUES:${day} END -->\\n?`), block)
      : `${cur.trimEnd()}\n${block}`
    // 自动错题只留最近 4 天，早了的不再堆在问题集里（先写再裁，条数才卡得住）
    const days = [...new Set([...next.matchAll(/<!-- AUTO-ISSUES:(\d{4}-\d{2}-\d{2}) BEGIN -->/g)].map((m) => m[1]))].sort()
    const keepDays = days.slice(-4)
    for (const d of days) {
      if (keepDays.includes(d)) continue
      next = next.replace(new RegExp(`\\n?<!-- AUTO-ISSUES:${d} BEGIN -->[\\s\\S]*?<!-- AUTO-ISSUES:${d} END -->\\n?`), '\n')
    }
    next = next.replace(/\n{3,}/g, '\n\n')
    fs.writeFileSync(issueFile, next, 'utf8')
    return uniq.length
  } catch {
    return 0
  }
}

/**
 * 跑一天：读 dropped-<date>.jsonl，抽草稿，写成 md；再把该天原文瘦成聊天。
 * @returns {{date,file,commands,errors,kept,dropped,wrote:string[]}}
 */
export function distillDay({ dir, outDir, date, now = Date.now() } = {}) {
  const out = { date, file: '', commands: [], errors: [], kept: 0, dropped: 0, wrote: [] }
  try {
    if (!dir || !fs.existsSync(dir)) return out
    // 没指定日期就取昨天（今天还在写，不动）
    const day = date || new Date(now - 24 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '')
    const file = path.join(dir, `dropped-${day}.jsonl`)
    if (!fs.existsSync(file)) return out
    out.file = file
    const lines = readLines(file)
    const acc = { commands: [], errors: [] }
    const chatLines = []
    for (const line of lines) {
      let ev
      try { ev = JSON.parse(line) } catch { continue }
      const msg = ev?.message || ev?.data?.message || ev
      acc.commands = extractFromMessage(msg, acc).commands
      acc.errors = extractFromMessage(msg, acc).errors
      const slim = keepChatOnly(msg)
      if (slim) chatLines.push(JSON.stringify({ ...ev, message: slim }))
      else out.dropped += 1
    }
    const stamp = new Date(now).toISOString()
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true })
      if (acc.commands.length) {
        const f = path.join(outDir, `track-draft-${day}.md`)
        writeDraft(f, [`# 轨道草稿 ${day}`, '', `> 生成 ${stamp}，本地规则抽的，人审过再进运维页固定轨道。`, '', '## 跑过的命令', '', ...acc.commands.map((c) => `- \`${c}\``), ''])
        out.wrote.push(f)
      }
      if (acc.errors.length) {
        const f = path.join(outDir, `issue-draft-${day}.md`)
        writeDraft(f, [`# 问题草稿 ${day}`, '', `> 生成 ${stamp}，本地规则抽的报错行，人审过再进问题集。`, '', ...acc.errors.map((e) => `- ${e}`), ''])
        out.wrote.push(f)
      }
    }
    // 原文只留聊天（写临时再原子替换）
    if (chatLines.length && chatLines.length < lines.length) {
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, `${chatLines.join('\n')}\n`, 'utf8')
      fs.renameSync(tmp, file)
      out.kept = chatLines.length
    } else {
      out.kept = lines.length
    }
    out.commands = acc.commands
    out.errors = acc.errors
  } catch (e) {
    out.error = String(e?.message || e)
  }
  return out
}

/** 从 sessions 原始日志里抽命令/报错写草稿（dropped 那份只有聊天，抽不出工具调用） */
export function distillSessions({ sessionsDir, outDir, sinceMs = 24 * 3600 * 1000, now = Date.now() } = {}) {
  const out = { files: 0, commands: [], errors: [], wrote: [] }
  try {
    if (!sessionsDir || !fs.existsSync(sessionsDir)) return out
    const walk = (dir, acc = []) => {
      let ents = []
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return acc }
      for (const e of ents) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p, acc)
        else if (/^session\.v4\.jsonl(\.zstd)?$/.test(e.name)) acc.push(p)
      }
      return acc
    }
    const files = walk(sessionsDir).filter((f) => {
      try { return fs.statSync(f).mtimeMs >= now - sinceMs } catch { return false }
    })
    out.files = files.length
    for (const f of files) {
      let text = ''
      try {
        const buf = fs.readFileSync(f)
        text = f.endsWith('.zstd') ? zlib.zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8')
      } catch { continue }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let ev
        try { ev = JSON.parse(line) } catch { continue }
        extractFromMessage(ev?.message || ev, out)
        if (out.commands.length >= 80 && out.errors.length >= 40) break
      }
    }
    if (outDir && (out.commands.length || out.errors.length)) {
      fs.mkdirSync(outDir, { recursive: true })
      const day = new Date(now).toISOString().slice(0, 10).replace(/-/g, '')
      const stamp = new Date(now).toISOString()
      if (out.commands.length) {
        const f = path.join(outDir, `track-draft-${day}.md`)
        writeDraft(f, [`# 轨道草稿 ${day}`, '', `> 从会话原始日志抽的（${out.files} 个会话），${stamp}，人审过再进运维页固定轨道。`, '', '## 跑过的命令', '', ...out.commands.map((c) => `- \`${c}\``), ''])
        out.wrote.push(f)
      }
      if (out.errors.length) {
        const f = path.join(outDir, `issue-draft-${day}.md`)
        writeDraft(f, [`# 问题草稿 ${day}`, '', `> 从会话原始日志抽的报错行，${stamp}，人审过再进问题集。`, '', ...out.errors.map((e) => `- ${e}`), ''])
        out.wrote.push(f)
      }
    }
  } catch (e) {
    out.error = String(e?.message || e)
  }
  return out
}

/**
 * 从会话原始日志抽命令与报错（2026-12-01 定）：dropped 里没有工具事件，真东西在 sessions 下。
 * 真事件形状：{type:'tool/call', data:{name, arguments:'{"command":"..."}', turn, step}}
 */
export function distillSessionsRun({ sessionsDir, outDir, days = 2, now = Date.now() } = {}) {
  const out = { files: 0, events: 0, commands: [], errors: [], wrote: [] }
  try {
    const root = sessionsDir || path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'sessions')
    if (!root || !fs.existsSync(root)) return out
    const files = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/^session\.v4\.jsonl(\.zstd)?$/.test(e.name)) files.push(p)
      }
    }
    walk(root)
    const since = now - days * 24 * 3600 * 1000
    for (const f of files) {
      try { if (fs.statSync(f).mtimeMs < since) continue } catch { continue }
      out.files += 1
      let txt = ''
      try {
        const buf = fs.readFileSync(f)
        txt = f.endsWith('.zstd') ? zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8')
      } catch { continue }
      let pending = null
      for (const line of txt.split('\n')) {
        if (!line.trim()) continue
        let ev
        try { ev = JSON.parse(line) } catch { continue }
        const t = ev?.type
        if (t !== 'tool/call' && t !== 'tool/call-result') continue
        out.events += 1
        if (t === 'tool/call') {
          pending = ev?.data || {}
          const r = extractFromMessage({ content: [{ type: 'tool_call', arguments: pending.arguments }] })
          for (const c of r.commands) pushUnique(out.commands, c)
        } else {
          const raw = ev?.data?.output ?? ev?.data?.result ?? ev?.data?.content ?? ''
          const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '')
          for (const l of text.split('\n')) {
            if (ERR_RE.test(l)) { pushUnique(out.errors, l.trim().slice(0, 180)); if (out.errors.length >= 80) break }
          }
          pending = null
        }
      }
    }
    const stamp = new Date(now).toISOString()
    const day = new Date(now).toISOString().slice(0, 10)
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true })
      if (out.commands.length) {
        const f = path.join(outDir, `track-draft-${day}.md`)
        writeDraft(f, [`# 轨道草稿 ${day}`, '', `> 生成 ${stamp}，从会话原始日志抽的，人审过再进运维页固定轨道。`, '', '## 跑过的命令', '', ...out.commands.map((c) => `- \`${c}\``), ''])
        out.wrote.push(f)
      }
      if (out.errors.length) {
        const f = path.join(outDir, `issue-draft-${day}.md`)
        writeDraft(f, [`# 问题草稿 ${day}`, '', `> 生成 ${stamp}，从会话原始日志抽的报错行，人审过再进问题集。`, '', ...out.errors.map((e) => `- ${e}`), ''])
        out.wrote.push(f)
      }
    }
  } catch (e) {
    out.error = String(e?.message || e)
  }
  return out
}

// 2026-12-07：轨道草稿/问题草稿默认不写（跟提炼 v2 重叠）；要写把配置 writeDrafts 设 true。
// 正文清理、归档、裁剪不经过这里，照旧。
let DRAFTS_ENABLED = false
function writeDraft(f, lines) {
  if (!DRAFTS_ENABLED) return ''
  fs.writeFileSync(f, lines.join('\n'), 'utf8')
  return f
}

/** 挂定时器：每 24 小时跑一次「昨天」的提炼 */
export function installDailyDistill(ctx, cfg = {}) {
  const stateFile = cfg.stateFile || ''
  DRAFTS_ENABLED = cfg.writeDrafts === true
  const run = () => {
    try {
      const today = new Date().toISOString().slice(0, 10)
      if (stateFile && fs.existsSync(stateFile)) {
        try { if (JSON.parse(fs.readFileSync(stateFile, 'utf8')).lastDay === today) return null } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/distill.mjs", e) }
      }
      let r = { kept: 0, dropped: 0, commands: [], errors: [], wrote: [] }
      if (cfg.sessionsRoot) {
        r = { ...r, ...distillFromSessions({ root: cfg.sessionsRoot, outDir: cfg.outDir }) }
      } else {
        r = distillDay({ dir: cfg.droppedDir, outDir: cfg.outDir })
      }
      // dropped 里只有聊天，命令和报错得从 sessions 原始日志抽
      if (cfg.sessionsDir) {
        try { r.sessions = distillSessions({ sessionsDir: cfg.sessionsDir, outDir: cfg.outDir }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/distill.mjs", e) }
      }
      // 全自动：命令直接进运维页固定轨道区，报错直接进问题集自动错题区（2026-12-01 master 定）
      const cmds = r.commands || r.sessions?.commands || []
      const errs = r.errors || r.sessions?.errors || []
      if (cfg.trackFile) r.tracksAdded = appendTracks({ commands: cmds, trackFile: cfg.trackFile })
      if (cfg.issueFile) r.issuesAdded = appendIssues({ errors: errs, issueFile: cfg.issueFile })
      if (stateFile && !r.error) {
        try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify({ lastDay: today, at: new Date().toISOString(), kept: r.kept, dropped: r.dropped })) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/distill.mjs", e) }
      }
      return r
    } catch { return null }
  }
  const timer = setInterval(run, 24 * 3600 * 1000)
  if (timer && typeof timer.unref === 'function') timer.unref()
  const boot = setTimeout(run, 120_000)
  if (boot && typeof boot.unref === 'function') boot.unref()
  return { run, stop: () => clearInterval(timer), health: () => ({ ok: true }) }
}
