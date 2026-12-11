// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * dsh-guards · 三道闸的纯逻辑（2026-12-04 master 定：凭记忆的活，先跑闸）
 *
 *   ref     指代：带「上次/之前/刚才/那个/上回」→ 把最近对话捞出来
 *   routine 例行：照 schedule.json / wake.json 念，不凭印象
 *   time    定时：只认 HH:MM 和「every N」，算下次触发
 *
 * 全是只读 + 纯计算，不碰游戏、不改文件。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()
export const IM = path.join(HOME, '.dsh', 'im')
const LIVE = path.join(IM, 'shared', '实时.md')
const RP = path.join(HOME, '.dsh', 'yuyu', 'schedule.json')
const WP = path.join(HOME, '.dsh', 'yuyu', 'wake.json')

const CUES = /上次|上回|之前|刚才|刚刚|那个|那件|前面说|刚说/

export function refRecall(q) {
  const text = String(q || '').trim()
  if (!text) return { hit: false, text: '用法：guard action=ref q="上次说的那个…"' }
  if (!CUES.test(text)) return { hit: false, text: '这句没有指代词，不用捞。' }
  const out = [`指代闸：这句带指代词 → ${text}`, '', '最近对话（新的在下）：']
  try {
    const lines = fs.readFileSync(LIVE, 'utf8').split('\n').filter((l) => /^- \[/.test(l))
    for (const l of lines.slice(-8)) out.push('  ' + l.slice(0, 160))
  } catch (e) {
    out.push('  （实时.md 读不到：' + e.message + '）')
  }
  out.push('', '判完再答：先看这些哪条对得上；对不上就问「你是指哪句/哪件」。')
  return { hit: true, text: out.join('\n') }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function nextDue(r, now = new Date()) {
  if (r.at) {
    const [h, m] = String(r.at).split(':').map(Number)
    if (Number.isFinite(h) && Number.isFinite(m)) {
      const d = new Date(now)
      d.setHours(h, m, 0, 0)
      if (d <= now) d.setDate(d.getDate() + 1)
      return d
    }
    return null
  }
  if (r.every != null) {
    const hours = Number(r.every)
    if (!Number.isFinite(hours) || hours <= 0) return null
    const last = r.lastRun ? new Date(r.lastRun).getTime() : 0
    const base = last || now.getTime()
    return new Date(Math.max(base + hours * 3600_000, now.getTime()))
  }
  return null
}

export function routineStatus() {
  const sched = readJson(RP)
  const wake = readJson(WP)
  if (!sched) return `例行状态：schedule.json 读不到（${RP}）`
  const fmt = (d) => (d ? d.toLocaleString('zh-CN', { hour12: false }) : '—')
  const out = ['例行状态（照文件念，不凭印象）：']
  for (const r of sched.routines || []) {
    const last = r.lastRun ? new Date(r.lastRun) : null
    out.push(
      `- ${r.id}｜${r.enabled === false ? '关' : '开'}｜${r.at ? '每天 ' + r.at : r.every ? '每 ' + r.every + ' 小时' : '一次性'}｜上次 ${fmt(last)}｜下次 ${fmt(nextDue(r))}`,
    )
  }
  const cfg = (wake && wake.config) || {}
  const lim = wake ? wake.rateLimitedUntil : null
  out.push('', '叫醒：')
  out.push(`- 开关：${cfg.enabled === false ? '关' : '开'}｜额度：${wake ? wake.dayCount : '?'}/${cfg.dayMax ?? '?'}`)
  out.push(`- 限速到：${lim ? new Date(Number(lim)).toLocaleString('zh-CN', { hour12: false }) : '没限速'}`)
  return out.join('\n')
}

export function timeValidate(spec) {
  const arg = String(spec || '').trim()
  if (!arg) return { ok: false, text: '用法：guard action=time spec="08:30" 或 spec="every 3"' }
  const now = new Date()
  const out = [`定时校验：${arg}`]
  const hhmm = arg.match(/^(\d{1,2}):(\d{2})$/)
  const every = arg.match(/^(?:every|每)\s*(\d+(?:\.\d+)?)\s*(?:小时|h)?$/i)
  if (hhmm) {
    const h = Number(hhmm[1])
    const m = Number(hhmm[2])
    if (h > 23 || m > 59) return { ok: false, text: `不合法：${arg}（时 0-23、分 0-59）` }
    const next = new Date(now)
    next.setHours(h, m, 0, 0)
    if (next <= now) next.setDate(next.getDate() + 1)
    out.push(`类型：每天 ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`)
    out.push(`下次：${next.toLocaleString('zh-CN', { hour12: false })}`)
    out.push(`再下次：${new Date(next.getTime() + 86400_000).toLocaleString('zh-CN', { hour12: false })}`)
  } else if (every) {
    const n = Number(every[1])
    if (!(n > 0)) return { ok: false, text: '不合法：间隔必须大于 0' }
    out.push(`类型：每 ${n} 小时一次`)
    out.push(`下次：${new Date(now.getTime() + n * 3600_000).toLocaleString('zh-CN', { hour12: false })}`)
  } else {
    return { ok: false, text: `不支持这种写法：${arg}\n只认 HH:MM 和「every N」，cron/周几先问 master。` }
  }
  try {
    const sched = JSON.parse(fs.readFileSync(RP, 'utf8'))
    const same = (sched.routines || []).filter((r) => String(r.at || '') === arg)
    if (same.length) out.push(`注意：现有例行里 ${same.map((r) => r.id).join('、')} 已经是这个时间`)
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/guards.mjs", e) }
  return { ok: true, text: out.join('\n') }
}
