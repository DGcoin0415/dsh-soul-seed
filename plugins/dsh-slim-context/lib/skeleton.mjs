// 代码骨架压缩（学 CCI 的 codeSkeleton）
// 2026-12-02 master 定：工具结果若是源码，裁的时候别硬截前 N 字——
// 保留 import/声明/签名 + 函数体里的报错行，把函数体换成「{ … }」，
// 这样留下的信息量比直接砍一半高得多。
//
// 只做行级判断 + 大括号计数，不引入解析器；拿不准就返回 null，调用方回退老逻辑。

const SOURCE_HINT = /(^|\n)\s*(#!|import\s|from\s+\S+\s+import\s|require\(|export\s|class\s|def\s|function\s|interface\s|type\s+\w+\s*=|enum\s|const\s+\w+\s*=|<script|package\s+\w+|func\s+\w+\()/m
// 函数体里只有这两类行值得留：报错行、嵌套函数/类签名
const ERROR_LINE = /(error|Error|ERROR|失败|错误|异常|throw|traceback|at\s+[\w.$]+\s*\(|panic|fatal|Exception)/
const NESTED_SIG = /^\s*(export\s+)?(async\s+)?(function|class|def|func)\b/

/** 像不像源码：不求精确，够用就行 */
export function looksLikeSource(text) {
  const t = String(text || '')
  if (t.length < 400) return false
  const lines = t.split('\n')
  if (lines.length < 12) return false
  let hits = 0
  for (const l of lines) if (SOURCE_HINT.test(l)) hits += 1
  return hits >= 3
}

/**
 * 把源码压成骨架。
 * @returns {{text:string, charsBefore:number, charsAfter:number, bodyLinesDropped:number}|null}
 *   null = 不值得（不像源码 / 压不下来 / 骨架比例太差）
 */
export function skeletonize(text, { minRatio = 0.7, maxKeptLines = 400 } = {}) {
  const src = String(text || '')
  if (!looksLikeSource(src)) return null

  const lines = src.split('\n')
  const kept = []
  let depth = 0
  let dropped = 0
  let bodyMarkAt = -1

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    const trimmed = line.trim()
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length

    // 模块层（depth 0）整行留；函数体里只留嵌套签名、报错行、注释
    const keep = depth === 0
      || NESTED_SIG.test(line)
      || trimmed === '}'
      || ERROR_LINE.test(line)
      || (depth > 0 && (trimmed.startsWith('//') || trimmed.startsWith('#')))

    if (keep) {
      kept.push(line)
    } else {
      dropped += 1
      if (kept[kept.length - 1] !== '  …') kept.push('  …')
    }

    depth += opens - closes
    if (depth < 0) depth = 0
  }

  // 连续省略号只留一个
  const compact = []
  for (const l of kept) {
    if (l === '  …' && compact[compact.length - 1] === '  …') continue
    compact.push(l)
  }
  let out = compact.join('\n')
  if (compact.length > maxKeptLines) out = compact.slice(0, maxKeptLines).join('\n') + '\n…'

  const before = src.length
  const after = out.length
  if (after <= 0 || after >= before * minRatio || after >= before) return null
  if (dropped < 5) return null
  return { text: out, charsBefore: before, charsAfter: after, bodyLinesDropped: dropped }
}
