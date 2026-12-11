// 每日定时：默认 04:30 本地时间跑全部四类。
// 套路照 dsh-misa-soul/lib/backup.mjs：setTimeout → unref → 跑完重排；用 state.json 的
// lastDay/ok 保证同一天成功过就不重跑；刚装上还没有 state 时不补跑旧时间点，只排下一次。
import { CHECKS } from './checks.mjs'
import { hasState, latestBoundary, nextBoundary, okOn, readState } from './config.mjs'
import { runSelfCheck } from './run.mjs'

const ALL = () => CHECKS.map((c) => c.target)

export function startDailySelfCheck({ dir, cfg, log = () => {} }) {
  if (!cfg || cfg.enabled === false) return () => {}
  const hour = cfg.hour
  const minute = cfg.minute
  let stopped = false
  let timer = null

  function unref(t) {
    try { if (t && typeof t.unref === 'function') t.unref() } catch {}
    return t
  }

  function arm(delayMs, fn) {
    timer = unref(
      setTimeout(async () => {
        timer = null
        if (stopped) return
        try {
          await fn()
        } catch (err) {
          log('定时自检出错：' + (err && err.stack ? err.stack : err))
        }
        scheduleNext()
      }, Math.max(0, delayMs)),
    )
  }

  async function runDay(day) {
    log(`开始每日自检（${day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} 这一班）`)
    const res = await runSelfCheck({ dir, targets: ALL(), fix: false, trigger: '定时', boundaryDay: day })
    log('每日自检完成：' + (res.headline || res.text || '（无结论）'))
    return res
  }

  function scheduleNext() {
    if (stopped) return
    const at = nextBoundary(hour, minute)
    arm(at - Date.now(), () => {
      const day = latestBoundary(hour, minute)
      if (okOn(day, readState(dir))) {
        log(`今天已经成功跑过（${day}），跳过`)
        return
      }
      return runDay(day)
    })
  }

  if (hasState(dir)) {
    const day = latestBoundary(hour, minute)
    if (!okOn(day, readState(dir))) {
      // 上次没跑成（机器关机/DSH 没开/那天失败了）：起来后补跑一次，只补一次。
      const delay = 5000 + Math.floor(Math.random() * 5000)
      log(`上一个时间点没成功过（${day}），${Math.round(delay / 1000)} 秒后补跑一次`)
      arm(delay, () => runDay(day))
    } else {
      scheduleNext()
    }
  } else {
    // 刚装上：不追旧账，只排下一次。
    scheduleNext()
  }

  return () => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
}
