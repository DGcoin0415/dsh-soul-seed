/**
 * 鱼世界 · 单会话操作锁（2026-12-06 master 定：单线程——这边在操作，别的会话一律不准操作）
 *
 * 不设过期时间：谁最后成功发过命令，锁就一直是他的；别的会话再发一律挡回去。
 * 换手只有一条路：yuyu action=claim（master 让换手时用）。
 * 插件内部（唤醒、例行）不经过工具闸，不受影响。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MUTATING_ACTIONS = new Set(['go', 'do', 'say', 'update', 'feed'])

export function lockFile() {
  // 2026-12-10 修：支持 DSH_YUYU_HOME 覆盖（自测/回放用临时目录，别读真实操作锁）。
  const dir = String(process.env.DSH_YUYU_HOME || '').trim()
  return path.join(dir ? path.resolve(dir) : path.join(os.homedir(), '.dsh', 'yuyu'), 'owner.json')
}

export function readOwner(file = lockFile()) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!o || !o.sessionId) return null
    return { sessionId: String(o.sessionId), at: Number(o.at) || 0 }
  } catch {
    return null
  }
}

export function writeOwner(sessionId, now = Date.now(), file = lockFile()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ sessionId, at: now }), 'utf8')
    return true
  } catch {
    return false
  }
}

export function shortId(id = '') {
  const s = String(id || '')
  return s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-6)}` : s
}

/**
 * 检查这个会话现在能不能操作游戏（单线程，不过期）。
 * @returns {{ok:boolean, owner?:{sessionId:string,at:number}}}
 */
export function checkOwner({ sessionId = '', file = lockFile() } = {}) {
  if (!sessionId) return { ok: true } // 拿不到会话身份就不拦（插件内部/旧调用）
  const owner = readOwner(file)
  if (!owner) return { ok: true }
  if (owner.sessionId === sessionId) return { ok: true, owner }
  return { ok: false, owner }
}
