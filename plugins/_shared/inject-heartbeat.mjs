// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from './silent.mjs'

// inject-heartbeat.mjs —— 插件「保证完整注入」的公共小工具。
// 每个在 systemPrompt 里挂 section 的插件，在 section 的 text 函数里调一次 recordHeartbeat(插件名, 会话id, 字数)：
// 1) 证明这个插件的注入这一轮真的执行了；
// 2) 落盘 ~/.dsh/selfcheck/injections*.json，给 selfcheck 的插件巡检对账（谁该注入、谁没心跳）。
// 写盘 30 秒节流；任何错误都吞掉，绝不影响插件本身。
//
// 2026-12-10 修（体检报告第 6 条）：
//   - 每个进程各写各的心跳文件 injections.<pid>.json，不再多个进程抢同一个文件；
//   - 改名的原子写在 Windows 上遇到占用会失败，改成「重试 3 次 + 失败清掉临时文件」；
//   - 模块加载时清一遍超过 1 小时的 tmp 残留；
//   - readHeartbeat() 会把所有进程的心跳合并成一张表（旧版单文件 injections.json 仍然读）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIR = path.join(os.homedir(), '.dsh', 'selfcheck')
const LEGACY = path.join(DIR, 'injections.json')
const PER_PROC = path.join(DIR, `injections.${process.pid}.json`)
const THROTTLE_MS = 30 * 1000
const TMP_MAX_AGE_MS = 60 * 60 * 1000
const lastWrite = new Map()

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
}

/** 带重试的原子写；失败一定把临时文件删掉，不留垃圾。 */
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tmp, text, 'utf8')
    let lastErr = null
    for (let i = 0; i < 3; i += 1) {
      try {
        fs.renameSync(tmp, file)
        return true
      } catch (e) {
        lastErr = e
        sleepSync(20 * (i + 1))
      }
    }
    if (lastErr) throw lastErr
    return true
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
  }
}

/** 清掉旧的 tmp 残留（>1 小时），防止越积越多。 */
function cleanupTmp() {
  try {
    const now = Date.now()
    for (const name of fs.readdirSync(DIR)) {
      if (!name.includes('.tmp-')) continue
      const p = path.join(DIR, name)
      try {
        const st = fs.statSync(p)
        if (now - st.mtimeMs > TMP_MAX_AGE_MS) fs.unlinkSync(p)
      } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
}

try { cleanupTmp() } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }

/**
 * 记一次注入心跳。plugin 必填；sessionId/bytes 可空。
 * 返回 true 表示这条确实写盘了（被节流跳过也返回 false，不算错）。
 */
export function recordHeartbeat(plugin, sessionId = '', bytes = 0) {
  try {
    const name = String(plugin || '').trim()
    if (!name) return false
    const now = Date.now()
    const key = `${name}:${process.pid}`
    const prev = lastWrite.get(key) || 0
    if (now - prev < THROTTLE_MS) return false
    lastWrite.set(key, now)

    let data = { plugins: {}, updatedAt: null }
    try {
      data = JSON.parse(fs.readFileSync(PER_PROC, 'utf8'))
      if (!data || typeof data !== 'object' || !data.plugins) data = { plugins: {} }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
    data.plugins[name] = {
      at: new Date(now).toISOString(),
      session: String(sessionId || '').slice(0, 40),
      bytes: Number(bytes) || 0,
      pid: process.pid,
    }
    data.updatedAt = new Date(now).toISOString()
    atomicWrite(PER_PROC, JSON.stringify(data, null, 2))
    return true
  } catch {
    return false
  }
}

/** 读当前心跳表（巡检用）：合并所有进程的文件，同一插件取最新那条。 */
export function readHeartbeat() {
  const merged = {}
  const take = (file) => {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!d || typeof d !== 'object' || !d.plugins) return
      for (const [k, v] of Object.entries(d.plugins)) {
        if (!merged[k] || String(v?.at || '') > String(merged[k]?.at || '')) merged[k] = v
      }
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
  }
  take(LEGACY)
  try {
    for (const name of fs.readdirSync(DIR)) {
      if (/^injections\.\d+\.json$/.test(name)) take(path.join(DIR, name))
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/inject-heartbeat.mjs", e) }
  return { plugins: merged }
}
