// 入口压缩（重做版，2026-12-04）：不挂 tools/post-execute 事件钩子——上一版挂上去之后
// 整个工具层报 "Cannot read properties of undefined (reading 'kind')"，全部工具不可用。
// 这一版改成「每轮开头，把最近进上下文的大工具输出压一次」，走和裁剪同一条 surface 替换通道；
// 压过的文本变短、带取回提示，下一轮自然低于阈值不再重复压。
import { compressText, spillOriginal, noticeText, DEFAULTS } from './intake-trim.mjs'
import { classify } from './plan.mjs'

const DEFAULTS_INPLACE = {
  ...DEFAULTS,
  freshWindow: 12,     // 看最近 12 条工具结果
  maxPerTick: 3,       // 每轮最多压 3 条
  minBytes: 4000,      // 只管大的：4000 字节以下不压（小工具输出压了不划算）
  bigFirst: true,      // 大的优先：按字数从大到小挑
}

function firstTextBlock(message) {
  const content = message && message.content
  if (!Array.isArray(content)) return null
  for (let i = 0; i < content.length; i += 1) {
    const block = content[i]
    if (block && typeof block === 'object' && typeof block.text === 'string' && block.text.length > 0) {
      return { index: i, text: block.text, block }
    }
  }
  return null
}

function cloneWithText(message, index, text) {
  const content = message.content.map((block, i) => (i === index ? { ...block, text } : block))
  return { ...message, content }
}

/**
 * 每轮跑一次：压最近的大工具输出。返回 { done, savedChars, skipped }
 * 任何异常都只记日志，不抛——这一层不能影响主流程。
 */
export function inPlaceIntake(session, entries, cfg, ctx) {
  const opts = { ...DEFAULTS_INPLACE, ...(cfg.intake || {}) }
  const out = { done: 0, savedChars: 0, skipped: 0 }
  try {
    const toolIdx = []
    for (let i = 0; i < entries.length; i += 1) {
      try { if (classify(entries[i].message) === 'tool') toolIdx.push(i) } catch { /* 单条判不了就跳过 */ }
    }
    if (toolIdx.length === 0) return out
    const recent = toolIdx.slice(-Math.max(1, opts.freshWindow))
    // 兼顾「压得多」和「命中率掉得少」：
    //   改一条历史，从它往后整段缓存都要重算——越靠后改，作废的越少。
    //   所以按「预计省下 - 后面还有多少字 × 权重」打分，靠后的大块优先。
    const tailCost = (from) => {
      let sum = 0
      for (let i = from + 1; i < entries.length; i += 1) {
        const b = entries[i]?.message?.content
        if (Array.isArray(b)) for (const x of b) if (x && typeof x.text === 'string') sum += x.text.length
      }
      return sum
    }
    const scored = recent.map((idx) => {
      const got = firstTextBlock(entries[idx]?.message)
      const size = got ? got.text.length : 0
      const est = Math.round(size * 0.5)
      return { idx, size, score: est - tailCost(idx) * 0.2 }
    }).filter((x) => x.size >= opts.minBytes)
    scored.sort((a, b) => b.score - a.score)

    for (let k = 0; k < scored.length && out.done < opts.maxPerTick; k += 1) {
      const entry = entries[scored[k].idx]
      if (!entry || !entry.message || !entry.event) continue
      const got = firstTextBlock(entry.message)
      if (!got || got.text.length < opts.minBytes) continue
      // 已经压过的不重复压：带取回提示的段落直接跳
      if (got.text.includes('原文已取回') || got.text.includes('取回')) { out.skipped += 1; continue }

      let res
      try { res = compressText(got.text, opts) } catch { continue }
      if (!res || !res.used) { out.skipped += 1; continue }

      let spill = null
      try { spill = spillOriginal(cfg.archiveDir || '.', 'tool', got.text) } catch { spill = null }
      if (!spill) { out.skipped += 1; continue }

      const replacement = `${noticeText(res, spill, got.text)}\n\n${res.text}`
      try {
        session.append('tool/result', { ...entry.event.data, message: cloneWithText(entry.message, got.index, replacement) }, {
          surfaceOp: { op: 'replace', startSeq: entry.seq, endSeq: entry.seq },
          sourceEventSeqs: [entry.seq],
        })
        out.done += 1
        out.savedChars += Math.max(0, res.before - res.after)
      } catch (error) {
        ctx?.logger?.warn?.(`[slim-context] 入口压缩写入失败 [${entry.seq}]：${error?.message ?? error}`)
        break
      }
    }
  } catch (error) {
    ctx?.logger?.warn?.(`[slim-context] 入口压缩出错：${error?.message ?? error}`)
  }
  return out
}
