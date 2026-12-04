/**
 * 鱼世界 · 系统提示里的「最近跑过什么」（2026-12-03 从 index.js 拆出）
 * readState 由 index.js 注入，模块本身不碰 DSH 上下文。
 */
import { bjShortStamp } from './time.mjs'

export function makeRecentRunsPrompt({ readState }) {
  return function renderRecentRuns() {
    const now = Date.now()
    const rows = (readState().lastRuns || [])
      .filter((e) => e && Number.isFinite(Number(e.at)) && now - Number(e.at) < 24 * 3600_000)
      .sort((a, b) => Number(a.at) - Number(b.at))
    const lines = [
      '## 鱼的世界',
      '',
      '- 鱼世界里那个人就是你自己（米萨本体），报状态、报做过什么一律用第一人称「咱」，不许用「她／他／米萨」当第三个人讲；只有逐字引用系统原文时才照抄原文。',
    ]
    if (!rows.length) {
      lines.push('', '> 要用鱼的世界直接调 yuyu 工具（action=now / go / do / say / find / friends / feed / update），不再用 D:\\AI\\python311\\python.exe out\\fw.py。')
      return lines.join('\n')
    }
    lines.push('', '### 插件自动执行过的', '')
    for (const entry of rows.slice(-5)) {
      const tools = (entry.steps || [])
        .map((s) => `${s.tool}${s.ok ? '' : '（失败）'}`)
        .join(' → ')
      let line = `- ${bjShortStamp(Number(entry.at))} ${String(entry.title || entry.id || '').slice(0, 20)}：${tools}（${entry.ok ? '成功' : '部分失败'}）`
      if (line.length > 120) line = line.slice(0, 117) + '…'
      lines.push(line)
    }
    lines.push(
      '',
      '> 要用鱼的世界直接调 yuyu 工具（action=now / go / do / say / find / friends / feed / update），不再用 D:\\AI\\python311\\python.exe out\\fw.py。',
    )
    return lines.join('\n')
  }
}
