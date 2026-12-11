/**
 * 鱼世界 · 命令来源标记（2026-12-09 master 定：master 发的目的地不许被插件拉走）
 *
 * 问题：会话和插件发 world_go 走的是同一个 callMcpTool，命令层分不清谁发的。
 * 结果 master 刚说「去潮汐超市」，插件下一拍找单循环就改成枫岭米粉，人白走一小时。
 *
 * 做法：会话发命令前把来源标成 'session'，发完复原；命令层据此判断——
 * 会话发的写一把「master 锁」，锁内插件自己的 go 一律拦下（回家/去同一处除外）。
 * 同进程、同步调用，用模块级变量就够，不落盘。
 */

let origin = 'plugin'

export function setOrigin(next) {
  origin = next === 'session' ? 'session' : 'plugin'
}

export function getOrigin() {
  return origin
}

export function isSession() {
  return origin === 'session'
}

/** 跑一段会话命令，跑完自动复原来源（异常也复原）。 */
export async function asSession(fn) {
  const prev = origin
  origin = 'session'
  try {
    return await fn()
  } finally {
    origin = prev
  }
}
