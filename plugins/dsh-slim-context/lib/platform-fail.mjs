// 平台 compact 失败记账（2026-12-13 master 定）：平台压不动时别死等——
// 同一会话 30 分钟内连续失败 2 次就判「平台裁不动」，交给自己的折叠接手。
// 状态落 ~/.dsh/slim-context/state/platform-fail.json；记账失败一律静默，不影响放行请求。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 失败计数窗口：30 分钟内没新失败就从 1 重新算。 */
export const PLATFORM_FAIL_WINDOW_MS = 30 * 60 * 1000
/** 连续失败几次判平台裁不动。 */
export const PLATFORM_GIVE_UP_COUNT = 2

/** 记账文件路径（跟着 home 走，不写死盘符）。 */
export function platformFailFile() {
  return path.join(os.homedir(), '.dsh', 'slim-context', 'state', 'platform-fail.json')
}

function keyOf(sid) {
  return String(sid ?? '').trim()
}

function readAll() {
  try {
    const data = JSON.parse(fs.readFileSync(platformFailFile(), 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

/** 原子写：先写 .tmp 再 rename，写不了就 silent。 */
function writeAll(data) {
  try {
    const file = platformFailFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch { /* 记账失败不影响主流程 */ }
}

/** 记一次平台失败：30 分钟窗口内累加，超窗口从 1 重算。 */
export function recordPlatformFail(sid) {
  const key = keyOf(sid)
  if (!key) return
  try {
    const data = readAll()
    const now = Date.now()
    const prev = data[key]
    const prevAt = Number(prev?.lastAt) || 0
    const fresh = prevAt > 0 && now - prevAt <= PLATFORM_FAIL_WINDOW_MS
    data[key] = { count: fresh ? (Number(prev?.count) || 0) + 1 : 1, lastAt: now }
    writeAll(data)
  } catch { /* silent */ }
}

/** 平台压成功：把这个会话的失败计数清掉。 */
export function recordPlatformOk(sid) {
  const key = keyOf(sid)
  if (!key) return
  try {
    const file = platformFailFile()
    if (!fs.existsSync(file)) return
    const data = readAll()
    if (!(key in data)) return
    delete data[key]
    writeAll(data)
  } catch { /* silent */ }
}

/** 平台是不是已经判废：30 分钟内连续失败 ≥ 2 次。 */
export function platformGivenUp(sid, now = Date.now()) {
  const key = keyOf(sid)
  if (!key) return false
  try {
    const entry = readAll()[key]
    const count = Number(entry?.count) || 0
    const lastAt = Number(entry?.lastAt) || 0
    if (count < PLATFORM_GIVE_UP_COUNT) return false
    if (lastAt <= 0) return false
    const age = now - lastAt
    return age >= 0 && age <= PLATFORM_FAIL_WINDOW_MS
  } catch {
    return false
  }
}
