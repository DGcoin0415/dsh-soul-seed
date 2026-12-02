// 跑一轮自检并落盘：last-report.md（覆盖）、history.jsonl（追加）、定时轮次再写 state.json。
// 工具和定时任务共用这一份，手动跑与定时跑互斥（同一进程里同时只跑一轮）。
import { appendLine } from './atomic.mjs'
import { CHECKS, runTargets } from './checks.mjs'
import { paths, fmtTime, writeState } from './config.mjs'
import { headline, summarize, writeReport } from './report.mjs'

let busy = false

export function isBusy() {
  return busy
}

/**
 * @param {object} o
 * @param {string} o.dir          selfcheck 目录
 * @param {string[]} o.targets    scan/tree/bom/path 的子集
 * @param {boolean} o.fix         只有 bom 认这个
 * @param {'手动'|'定时'} o.trigger
 * @param {string|null} o.boundaryDay  定时轮次的日期 key（写 state 用；手动传 null 不占名额）
 */
export async function runSelfCheck({ dir, targets, fix = false, trigger = '手动', boundaryDay = null }) {
  if (busy) {
    return { busy: true, ok: false, results: [], text: '已经有一轮自检在跑，等它跑完再看。' }
  }
  busy = true
  const started = Date.now()
  try {
    const wanted = targets && targets.length ? targets : CHECKS.map((c) => c.target)
    const full = wanted.length === CHECKS.length
    const scope = full ? '四类全部' : wanted.join('、')
    const results = await runTargets(wanted, { dir, fix })
    const elapsedMs = Date.now() - started
    const at = fmtTime()

    writeReport(dir, { at, trigger, scope, results, elapsedMs })

    const passed = results.filter((r) => r.ok).map((r) => r.target)
    const failed = results.filter((r) => !r.ok).map((r) => r.target)
    const ok = failed.length === 0

    const p = paths(dir)
    appendLine(
      p.history,
      JSON.stringify({
        at,
        trigger,
        scope,
        ok,
        passed,
        failed,
        results: results.map((r) => ({
          target: r.target,
          status: r.status,
          code: r.code,
          ms: r.ms,
          ...(r.error ? { error: r.error } : {}),
        })),
      }),
    )

    if (boundaryDay) writeState(dir, { lastDay: boundaryDay, ok, report: p.report })

    return {
      busy: false,
      ok,
      results,
      elapsedMs,
      at,
      report: p.report,
      history: p.history,
      text: summarize(results, { trigger, scope, elapsedMs }),
      headline: headline(results),
    }
  } finally {
    busy = false
  }
}
