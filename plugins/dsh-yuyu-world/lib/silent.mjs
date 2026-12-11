// 静默失败计数（2026-12-04 master 定：空 catch 太多，出错静默，排查全靠猜）
// 用法：catch (e) { silent('wake-tick/决策块', e) }
// 落盘：~/.dsh/yuyu/state/silent-fails.json，30 秒节流一次；任何失败都吞掉，绝不影响主流程。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { noteTrace } from './traceback.mjs'

const FILE = path.join(os.homedir(), '.dsh', 'yuyu', 'state', 'silent-fails.json')
const buf = new Map()
let lastFlush = 0
// 同一处一小时内静默失败 3 次 → 自动落一条回溯（2026-12-04 master 定：出问题先回溯源头）
const spikes = new Map()

export function silent(where, err, ctx) {
  try {
    const key = String(where || 'unknown').slice(0, 80)
    const detail = [
      err && err.code ? String(err.code) : '',
      String((err && (err.message || err)) || ''),
      ctx ? JSON.stringify(ctx).slice(0, 180) : '',
    ].filter(Boolean).join(' | ')
    buf.set(key, (buf.get(key) || 0) + 1)
    const now = Date.now()
    const s = spikes.get(key) || { since: now, n: 0, traced: false }
    if (now - s.since > 3600_000) {
      s.since = now
      s.n = 0
      s.traced = false
    }
    s.n += 1
    spikes.set(key, s)
    if (s.n >= 3 && !s.traced) {
      s.traced = true
      noteTrace({
        kind: 'silent-spike',
        what: `一处反复静默失败：${key}`,
        detail,
        whyNot: '这处 catch 只吞不记（或判据没覆盖到），错了没人知道',
        result: '功能默默不执行，日志看着干净，事实是没干成，靠人迟早才发现',
        fix: `去 ${key} 那处看判据和参数，补校验；再错就用 noteTrace 记清原因，别只 silent`,
      })
    }
    if (now - lastFlush < 30_000) return
    lastFlush = now
    let data = {}
    try {
      data = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}
    } catch {}
    data.counts = data.counts && typeof data.counts === 'object' ? data.counts : {}
    for (const [k, v] of buf) data.counts[k] = Number(data.counts[k] || 0) + v
    data.updatedAt = new Date().toISOString()
    data.lastError = ('[' + key + '] ' + detail).slice(0, 240)
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(data, null, 1), 'utf8')
    buf.clear()
  } catch {
    // 计数失败也不许影响业务
  }
}

/** 读最近统计（health / 排查用） */
export function silentStats() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}
  } catch {
    return {}
  }
}
