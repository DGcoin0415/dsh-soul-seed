/**
 * auto-apply.mjs — 有界自动改（2026-12-17 交接单第 ④ 条）
 *
 * 白名单内自动改 → 备份状态文件 → 跑 selftest → 全绿：留改动 + 写因果边；
 * 任一红/报错：回滚到备份（状态文件 + 待批清单 + 内存状态），不写边，记失败。
 *
 * 边界：只动 subject.paramBounds 白名单里的参数（applyParams 原有约束），
 * 不扩白名单、不改业务状态数据；没有配 selftest 的主体视为「不能证明绿」→ 回滚。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import { runEvolution } from './engine.mjs'
import { buildCausalEdges, appendCausalEdges } from './causal.mjs'

const tail = (s, n = 800) => String(s == null ? '' : s).slice(-n)

/** 跑一个 selftest：函数 / 对象 {command,args,cwd,timeoutMs} / 字符串命令。 */
export function runSelftest(selftest, { timeoutMs = 180000 } = {}) {
  if (typeof selftest === 'function') {
    try {
      const r = selftest()
      if (typeof r === 'boolean') return { ok: r, output: r ? 'selftest ok' : 'selftest failed' }
      return { ok: Boolean(r && r.ok), output: tail(r?.output ?? r?.stdout ?? r?.message ?? '') }
    } catch (e) {
      // 报错原因放前面（tail 截断会先把开头的 message 切掉）
      return { ok: false, output: `${String(e?.message || e)}${e?.stack ? '\n' + tail(e.stack, 150) : ''}` }
    }
  }
  try {
    if (typeof selftest === 'string' && selftest.trim()) {
      const out = execSync(selftest, { cwd: selftest.cwd, timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      return { ok: true, output: tail(out) }
    }
    if (selftest && typeof selftest === 'object' && (selftest.command || selftest.cmd)) {
      const out = execFileSync(selftest.command || selftest.cmd, Array.isArray(selftest.args) ? selftest.args : [], {
        cwd: selftest.cwd,
        timeout: selftest.timeoutMs || timeoutMs,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      return { ok: true, output: tail(out) }
    }
    return { ok: false, output: 'selftest 配置不可识别' }
  } catch (e) {
    const out = `${e?.stdout || ''}${e?.stderr || ''}` || e?.message || e
    return { ok: false, output: tail(out) }
  }
}

function appendFailure(file, row) {
  if (!file) return ''
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
    return file
  } catch {
    return ''
  }
}

/**
 * 跑一轮带 selftest 闸的自进化。
 * 额外返回：autoApply（{ ok, rolledBack, selftest, backupFile, failureFile, reason }）与 causal（{ok,written,edges,error}）。
 */
export function runBoundedEvolution({
  subject,
  state,
  stateFile = '',
  day,
  now = Date.now(),
  dryRun = false,
  force = false,
  save,
  selftest,
  causalFile = '',
  failuresFile = '',
  timeoutMs = 180000,
} = {}) {
  if (!subject || typeof subject.collect !== 'function') throw new Error('subject 缺 collect()')
  const markerKey = subject.markerKey || 'lastEvolveDay'
  const dayKey = day || new Date(now + 8 * 3600e3).toISOString().slice(0, 10)
  const canMaybe = !dryRun && (force || state?.[markerKey] !== dayKey)

  // 备份：状态文件原文 + 内存状态深拷贝 + 待批清单原文
  let backupRaw = null
  let backupFile = ''
  if (canMaybe && stateFile) {
    try {
      backupRaw = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : null
      if (backupRaw !== null) {
        backupFile = `${stateFile}.bak-evolve-${now}`
        fs.writeFileSync(backupFile, backupRaw, 'utf8')
      }
    } catch {
      backupRaw = null
    }
  }
  const backupState = JSON.parse(JSON.stringify(state || {}))
  const suggestFile = subject.suggestFile || ''
  let suggestRaw = null
  let suggestExisted = false
  if (canMaybe && suggestFile) {
    try {
      suggestExisted = fs.existsSync(suggestFile)
      suggestRaw = suggestExisted ? fs.readFileSync(suggestFile, 'utf8') : null
    } catch {
      suggestRaw = null
    }
  }

  const r = runEvolution({ subject, state, day: dayKey, now, dryRun, force, save })

  const result = { ...r, autoApply: null, causal: null }
  if (dryRun || !r.applied.length) {
    // 没真改：把没用上的备份清掉，不留垃圾
    if (backupFile) { try { fs.unlinkSync(backupFile) } catch { /* ignore */ } }
    return result
  }

  const restore = () => {
    try {
      if (stateFile) {
        if (backupRaw !== null) fs.writeFileSync(stateFile, backupRaw, 'utf8')
        else fs.rmSync(stateFile, { force: true })
      }
    } catch { /* ignore */ }
    try {
      if (suggestFile) {
        if (suggestExisted) fs.writeFileSync(suggestFile, suggestRaw ?? '', 'utf8')
        else fs.rmSync(suggestFile, { force: true })
      }
    } catch { /* ignore */ }
    for (const k of Object.keys(state || {})) delete state[k]
    Object.assign(state, backupState)
  }

  const fail = (stage, reason, extra = {}) => {
    restore()
    const row = {
      at: new Date(now).toISOString(),
      day: dayKey,
      subject: subject.name || '',
      stage,
      reason: tail(reason, 500),
      attempted: r.applied,
      rolledBack: true,
      backupFile: backupFile || '',
      ...extra,
    }
    const failureFile = appendFailure(failuresFile || (stateFile ? path.join(path.dirname(stateFile), 'evolve-failures.jsonl') : ''), row)
    result.attempted = r.applied
    result.applied = []
    result.rolledBack = true
    result.autoApply = { ok: false, rolledBack: true, stage, reason: row.reason, backupFile, failureFile }
    return result
  }

  // 1) selftest 闸：必须明说绿，没配/抛错/非零都算红
  const st = selftest === undefined ? subject.selftest : selftest
  if (!st) return fail('selftest', '主体没有配置 selftest，无法确认全绿，按有界规则回滚')
  const stRes = runSelftest(st, { timeoutMs })
  if (!stRes.ok) return fail('selftest', stRes.output || 'selftest 红')

  // 2) 全绿：写因果边（因 → 果）。写边报错也回滚。
  const edges = buildCausalEdges({
    subjectName: subject.name || '',
    day: dayKey,
    findings: r.findings || [],
    applied: r.applied,
    now,
    source: `dsh-evolve:${subject.name || 'unknown'}#${dayKey}`,
  })
  const written = appendCausalEdges(causalFile, edges)
  if (!written.ok) return fail('causal', `写 causal.jsonl 失败：${written.error || 'unknown'}`)

  result.causal = { ok: true, written: written.written, edges }
  result.autoApply = { ok: true, rolledBack: false, selftest: { ok: true, output: tail(stRes.output, 300) }, backupFile, reason: '' }
  return result
}

export default { runSelftest, runBoundedEvolution }
