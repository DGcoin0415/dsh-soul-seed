// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

// 结论文字：工具返回的一行一类，以及 last-report.md 的完整报告。
// 原则：每类一行结论 + 关键输出尾巴，不倒整段日志。
import fs from 'node:fs'
import { atomicWrite } from './atomic.mjs'
import { paths } from './config.mjs'

const fmtMs = (ms) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

export function statusMark(r) {
  if (r.ok) return '✓ 通过'
  if (r.status === 'timeout') return '✗ 超时'
  if (r.status === 'missing') return '✗ 缺脚本'
  if (r.status === 'error') return '✗ 启动失败'
  const code = r.code === null || r.code === undefined ? '—' : r.code
  return `✗ 有问题（退出码 ${code}${r.signal ? `，信号 ${r.signal}` : ''}）`
}

export function tailIndent(r, n = 4) {
  const lines = (r.tail || []).slice(-n)
  if (lines.length === 0) return ''
  return lines.map((l) => '  ' + l).join('\n')
}

/** 工具里返回的文字：一行一类。 */
export function summarize(results, { trigger, scope, elapsedMs, tailN = 4 }) {
  const ok = results.filter((r) => r.ok).length
  const bad = results.length - ok
  const head = `自检${trigger === '定时' ? '（定时）' : '（手动）'} ${scope}：${ok} 类通过，${bad} 类有问题 · ${fmtMs(elapsedMs)}`
  const rows = results.map((r) => {
    const tail = tailIndent(r, tailN)
    const err = r.error ? `  ${r.error}` : ''
    return `${statusMark(r)} ${r.target}（${r.desc}，${fmtMs(r.ms)}）${err}${tail ? '\n' + tail : ''}`
  })
  return [head, ...rows].join('\n')
}

/** 写 last-report.md（覆盖写）。返回写入的 Markdown。 */
export function writeReport(dir, { at, trigger, scope, results, elapsedMs }) {
  const p = paths(dir)
  const ok = results.filter((r) => r.ok).length
  const bad = results.length - ok
  const lines = [
    '# 自检报告',
    '',
    `- 时间：${at}`,
    `- 触发：${trigger}`,
    `- 范围：${scope}`,
    `- 结论：${ok} 类通过，${bad} 类有问题`,
    `- 合计耗时：${fmtMs(elapsedMs)}`,
    '',
    '| 类 | 结论 | 退出码 | 耗时 |',
    '| --- | --- | --- | --- |',
    ...results.map((r) => `| ${r.target}（${r.desc}） | ${statusMark(r)} | ${r.code ?? '—'} | ${fmtMs(r.ms)} |`),
    '',
    '## 关键输出',
    '',
  ]
  for (const r of results) {
    lines.push(`### ${r.target}（${statusMark(r)}）`, '')
    if (r.error) lines.push(`> ${r.error}`, '')
    const body = (r.tail || []).slice(-10)
    if (body.length === 0) {
      lines.push('（没有输出）', '')
    } else {
      lines.push('```text', ...body.map((l) => (l.length > 400 ? l.slice(0, 400) + '…' : l)), '```', '')
    }
  }
  lines.push(`> 逐类完整日志：${p.dir}\\run-<target>.log`, '')
  const md = lines.join('\n')
  atomicWrite(p.report, md)
  return md
}

/** 管道给定时任务/手动 run 共用的一行结论（推微信用）。 */
export function headline(results) {
  const bad = results.filter((r) => !r.ok).map((r) => r.target)
  if (bad.length === 0) return `自检四类全过：${results.map((r) => r.target).join('、')}`
  return `自检有问题：${bad.join('、')} 没过${results.length > bad.length ? `，${results.length - bad.length} 类通过` : ''}`
}

/** action=last：上次结果。 */
export function readLast(dir) {
  const p = paths(dir)
  const out = []
  if (fs.existsSync(p.report)) {
    const head = fs.readFileSync(p.report, 'utf8').split(/\r?\n/).slice(0, 8).filter((l) => l.trim() !== '')
    out.push('上次报告（last-report.md）：', ...head)
  } else {
    out.push('上次报告（last-report.md）：还没有，跑一次 selfcheck run 就有了。')
  }
  try {
    const lines = fs.readFileSync(p.history, 'utf8').split(/\r?\n/).filter(Boolean)
    if (lines.length > 0) {
      const last = JSON.parse(lines[lines.length - 1])
      out.push(
        '',
        `最近一条历史：${last.at} · ${last.trigger} · ${last.ok ? '全过' : '有问题'}` +
          ` · 过：${(last.passed || []).join('、') || '无'}` +
          ` · 没过：${(last.failed || []).join('、') || '无'}`,
        `历史共 ${lines.length} 条（history.jsonl）`,
      )
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-selfcheck/lib/report.mjs", e) }
  return out.join('\n')
}
