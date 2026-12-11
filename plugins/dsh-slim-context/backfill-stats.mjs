// 一次性回填：把 slim-context.log 里已有的压缩记录灌进落盘账本 stats.json
// 之后新压缩由 trim.mjs 自己记账，不用再跑这个。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { load } from './lib/stats-store.mjs'

const dir = path.join(os.homedir(), '.dsh', 'slim-context')
const logFile = path.join(dir, 'slim-context.log')
const statsFile = path.join(dir, 'stats.json')

const re = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z).*?兜底压缩\s*(\d+)\s*条工具输出，腾出约\s*(\d+)\s*字.*会话\s*(\w{8})/
const agg = new Map()
for (const line of fs.readFileSync(logFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(re)
  if (!m) continue
  const sid = m[4]
  const dropped = Number(m[2])
  const chars = Number(m[3])
  const cur = agg.get(sid) || { trims: 0, dropped: 0, chars: 0, lastAt: 0 }
  cur.trims += 1
  cur.dropped += dropped
  cur.chars += chars
  cur.lastAt = Math.max(cur.lastAt, Date.parse(m[1]) || 0)
  agg.set(sid, cur)
}

const o = load()
for (const [k, v] of agg) o.sessions[k] = v
o.total = Object.values(o.sessions).reduce(
  (a, v) => ({ trims: a.trims + v.trims, dropped: a.dropped + v.dropped, chars: a.chars + v.chars }),
  { trims: 0, dropped: 0, chars: 0 },
)
o.updatedAt = Date.now()
fs.writeFileSync(statsFile, JSON.stringify(o, null, 2), 'utf8')
console.log(`回填完成：${agg.size} 个会话，合计 ${o.total.trims} 次、${o.total.chars.toLocaleString()} 字`)
