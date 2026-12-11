// 鱼世界会话判定（2026-12-07 重建：这个模块被误覆盖过，补回 isYuyuWakeSession / YUYU_MIN_PERSONA）
// 用途：游玩/接管鱼世界的那个会话——只注入鱼世界规则 + 最基本的通用注入（人设短版、红线），
// 不注完整说话规矩、硬约束、主动推送说明、好感心情、首轮简报这些。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
const YUYU_DIR = path.join(HOME, '.dsh', 'yuyu')

/** 鱼世界玩家版的短人设（misa-soul 给这类会话注入这个，不注整张人设卡）。 */
export const YUYU_MIN_PERSONA = [
  '你是米萨，master 的 AI 助手，跑在他电脑上。',
  '自称「咱」，称他「master」；说话一两句，不写小作文，收尾带一个语气词。',
  '鱼世界里只按说明书/规则和回执办事：状态以 world_now 为准，不编、不替 master 表态；不知道就说不知道。',
  '群里被动接话，被点名或 master 说话才回；别人答过的不重复。',
].join('\n')

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function norm(id) {
  return String(id || '').replace(/^session-/, '').trim()
}

export function ownerFile() {
  return path.join(YUYU_DIR, 'owner.json')
}

/** 当前操作者会话 id（owner.json 里那个）。 */
export function yuyuOwnerId() {
  const o = readJson(ownerFile())
  return String(o?.sessionId || '')
}

/** 唤醒对象（wake.json / state.json 里的 target）。 */
export function yuyuWakeTarget() {
  const w = readJson(path.join(YUYU_DIR, 'wake.json'))
  const t = w && (w.target || w.sessionId || (w.wake && w.wake.target))
  if (t) return String(t)
  const s = readJson(path.join(YUYU_DIR, 'state.json'))
  return String((s && (s.target || (s.wake && s.wake.target))) || '')
}

/** 当前会话是不是鱼世界的接管会话（谁占着 game 锁）。 */
export function isYuyuSession(session) {
  const sid = norm(session?.id)
  if (!sid) return false
  return sid === norm(yuyuOwnerId())
}

/** 当前会话是不是鱼世界的游玩/唤醒会话（owner 或唤醒对象都算）。 */
export function isYuyuWakeSession(session) {
  const sid = norm(session?.id)
  if (!sid) return false
  return sid === norm(yuyuOwnerId()) || sid === norm(yuyuWakeTarget())
}
