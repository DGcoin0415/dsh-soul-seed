// 工具分发（2026-12-07 从 index.js 拆出）：自动/任务/wakeAt/工具表/复盘/账面等
import path from 'node:path'
import { normalizeSteps, slugId } from './text-helpers.mjs'
import { bjClock, parseAt, truncate } from './time.mjs'
import { loadBlocks, composeBlocks, formatBlocks, formatComposed, nextChoices, formatNext, pickKind, formatPick, toMin } from './track-blocks.mjs'
import { describeNext } from './schedule.mjs'

export function createHandleAuto(deps) {
  const { YUYU_DIR, ensureConfig, runRoutine, wakeStatusMessage, applyWakeConfig, autoListMessage, saveConfig, readWake, ensureWake, resolveWakeAgent } = deps
async function handleAuto(input, context = {}) {
  const action = String(input.action || '')

  if (action === 'list') return { message: autoListMessage() }

  // 拼接可选轨道（2026-12-04 master 定）：只固定地点、不固定路径；list 看站，compose 按现在拼顺序
  if (action === 'track') {
    const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    const op = String(args.op || 'list')
    const blocks = loadBlocks(path.join(YUYU_DIR, 'track-blocks.json'))
    if (op === 'compose') {
      const nowMin = toMin(bjClock(Date.now()))
      const done = Array.isArray(args.doneToday) ? args.doneToday : []
      return { message: formatComposed(composeBlocks(blocks, { nowMin, doneToday: done }), { nowMin }) }
    }
    if (op === 'next') {
      const nowMin = toMin(bjClock(Date.now()))
      const from = String(args.from || 'eat')
      return { message: formatNext(nextChoices(blocks, { from, nowMin })) }
    }
    if (op === 'pick') {
      const nowMin = toMin(bjClock(Date.now()))
      const kind = String(args.kind || 'eat')
      return { message: formatPick(pickKind(blocks, { kind, nowMin }), { kind }) }
    }
    return { message: formatBlocks(blocks) }
  }

  if (action === 'wake') {
    const wake = ensureWake()
    const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {}
    if (args.target === 'self') {
      const selfId = context?.agent?.id
      if (!selfId) return { message: '认不出当前会话，改填会话 id 吧。' }
      args.target = selfId
    }
    const applied = applyWakeConfig(wake, args)
    if (applied.message) return { message: applied.message }
    const fresh = readWake()
    const resolved = resolveWakeAgent(context?.agents, fresh.config.target, fresh) || context?.agent || null
    return { message: (applied.dirty ? '已改。\n\n' : '') + wakeStatusMessage(fresh, resolved) }
  }

  if (action === 'add') {
    const cfg = ensureConfig()
    const title = String(input.title || '').trim()
    const rawId = String(input.id || '').trim()
    let id = slugId(rawId || title || `r-${Date.now().toString(36)}`)
    if (!id) id = `r-${Date.now().toString(36)}`
    if (cfg.routines.some((r) => r.id === id)) {
      return { message: `已经有 id=${id} 的例行，先 remove 再 add。` }
    }
    const at = input.at ? String(input.at).trim() : ''
    const every = input.every != null && String(input.every).trim() ? String(input.every).trim() : ''
    if (at && !parseAt(at)) return { message: `at 格式不对：${at}，要 "08:30" 这种。` }
    if (every) {
      const n = Number(every)
      if (!Number.isFinite(n) || n <= 0 || n > 168) return { message: `every 不对：${every}，要 0~168 之间的小时数。` }
    }
    if (!at && !every) return { message: 'at 和 every 至少给一个。' }
    const steps = normalizeSteps(input.steps)
    if (!steps.length) return { message: 'steps 不能为空，每项要有 tool（如 {"tool":"world_now"}）。' }

    const routine = {
      id,
      title: title || id,
      steps,
      enabled: input.enabled !== false,
      lastRun: null,
    }
    if (at) routine.at = at
    if (every) routine.every = String(Number(every))
    cfg.routines.push(routine)
    saveConfig(cfg)
    return { message: `已加例行 ${id}（${routine.title}），下次 ${describeNext(routine)}` }
  }

  if (action === 'remove') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'remove 需要 id。' }
    const cfg = ensureConfig()
    const before = cfg.routines.length
    cfg.routines = cfg.routines.filter((r) => r.id !== id)
    if (cfg.routines.length === before) return { message: `没有 id=${id} 的例行。` }
    saveConfig(cfg)
    return { message: `已删除例行 ${id}` }
  }

  if (action === 'toggle') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'toggle 需要 id。' }
    const cfg = ensureConfig()
    const routine = cfg.routines.find((r) => r.id === id)
    if (!routine) return { message: `没有 id=${id} 的例行。` }
    routine.enabled = typeof input.enabled === 'boolean' ? input.enabled : !routine.enabled
    saveConfig(cfg)
    return { message: `例行 ${id} 已${routine.enabled ? '启用' : '停用'}，下次 ${describeNext(routine)}` }
  }

  if (action === 'run') {
    const id = String(input.id || '').trim()
    if (!id) return { message: 'run 需要 id。' }
    const cfg = ensureConfig()
    const routine = cfg.routines.find((r) => r.id === id)
    if (!routine) return { message: `没有 id=${id} 的例行。` }
    const result = await runRoutine(routine, { manual: true })
    const detail = result.entry
      ? result.entry.steps.map((s) => `- ${s.tool} ${s.ok ? '成功' : '失败'}：${truncate(s.text, 300)}`).join('\n')
      : ''
    return {
      message: `手动跑「${routine.title}」（${id}）：${result.ok ? '成功' : '有失败步骤'}\n${detail}`,
    }
  }

  return { message: `未知 action：${action}（list / add / remove / toggle / run / wake）` }
}
  return handleAuto
}
