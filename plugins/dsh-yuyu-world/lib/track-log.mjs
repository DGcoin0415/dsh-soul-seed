// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 → 轨道联动（2026-12-04 master 定）。
 *
 * 轨道 = `shared/资料/运维.md` 的「固定轨道」，dsh-tracks 插件管着它，
 * 跑完往 `shared/轨道运行.md` 记一行。鱼世界这边每跑完一条例行，也记一笔，
 * 格式跟 dsh-tracks 的 log 一样：
 *   - YYYY-MM-DD HH:mm｜鱼世界·<名字>｜成功|失败|部分｜<note>
 *
 * 只追加，不整篇重写；拿不到工作区就返回失败，不抛，绝不影响例行本身。
 */
import fs from 'node:fs'
import path from 'node:path'

export function trackRunLine({ at = Date.now(), name, result, note = '' }) {
  const t = new Date(Number(at) + 8 * 3600_000)
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`
  const safe = (v) => String(v == null ? '' : v).replace(/\r?\n/g, ' ').trim().slice(0, 120)
  return `- ${stamp}｜鱼世界·${safe(name)}｜${safe(result)}｜${safe(note)}`
}

export function appendTrackRun({ workspace, name, result, note = '', at = Date.now(), file = '' } = {}) {
  try {
    const ws = String(workspace || process.env.DSH_YUYU_WORKSPACE || '')
    if (!ws) return { ok: false, reason: 'no-workspace' }
    if (!name) return { ok: false, reason: 'no-name' }
    const target = file || path.join(ws, 'shared', '轨道运行.md')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    let head = ''
    try {
      if (!fs.existsSync(target) || fs.statSync(target).size === 0) head = '# 轨道运行\n\n'
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/track-log.mjs", e) }
    fs.appendFileSync(target, head + trackRunLine({ at, name, result, note }) + '\n', 'utf8')
    return { ok: true, file: target }
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) }
  }
}
