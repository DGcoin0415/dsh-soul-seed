// dsh-iterate · 迭代：把优化库、问题集、ISSUES 和联想对起来，出一份可改的候选包
//
// 干什么：
//   1. 读三本账（shared/优化库-鱼世界.md、shared/问题集-鱼世界.md 的自动回溯、插件 ISSUES.md）
//   2. 跟 任务.md / 改法记录.md / 本地 state.json 对账，去掉做过的
//   3. 按 P0→P3 排，出一个「候选改动包」到 im/out/候选改动/
//   4. **不动代码**（2026-12-04 master 定：改前先发看），改法照 shared/资料/改法记录.md
//
// 工具：iterate  action=status|scan|pack|list|done|skip|auto
// 命令行：node cli.mjs scan|pack|list|done <id>
import fs from 'node:fs'
import path from 'node:path'
import { collect, existingPacks, readState, writeState, OPT_FILE, PROBLEM_FILE, ISSUES_FILE } from './lib/sources.mjs'
import { writePacks } from './lib/pack.mjs'

export const name = 'dsh-iterate'

function fmtItem(it, i) {
  return `${i + 1}. [${it.priority}] ${it.what}\n   来源：${it.source} · 现状：${it.now || '—'}\n   可优化：${it.plan || '—'}`
}

function statusText() {
  const st = readState()
  const items = collect()
  const p0 = items.filter((x) => x.priority === 'P0').length
  const p1 = items.filter((x) => x.priority === 'P1').length
  const packs = existingPacks()
  return [
    '迭代 · 现状',
    `- 优化库：${fs.existsSync(OPT_FILE) ? '在' : '缺'}（${OPT_FILE}）`,
    `- 问题集回溯：${fs.existsSync(PROBLEM_FILE) ? '在' : '缺'}`,
    `- ISSUES：${fs.existsSync(ISSUES_FILE) ? '在' : '缺'}`,
    `- 待改条目：${items.length} 条（P0 ${p0} / P1 ${p1}）`,
    `- 已出候选包：${packs.length} 个（最近：${packs[0]?.name || '无'}）`,
    `- 已做/已跳过：${(st.done || []).length} / ${(st.skipped || []).length}`,
    '改法照 shared/资料/改法记录.md；改前先发 master 看。',
  ].join('\n')
}

function scanText(n = 5) {
  const items = collect()
  if (!items.length) return '迭代：三本账都对过一遍，没有待改的新条目（或都已经做过/跳过）。'
  return [`迭代 · 候选中 ${items.length} 条，前 ${Math.min(n, items.length)} 条：`, ...items.slice(0, n).map(fmtItem)].join('\n')
}

function mark(kind, id) {
  if (!id) return `迭代：${kind} 要带 id（先 scan 看 id）`
  const st = readState()
  const items = collect()
  const hit = items.find((x) => x.id === id || x.id.startsWith(id) || x.what.includes(id))
  if (!hit) return `迭代：没找到「${id}」，先 scan`
  const key = hit.what
  if (kind === 'done') st.done = Array.from(new Set([...(st.done || []), key]))
  else st.skipped = Array.from(new Set([...(st.skipped || []), key]))
  writeState(st)
  return `迭代：已记「${key}」为${kind === 'done' ? '已改' : '跳过'}；下次不会再推它。`
}

export function apply(ctx) {
  ctx.inject(['tools'], (c) => {
    const tools = c.get('tools')
    if (!tools) return
    c.effect(() =>
      tools.register({
        name: 'iterate',
        description:
          '【iterate·迭代】 三本账（优化库、问题集回溯、ISSUES）跟任务/改法记录对账，去重后按 P0→P3 出候选改动包到 im/out/候选改动/。只出包不改代码。action=status|scan|pack|list|done|skip（pack 支持 top=N）。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'scan', 'pack', 'list', 'done', 'skip'], description: '默认 status' },
            top: { type: 'number', description: 'pack 用：一次出几条，1-5，默认 1' },
            id: { type: 'string', description: 'done/skip 用：条目 id（scan 里看）或关键词' },
          },
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const action = args?.action || 'status'
          try {
            if (action === 'status') return { action, text: statusText() }
            if (action === 'scan') return { action, text: scanText(8) }
            if (action === 'list') {
              const packs = existingPacks()
              return {
                action,
                text: packs.length
                  ? ['迭代 · 已出候选包：', ...packs.map((p) => `- ${p.name}`)].join('\n')
                  : '迭代：还没出过候选包（action=pack 出第一个）。',
              }
            }
            if (action === 'done' || action === 'skip') return { action, text: mark(action, args?.id) }
            if (action === 'pack') {
              const items = collect()
              if (!items.length) return { action, text: '迭代：没有待改的新条目，先不动。' }
              const files = writePacks(items, Number(args?.top) || 1)
              return {
                action,
                files,
                text: ['迭代 · 出了候选包（先发 master 看，别照着自己改）：', ...files.map((f) => `- ${f}`)].join('\n'),
              }
            }
            return { action, text: `不认识的 action：${action}` }
          } catch (err) {
            return { action, ok: false, text: '迭代出错：' + (err && err.message ? err.message : err) }
          }
        },
      }),
    )
  })
}

// 给 cli.mjs 复用
export { collect, existingPacks, mark, scanText, statusText }
