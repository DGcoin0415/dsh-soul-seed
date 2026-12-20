/**
 * dsh-no-local-wait — 拦「本地硬等」（2026-12-13 master 定）
 *
 * 规则里早就写了「命令发出去就收，别本地倒计时等」，但那是文字，模型照样会用
 * Start-Sleep 堵着等（等饭熟、等洗漱、等回执）。这条改成硬闸：
 *
 * - 任何 shell/终端类工具调用，命令里出现 Start-Sleep / sleep 且秒数超过阈值（默认 20 秒），
 *   直接拒掉，并给出正确做法（发完就收、用定时任务或插件通知再叫回来）。
 * - 小于阈值的短等待放行（探测、重试、等文件句柄这类几秒钟的等待是正常的）。
 * - 阈值可用配置 maxSeconds 改。
 *
 * 为什么放在工具闸而不是鱼世界插件：Start-Sleep 是模型自己起 pwsh 时用的，
 * 跟鱼世界的 world_do 没关系，只有 DSH 的工具前置闸能拦到。
 */

export const name = 'dsh-no-local-wait'

const SHELL_TOOLS = /^(pwsh|powershell|bash|sh|shell|terminal_send|exec|run_command)$/i

function commandOf(args) {
  if (!args || typeof args !== 'object') return ''
  return String(args.command || args.cmd || args.script || args.code || args.text || '')
}

/** 命令里最长的一次等待（秒）；没有等待返回 0。 */
export function longestWaitSeconds(cmd) {
  const text = String(cmd || '')
  if (!text) return 0
  let max = 0
  const patterns = [
    /Start-Sleep\s+(?:-Seconds\s+)?(\d+(?:\.\d+)?)/gi,
    /\bsleep\s+(\d+(?:\.\d+)?)/gi,
    /\bwait\s+(\d+(?:\.\d+)?)/gi,
  ]
  for (const pattern of patterns) {
    let m
    while ((m = pattern.exec(text)) !== null) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > max) max = n
    }
  }
  return max
}

/** 纯判断，给自测和闸共用。返回拒绝原因或 undefined。 */
export function checkWait(toolName, args, maxSeconds = 20) {
  if (!SHELL_TOOLS.test(String(toolName || ''))) return undefined
  const sec = longestWaitSeconds(commandOf(args))
  if (sec <= Number(maxSeconds)) return undefined
  return `别本地硬等（这条要等 ${sec} 秒）：命令发出去就收这一轮，到点用定时任务（schedule_create）或插件通知再叫回来；要确认状态就直接查一次，不要 sleep。`
}

/**
 * 工具前置闸（tools/pre-execute，waterfall）。
 *
 * 2026-12-14 修：这里以前写的是 `ctx.tools.guard(...)`——**那个 API 不存在**，
 * 一加载就抛错，插件状态一直是「异常」，闸从来没生效过。改成官方事件写法，
 * 跟 dsh-guest-gate / dsh-tracks 一致；任何异常一律放行，不把主流程搞断。
 */
export function createHandler(config = {}) {
  const maxSeconds = Number(config.maxSeconds) > 0 ? Number(config.maxSeconds) : 20
  const stats = { checked: 0, denied: 0 }
  function onPreExecute(exec, next) {
    try {
      stats.checked += 1
      const reason = checkWait(exec && exec.name, exec && exec.arguments, maxSeconds)
      if (!reason) return next()
      stats.denied += 1
      return { kind: 'deny', reason, info: { name: 'NoLocalWait', code: 'LOCAL_WAIT_DENIED' } }
    } catch {
      try {
        return next()
      } catch {
        return { kind: 'allow' }
      }
    }
  }
  return { onPreExecute, stats }
}

export function apply(ctx, config = {}) {
  const handler = createHandler(config)
  ctx.on('tools/pre-execute', handler.onPreExecute)
  return { handler, stats: handler.stats }
}
