// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界 · 优化库（2026-12-04 master 定）
 *
 * 跟问题集分开：问题集记「出过什么岔子」，这里记「还有哪儿能更好」。
 * 落 `~/.dsh/im/shared/优化库-鱼世界.md`，same 机制：
 *   - 当场写（谁发现谁写），同一个点一天只记一次；
 *   - 自动进联想（文件在 shared/ 下，memory-index 会索引）。
 * 行格式：- 时间 · 哪里 · 现状 · 可优化 · 预期效果 · 优先级
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// 路径不凭记忆（2026-12-04 master 定）：走共用路径表
import { FILES } from '../../_shared/paths.mjs'

export const OPT_FILE = FILES.optimizeYuyu

const HEADER = `# 鱼世界 · 优化库

> 问题集记「出过什么岔子」；这里记「还有哪儿能更好」。
> 插件当场写（noteOptimize），同一个点一天只记一次；写在 shared/ 下，联想能搜到。
> 优先级：P0 不做会出错、P1 常踩、P2 顺手、P3 有空再说。

## 待办（插件写）

`

function ensure() {
  try {
    if (!fs.existsSync(OPT_FILE)) {
      fs.mkdirSync(path.dirname(OPT_FILE), { recursive: true })
      fs.writeFileSync(OPT_FILE, HEADER)
    }
  } catch {
    /* 建不了就算了 */
  }
}

/**
 * 记一条优化点。
 * @param {object} o { what, where, now, plan, effect, priority }
 */
export function noteOptimize(o = {}) {
  try {
    ensure()
    const what = String(o.what || '').slice(0, 120)
    if (!what) return null
    const day = new Date().toISOString().slice(0, 10)
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
    let cur = ''
    try {
      cur = fs.readFileSync(OPT_FILE, 'utf8')
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/optimize.mjs", e) }
    if (cur.includes(day) && cur.includes(what)) return null // 一天一条，别刷屏
    const row = `- ${stamp} · ${what} · 现状：${String(o.now || '（没写）').slice(0, 80)} · 可优化：${String(o.plan || '（没写）').slice(0, 120)} · 效果：${String(o.effect || '（没写）').slice(0, 80)} · ${String(o.priority || 'P2')}${o.where ? ' · ' + String(o.where).slice(0, 60) : ''}`
    fs.appendFileSync(OPT_FILE, row + '\n')
    return row
  } catch {
    return null
  }
}

/** 最近 N 条（自检/health 用） */
export function recentOptimize(n = 5) {
  try {
    return fs
      .readFileSync(OPT_FILE, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .slice(-n)
  } catch {
    return []
  }
}
