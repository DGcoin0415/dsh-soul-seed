// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 自检结论推送：跑完一轮自检后，把一句话摘要推到 master 的微信。
//
// 通道照 dsh-notify 已有的两条走，不自己发明：
//   1. 动态 import notify 的 lib/core.mjs → createNotify({workspace}).push({source:'selfcheck', text})
//      （notify 按自己的配置选通道；本机 preferSession=false、fallbackChannel=session 带 fallbackSession，
//       实际落在微信私聊）
//   2. core.mjs 不在 / push 失败 / 超时 → 往 <工作区>/.notify-outbox/ 丢一个
//      {"text","source","session"} 的 JSON，notify 下一轮 drainInbox 捡走（和 dsh-ctx-alert 的兜底同一个格式）
// 任何失败只记 push.log，不抛、不影响自检本身的结论。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { appendLine } from './atomic.mjs'
import { fmtTime } from './config.mjs'

/** 推送来源标识：notify 用它做去重 key 的前缀（source|text）。 */
export const NOTIFY_SOURCE = 'selfcheck'

/** 单条推送最多等多久（微信那段网络慢就别拖着整轮自检）。 */
const PUSH_TIMEOUT_MS = 12_000

const HOME = os.homedir()

/** notify 的工作区：认 DSH_NOTIFY_HOME，和 dsh-notify/lib/config.mjs 的取法一致。 */
export function notifyWorkspace() {
  const env = String(process.env.DSH_NOTIFY_HOME || '').trim()
  if (env) return path.resolve(env)
  return path.join(HOME, '.dsh', 'im')
}

/** notify core.mjs 的候选路径：profile 的 node_modules（可能是软链）→ 插件源码目录。 */
export function candidateFiles() {
  const profile = String(process.env.DSH_PROFILE || '').trim() || 'desktop'
  const dirs = [
    path.join(HOME, '.dsh', 'profiles', profile, 'node_modules', 'dsh-notify'),
    path.join(HOME, '.dsh', 'plugins', 'dsh-notify'),
  ]
  return dirs.map((dir) => {
    let base = dir
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) base = fs.realpathSync(dir)
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/push.mjs", e) }
    return path.join(base, 'lib', 'core.mjs')
  })
}

let coreCache = { tried: false, mod: null, file: '' }
let instanceCache = { key: '', instance: null }

/** 拿到 notify 的 core 模块；拿不到返回 null（只试一次）。 */
export async function loadNotifyCore() {
  if (coreCache.tried) return coreCache.mod
  coreCache.tried = true
  for (const file of candidateFiles()) {
    try {
      if (!fs.existsSync(file)) continue
      const mod = await import(pathToFileURL(file).href)
      if (typeof mod.createNotify === 'function' || typeof mod.writeInbox === 'function') {
        coreCache.mod = mod
        coreCache.file = file
        return mod
      }
    } catch {
      // 换下一个候选
    }
  }
  return null
}

function notifyInstance(mod, workspace) {
  const key = workspace || ''
  if (instanceCache.instance && instanceCache.key === key) return instanceCache.instance
  const make = mod && typeof mod.createNotify === 'function' ? mod.createNotify : null
  if (!make) return null
  try {
    const instance = make({ workspace })
    instanceCache = { key, instance }
    return instance
  } catch {
    return null
  }
}

/** 收件箱兜底：格式和 dsh-notify/lib/core.mjs 的 writeInbox() 一致，notify 每轮会扫这里。 */
export function writeInboxFile(workspace, text) {
  try {
    const dir = path.join(workspace, '.notify-outbox')
    fs.mkdirSync(dir, { recursive: true })
    const name = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.json`
    const file = path.join(dir, name)
    fs.writeFileSync(file, JSON.stringify({ text, source: NOTIFY_SOURCE, session: '' }, null, 2), 'utf8')
    return file
  } catch {
    return ''
  }
}

function withTimeout(promise, ms) {
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`推送超过 ${Math.round(ms / 1000)} 秒没返回`)), ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
  // 超时先返回时，原 promise 仍可能在跑：接住它的结果/异常，别变成 unhandled rejection
  try { promise.catch(() => {}) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/push.mjs", e) }
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/** 往 <自检目录>/push.log 记一行（只记通道和结论，不记凭据）。 */
function logPush(dir, msg) {
  if (!dir) return
  try {
    appendLine(path.join(dir, 'push.log'), `[${fmtTime()}] ${msg}`)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/push.mjs", e) }
}

/**
 * 把一句话结论推出去。
 * @returns {Promise<{ok:boolean, channel:string, reason:string, text:string, file:string}>}
 */
export async function pushText(text, { dir = '', workspace = notifyWorkspace() } = {}) {
  const line = String(text || '').replace(/\s+$/, '')
  if (!line) return { ok: false, channel: '', reason: '空内容', text: '', file: '' }

  const mod = await loadNotifyCore()
  if (mod) {
    const instance = notifyInstance(mod, workspace)
    if (instance && typeof instance.push === 'function') {
      let r = null
      try {
        r = await withTimeout(instance.push({ source: NOTIFY_SOURCE, text: line, sessionId: '' }), PUSH_TIMEOUT_MS)
      } catch (err) {
        r = { ok: false, reason: err && err.message ? err.message : String(err) }
      }
      if (r && r.ok) {
        const channel = String(r.channel || 'notify')
        logPush(dir, `推送成功（${channel}）：${line}`)
        return { ok: true, channel, reason: '', text: line, file: '' }
      }
      // notify 按 source|text 去重：同一天同一条推过就返回「重复」，这不是失败，也不再塞收件箱
      if (r && String(r.reason || '') === '重复') {
        logPush(dir, `跳过（当天同一条已推过）：${line}`)
        return { ok: true, channel: '已推过（去重）', reason: '', text: line, file: '' }
      }
      logPush(dir, `notify 没推出去（${r && r.reason ? r.reason : '未知原因'}），改塞收件箱：${line}`)
    } else {
      logPush(dir, 'notify 拿不到 push 实例，改塞收件箱')
    }
  } else {
    logPush(dir, 'notify 的 lib/core.mjs 不在，改塞收件箱')
  }

  const file = writeInboxFile(workspace, line)
  if (file) {
    logPush(dir, `已塞进收件箱（等 notify 下一轮捡走）：${file}`)
    return { ok: true, channel: '收件箱（等 notify 轮询）', reason: '', text: line, file }
  }
  logPush(dir, `收件箱也写不进去（工作区 ${workspace}）：${line}`)
  return { ok: false, channel: '', reason: 'notify 与收件箱都不可用', text: line, file: '' }
}

const dayKey = (at) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(at || ''))
  if (m) return `${m[2]}-${m[3]}`
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 从检查输出里抠「几处/几项/几个」；抠不到返回 null。 */
export function extractCount(tail) {
  const text = Array.isArray(tail) ? tail.join('\n') : String(tail || '')
  const pats = [
    /发现\s*(\d+)\s*处/,
    /有问题[（(]\s*(\d+)\s*项/,
    /失败\s*(\d+)\s*个/,
    /缺\s*(\d+)\s*个/,
  ]
  for (const re of pats) {
    const m = re.exec(text)
    if (m) {
      const n = Number(m[1])
      if (Number.isFinite(n)) return n
    }
  }
  return null
}

/**
 * 摘要一行，形如：自检 12-03：plugins 正常 · bom 0 处 · tree 正常
 * bom 一律带数字（0 处也算）；其余类通过写「正常」，没过能抠到数字就写「N 处」，否则「有问题」。
 */
export function buildSummaryLine(results, at = '') {
  const rows = Array.isArray(results) ? results : []
  const key = dayKey(at)
  if (!rows.length) return `自检 ${key}：这一轮没跑到任何一类`
  const parts = rows.map((r) => {
    const label = String(r && r.target ? r.target : '未知')
    if (r && r.target === 'bom') {
      if (r.ok) return `${label} 0 处`
      const n = extractCount(r.tail)
      return n === null ? `${label} 有问题` : `${label} ${n} 处`
    }
    if (r && r.ok) return `${label} 正常`
    const n = extractCount(r && r.tail)
    return n === null ? `${label} 有问题` : `${label} ${n} 处`
  })
  return `自检 ${key}：${parts.join(' · ')}`
}

/** 自检跑完后调这个：拼摘要 + 推送，失败不抛。 */
export async function pushSelfCheck({ dir = '', results = [], at = '', workspace = notifyWorkspace() } = {}) {
  const text = buildSummaryLine(results, at)
  try {
    return await pushText(text, { dir, workspace })
  } catch (err) {
    const reason = err && err.message ? err.message : String(err)
    logPush(dir, `推送异常：${reason}`)
    return { ok: false, channel: '', reason, text, file: '' }
  }
}

export const _internals = { candidateFiles, coreCache, dayKey }
