// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 精力实测记录（2026-12-09 master 定：明天跑一天再说）
 *
 * 为什么加：日志里**一条精力数据都没有**——插件一直没存过 world_now 的精力档位，
 * 看过就丢。所以「外卖到底耗不耗精力」现在纯靠猜。master 说先按外卖不耗精力跑，
 * 明天要能拿真数据说话，那就得先记下来。
 *
 * 记法：每次看到 world_now 里的精力档位，就跟上一笔比较——
 * 中间做了什么（做事/送单/走路/歇着）× 掉了多少档 → 明天一发话就能算速率。
 * 只记真发生的事，不猜；同一条状态重复拉不重复记。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function energyLogFile(yuyuDir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(yuyuDir, 'energy-log.jsonl')
}

/** 档位 → 序号（0 最有精神，5 最累）。 */
const ORDER = ['精力充沛', '精神不错', '有点累', '累了', '很累', '困得不行']

/** 从 world_now 里取当前在做的事（粗分，够算速率就行）。 */
export function doingKindOf(nowText) {
  const t = String(nowText || '')
  const d = (t.match(/在做：([^\n]+)/) || [])[1] || ''
  if (!d) return 'idle'
  if (/打零工/.test(d)) return 'work'
  if (/外卖|送单/.test(d)) return 'order'
  if (/钓鱼|挂竿/.test(d)) return 'fish'
  if (/走路|骑车|在路上|去.*的路上/.test(d) || /你在：[^\n]*路上/.test(t)) return 'walk'
  if (/吃|喝/.test(d)) return 'eat'
  if (/睡/.test(d)) return 'sleep'
  if (/洗澡|洗衣|洗漱/.test(d)) return 'wash'
  if (/读|看|发呆|歇|坐/.test(d)) return 'rest'
  return 'other'
}

/**
 * 记一笔（同一档位、同一件事、同一分钟不重复）。
 * @returns {object|null} 真正记下的那条
 */
export function recordEnergy(nowText, level, yuyuDir, now = Date.now()) {
  const lv = String(level || '')
  const i = ORDER.indexOf(lv)
  if (i < 0) return null
  const rec = {
    at: Number(now),
    day: new Date(Number(now) + 8 * 3600e3).toISOString().slice(0, 10),
    time: new Date(Number(now) + 8 * 3600e3).toISOString().slice(11, 16),
    level: lv,
    idx: i,
    doing: doingKindOf(nowText),
  }
  const f = energyLogFile(yuyuDir)
  // 去重：同一天、同一分钟、同一档、同一件事只记一次
  try {
    if (fs.existsSync(f)) {
      const lines = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean)
      const lastLine = lines[lines.length - 1]
      if (lastLine) {
        const last = JSON.parse(lastLine)
        if (last.day === rec.day && last.time === rec.time && last.level === rec.level && last.doing === rec.doing) return null
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/energy-log.mjs", e) }
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.appendFileSync(f, JSON.stringify(rec) + '\n', 'utf8')
    return rec
  } catch {
    return null
  }
}

/** 读某一天的记录。 */
export function readEnergyLog(yuyuDir, day) {
  const f = energyLogFile(yuyuDir)
  try {
    return fs.readFileSync(f, 'utf8').trim().split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } })
      .filter((x) => x && (!day || x.day === day))
  } catch {
    return []
  }
}

/**
 * 算某件事的实测掉率：相邻两条记录之间，做了这件事掉了多少档/分钟。
 * @returns {Array<{doing:string, minutes:number, dropIdx:number, per10:number}>}
 */
export function measureDrain(yuyuDir, day) {
  const rows = readEnergyLog(yuyuDir, day)
  const out = []
  for (let i = 1; i < rows.length; i += 1) {
    const a = rows[i - 1]
    const b = rows[i]
    const minutes = (b.at - a.at) / 60_000
    if (minutes <= 0 || minutes > 120) continue // 中间断了太久就跳过
    const dropIdx = b.idx - a.idx
    out.push({ doing: a.doing, minutes: Math.round(minutes), dropIdx, per10: Math.round((dropIdx / minutes) * 10 * 100) / 100 })
  }
  return out
}

export default { energyLogFile, doingKindOf, recordEnergy, readEnergyLog, measureDrain }
