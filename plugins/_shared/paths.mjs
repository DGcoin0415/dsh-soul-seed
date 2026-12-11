// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from './silent.mjs'

/**
 * 插件共用 · 路径表（2026-12-04 master 定）
 *
 * 为什么要这个：今天栽过一次——凭记忆去写 `shared/问题集.md`，实际它在 im 根目录，
 * 结果白写一份，找不到。路径这类东西别靠记，集中在这里，谁用谁 import。
 *
 * 用法：
 *   import { IM, SHARED, PLUGINS, fileIn } from '../_shared/paths.mjs'
 *   const p = fileIn(SHARED, '资料', '改法记录.md')
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = os.homedir()

/** 常用根 */
export const HOME_DIR = HOME
export const DSH = path.join(HOME, '.dsh')
export const IM = path.join(DSH, 'im')
export const SHARED = path.join(IM, 'shared')
export const PLUGINS = path.join(DSH, 'plugins')
export const SHARED_PLUGINS = path.join(PLUGINS, '_shared')
export const YUYU = path.join(DSH, 'yuyu')
export const OUTPUT = path.join(IM, 'out')
/** im 下的两个常用子目录（2026-12-07 收进来：以前各插件现场拼 state / .notify-outbox） */
export const STATE_DIR = path.join(IM, 'state')
export const IM_STATE = STATE_DIR
export const OUTBOX_DIR = path.join(IM, '.notify-outbox')
/** 记忆库（因果边等） */
export const MEMORY_INDEX = path.join(DSH, 'memory-index')
export const CAUSAL_FILE = path.join(MEMORY_INDEX, 'causal.jsonl')

/** 几份「账」，位置别猜 */
export const FILES = {
  agents: path.join(IM, 'AGENTS.md'),
  problemsRoot: path.join(IM, '问题集.md'), // 根目录那份（不是 shared 下）
  problemsYuyu: path.join(SHARED, '问题集-鱼世界.md'),
  optimizeYuyu: path.join(SHARED, '优化库-鱼世界.md'),
  changeLog: path.join(SHARED, '资料', '改法记录.md'),
  pluginIndex: path.join(SHARED, '资料', '插件一览.md'),
  tasks: path.join(IM, '任务.md'),
  handoff: path.join(IM, '交接.md'),
  yuyuIssues: path.join(PLUGINS, 'dsh-yuyu-world', 'ISSUES.md'),
}

/** 拼一个子路径（不做存在性检查） */
export function fileIn(base, ...parts) {
  return path.join(base, ...parts)
}

/**
 * 路径闸：要写/删之前先确认它在预期位置，别凭记忆。
 * @param {string} p 目标路径
 * @param {object} opts { mustExist: 必须已存在, under: 必须在这个目录下 }
 */
export function assertPath(p, opts = {}) {
  const target = path.resolve(String(p || ''))
  if (!target) throw new Error('路径闸：空路径')
  if (opts.under) {
    const base = path.resolve(String(opts.under))
    if (!target.toLowerCase().startsWith(base.toLowerCase() + path.sep) && target.toLowerCase() !== base.toLowerCase()) {
      throw new Error(`路径闸：${target} 不在 ${base} 下面，先确认再动`)
    }
  }
  if (opts.mustExist && !fs.existsSync(target)) {
    throw new Error(`路径闸：${target} 不存在——别凭记忆写路径，先 glob/read 确认`)
  }
  return target
}

/** 在若干候选位置里找一个存在的（同一份文件可能有历史位置） */
export function findExisting(candidates = []) {
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c
    } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/_shared/paths.mjs", e) }
  }
  return ''
}
