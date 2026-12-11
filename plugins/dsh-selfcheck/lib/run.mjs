// 跑一轮自检并落盘：last-report.md（覆盖）、history.jsonl（追加）、定时轮次再写 state.json。
// 工具和定时任务共用这一份，手动跑与定时跑互斥（同一进程里同时只跑一轮）。
import path from 'node:path'
import { appendLine } from './atomic.mjs'
import { CHECKS, runTargets } from './checks.mjs'
import { paths, fmtTime, writeState } from './config.mjs'
import { headline, summarize, writeReport } from './report.mjs'
import { pushSelfCheck, pushText } from './push.mjs'
import { trackFailures } from './streak.mjs'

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
 * @param {boolean} [o.notify=true]  跑完是否推一条摘要（false = 只写文件，不推）
 */
export async function runSelfCheck({ dir, targets, fix = false, trigger = '手动', boundaryDay = null, notify = true }) {
  if (busy) {
    return { busy: true, ok: false, results: [], text: '已经有一轮自检在跑，等它跑完再看。' }
  }
  busy = true
  const started = Date.now()
  try {
    const wanted = targets && targets.length ? targets : CHECKS.map((c) => c.target)
    const full = wanted.length === CHECKS.length
    const scope = full ? '全部' : wanted.join('、')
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

    // 2026-12-10 加：连续 3 天红 → 升级成待办（escalations.md），7 天内不重复升
    let escalated = []
    try {
      const dayKey = boundaryDay || new Date().toISOString().slice(0, 10)
      escalated = trackFailures(dir, results, dayKey)
    } catch (err) {
      escalated = []
    }

    // 跑完推一条一句话摘要到 master 微信（走 dsh-notify 已有通道；失败只记 push.log，不影响结论）
    let push = { ok: false, channel: '', reason: '没推', text: '', file: '' }
    if (notify !== false) {
      try {
        push = await pushSelfCheck({ dir, results, at })
      } catch (err) {
        push = { ok: false, channel: '', reason: err && err.message ? err.message : String(err), text: '', file: '' }
      }
    }

    // 2026-12-10 加（体检报告第 5 条）：连续 3 天失败的项升级后也推一条，别只写 escalations.md
    // ——写文件没人看，推一条 master 才真知道。
    if (escalated.length && notify !== false) {
      try {
        const line = escalated
          .map((e) => `${e.target} 连续 ${e.days.length} 天失败（${e.days.join('、')}）`)
          .join('；')
        await pushText(`自检升级：${line} —— 别每天再推同一项，先查根因。`, { dir })
      } catch (err) {
        try { appendLine(path.join(dir, 'push.log'), `[升级推送失败] ${err && err.message ? err.message : String(err)}`) } catch {}
      }
    }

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
      push,
      escalated,
    }
  } finally {
    busy = false
  }
}
