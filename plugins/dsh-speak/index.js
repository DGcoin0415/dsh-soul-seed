/**
 * dsh-speak — 说话规矩每轮注入
 *
 * 2026-11-28 master 定：说话口径从根页、AGENTS、根页细则几处搬出来，集中到一个文件，
 * 每轮自动进系统提示；以后加规矩只改 md，不改代码。
 *
 * 规则文件：<工作区>/shared/资料/说话规矩.md
 *   - 运行时读文件，5 秒缓存，改了下一条消息就生效；
 *   - 文件不在 / 读失败 → 返回空字符串，不抛错、不影响会话。
 *
 * 配置（可选）：<工作区>/.speak-config.json
 *   { "enabled": true, "file": "shared/资料/说话规矩.md" }
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-speak'

const DEFAULTS = { enabled: true, file: path.join('shared', '资料', '说话规矩.md') }
const CACHE_MS = 5000

function workspaceDir() {
  const env = String(process.env.DSH_SPEAK_HOME || '').trim()
  return env ? path.resolve(env) : path.join(os.homedir(), '.dsh', 'im')
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function loadCfg() {
  const raw = readJson(path.join(workspaceDir(), '.speak-config.json')) || {}
  return {
    enabled: raw.enabled !== false,
    file: String(raw.file || DEFAULTS.file),
  }
}

function readRules(cfg) {
  if (!cfg.enabled) return ''
  const envFile = String(process.env.DSH_SPEAK_RULES || '').trim()
  const candidates = [
    path.resolve(workspaceDir(), cfg.file),
    envFile ? path.resolve(envFile) : '',
  ].filter(Boolean)
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim()
      if (text) return text
    } catch {
      // 换下一个候选；都没有就返回空
    }
  }
  return ''
}

export const _internals = { workspaceDir, loadCfg, readRules }

export function apply(ctx) {
  let cache = { at: 0, text: '' }

  function text() {
    const now = Date.now()
    if (now - cache.at < CACHE_MS) return cache.text
    let out = ''
    try {
      out = readRules(loadCfg())
    } catch {
      out = ''
    }
    cache = { at: now, text: out }
    return out
  }

  try {
    ctx.inject(['systemPrompt'], (guardCtx) => {
      const prompt = guardCtx.get('systemPrompt')
      if (!prompt || typeof prompt.section !== 'function') return
      guardCtx.effect(
        () =>
          prompt.section({
            name: 'speak-rules',
            order: 165,
            text,
          }),
        'dsh-speak: speak rules',
      )
    })
  } catch {
    // 宿主没有 systemPrompt 服务时安静退出，不影响任何会话
  }
}
