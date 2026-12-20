/**
 * 鱼世界 · 大目标 + 摘要注入（2026-12-15 master 定：方案 1）
 *
 * master 原话：现在排班那些不改，就六个外卖、四个班，时不时去钓个鱼；
 * 钓鱼可以少上几班或者少跑几单；剩下的就是攒钱了。
 * 目标存 ~/.dsh/yuyu/goal.json（readGoal 读它）；每轮只注目标一行 + 硬约束摘要 + 优先级，
 * 不再整块注入 YUYU_RULES / YUYU_BASIC_INJECT（细节按 Y 编号查细节库）。开关：shared/.yuyu-brief.json。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_GOAL =
  '攒钱优先：每天 6 个外卖单、4 个班；有空去钓鱼，钓鱼可以抵少上几班或少跑几单；剩下的时间攒钱（大彩电、家具、驾照、小汽车；大件和报名由 master 定）。'

export function goalPath(dir = path.join(os.homedir(), '.dsh', 'yuyu')) {
  return path.join(dir, 'goal.json')
}

export function readGoal(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(goalPath(dir), 'utf8').replace(/^\uFEFF/, ''))
    if (j && typeof j.goal === 'string' && j.goal.trim()) return j.goal.trim()
  } catch { /* 没文件/坏文件就用默认 */ }
  return DEFAULT_GOAL
}

export const BRIEF_RULES = [
  '【硬约束】① 班上的活 10 分钟内 world_do task-N（超时扣 6 贝）② 大件/报名/请客先问 master，别乱花（代码闸会拦）③ 累了/不舒服先歇、不往远跑——但 master 当场定的安排优先，身体提醒只报状态 ④ 每天外卖出满 6 单、班够 4 个，钓鱼可抵少上几班或少数几单 ⑤ 不知道就查 shared/资料/细节库-鱼世界.md（Y 编号）或 memory_search，别瞎猜',
  '【优先级】master 当场交代 > 日常目标 > 通用提醒（身体提醒只报状态，不推翻已定安排）',
].join('\n')

export const BRIEF_TAIL = '\n\n【细则】查 shared/资料/细节库-鱼世界.md（Y 编号）、shared/记忆/鱼世界坑清单-*.md；状态/回执以 world_now 为准。'

export function goalBlock(goal) {
  const g = typeof goal === 'string' && goal.trim() ? goal.trim() : DEFAULT_GOAL
  return '## 鱼世界\n【今天的目标】' + g + '\n' + BRIEF_RULES + BRIEF_TAIL
}

/** 摘要注入开关（.yuyu-brief.json enabled=true 才走摘要版）。 */
export function briefOn(workspaceDir) {
  try {
    const f = path.join(workspaceDir || '', 'shared', '.yuyu-brief.json')
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')).enabled === true
  } catch {
    return false
  }
}
