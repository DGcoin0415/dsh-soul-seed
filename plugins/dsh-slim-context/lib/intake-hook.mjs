// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 入口压缩挂钩：工具结果进上下文那一步压一次，历史不再回头改（学 CCI，2026-12-04）
// 钩子名尝试 tools/post-execute（CCI 用的这个）；挂不上不报错，只记状态，等下次核对。
import fs from 'node:fs'
import path from 'node:path'
import { compressText, spillOriginal, noticeText, DEFAULTS } from './intake-trim.mjs'

const writeState = (file, obj) => {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(obj, null, 2))
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/intake-hook.mjs", e) }
}

function pickText(payload) {
  if (!payload || typeof payload !== 'object') return null
  for (const k of ['text', 'output', 'content', 'result', 'value']) {
    const v = payload[k]
    if (typeof v === 'string' && v.length > 0) return { key: k, text: v }
    if (v && typeof v === 'object' && typeof v.text === 'string') return { key: k, text: v.text, nested: true }
  }
  return null
}

function pickTool(payload) {
  if (!payload || typeof payload !== 'object') return ''
  return String(payload.tool || payload.toolName || payload.name || payload?.call?.name || '')
}

export function installIntake(ctx, cfg) {
  const stateFile = path.join(path.dirname(cfg.stateFile || ''), 'intake.json')
  const state = { hooked: false, event: null, tried: 0, compressed: 0, skipped: 0, savedBytes: 0, updatedAt: '' }
  const opts = { ...DEFAULTS, ...(cfg.intake || {}) }

  const handler = (payload) => {
    try {
      state.tried += 1
      const tool = pickTool(payload)
      if (opts.exemptTools.includes(tool)) return
      const got = pickText(payload)
      if (!got) return
      const res = compressText(got.text, opts)
      if (!res.used) {
        state.skipped += 1
        return
      }
      const spill = spillOriginal(path.dirname(stateFile), tool || 'tool', got.text)
      if (!spill) {
        state.skipped += 1
        return
      }
      const replacement = `${noticeText(res, spill)}\n\n${res.text}`
      if (got.nested) payload[got.key].text = replacement
      else payload[got.key] = replacement
      state.compressed += 1
      state.savedBytes += res.before - res.after
      state.updatedAt = new Date().toISOString()
      writeState(stateFile, state)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/intake-hook.mjs", e) }
  }

  for (const ev of ['tools/post-execute', 'tools/post_execute']) {
    try {
      if (typeof ctx.on === 'function') {
        ctx.on(ev, handler)
        state.hooked = true
        state.event = ev
        break
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-slim-context/lib/intake-hook.mjs", e) }
  }
  state.updatedAt = new Date().toISOString()
  writeState(stateFile, state)
  ctx.logger?.info?.(`[slim-context] 入口压缩：${state.hooked ? `挂钩 ${state.event}` : '没找到 tools/post-execute 钩子，先不启作用（已记 state/intake.json）'}`)
  return state
}
