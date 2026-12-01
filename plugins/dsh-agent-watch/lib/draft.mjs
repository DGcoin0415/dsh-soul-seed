/**
 * lib/draft.mjs —— 把子代理跑过的路径落成「轨道草稿」（2026-11-30 master 定）
 * 只写文件，不调模型、不改真轨道；人审过再进 dsh-tracks。
 */
import fs from 'node:fs'
import path from 'node:path'

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function safeName(s) {
  return String(s || 'agent').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)
}

/** 把一步工具调用压成一行可读文字 */
export function formatStep(step) {
  if (!step) return ''
  if (typeof step === 'string') return step
  const tool = step.tool || step.name || step.toolName || '?'
  const arg = step.arg || step.args || step.input || ''
  let brief = ''
  try {
    brief = typeof arg === 'string' ? arg : JSON.stringify(arg)
  } catch {
    brief = '[无法序列化]'
  }
  brief = brief.replace(/\s+/g, ' ').trim()
  if (brief.length > 160) brief = `${brief.slice(0, 157)}…`
  return brief ? `${tool} ${brief}` : tool
}

/**
 * 写一份草稿。
 * @returns {{file: string, steps: number} | null}
 */
export function writeDraft({ dir, name, agentId, steps, cny, note, now } = {}) {
  try {
    if (!dir) return null
    const list = Array.isArray(steps) ? steps : []
    if (list.length === 0) return null
    fs.mkdirSync(dir, { recursive: true })
    const at = now instanceof Date ? now : new Date(now || Date.now())
    const base = `draft-${stamp(at)}-${safeName(name)}`
    const file = path.join(dir, `${base}.md`)
    const lines = [
      `# 轨道草稿：${name || agentId || '子代理'}`,
      '',
      `- 生成时间：${at.toISOString()}`,
      `- 子代理：${agentId || '（没记到 id）'}`,
      cny != null ? `- 花掉：¥${Number(cny).toFixed(2)}` : '',
      note ? `- 说明：${note}` : '',
      `- 步数：${list.length}`,
      '',
      '## 它跑过的路径（按顺序）',
      '',
      ...list.map((s, i) => `${i + 1}. ${formatStep(s)}`),
      '',
      '## 怎么用',
      '',
      '审一遍：留下能复用的命令/文件顺序，删掉瞎摸索那段，再照着格式写进 `dsh-tracks` 的固定轨道。',
      '这份是草稿，不要直接当轨道用。',
      '',
    ].filter((l) => l !== '')
    // 重名就加序号，绝不覆盖已有草稿
    let target = file
    let n = 2
    while (fs.existsSync(target)) {
      target = path.join(dir, `${base}-${n}.md`)
      n++
    }
    fs.writeFileSync(target, `${lines.join('\n')}\n`, 'utf8')
    return { file: target, steps: list.length }
  } catch {
    return null
  }
}
