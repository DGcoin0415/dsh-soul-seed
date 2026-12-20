// ask-guard：按问句类型返回该先做什么（2026-12-13 master 定）
// 纯函数，不依赖任何运行时 API，先测通再接 hook。
// 类型：plan（问方案）/ root（问根因）/ fact（问事实）/ null（不接管）

const RULES = [
  // 事实：最具体，先判（"改了吗"里也有"改"字，不能被方案规则抢走）
  { kind: 'fact', re: /(改了吗|改没改|有没有|完成没|完成了没|做了吗|弄了吗|弄完没|生效了没|查了吗|查到没|接上了吗|装上了吗)/ },
  // 根因
  { kind: 'root', re: /(为什么|为啥|什么问题|什么造成的|哪出问题|卡在哪|病根|根源|什么导致|怎么会)/ },
  // 方案
  { kind: 'plan', re: /(怎么改|怎么弄|怎么办|咋办|怎么做|方案|哪种做法|怎么处理|如何改|如何弄)/ },
]

export function classifyAsk(text) {
  const t = String(text || '').trim()
  if (!t) return null
  for (const r of RULES) if (r.re.test(t)) return r.kind
  return null
}

// 每种类型该注入的那句话（一个字都不许含糊）
export const HINTS = {
  plan: '本轮问方案：先列 ≥3 个候选，写清淘汰谁、为什么；只报第一个答案算没答完。',
  root: '本轮问根因：先跑一条查证命令（扫全片/翻日志/读文件）再开口，不许先讲道理。',
  fact: '本轮问事实：先查文件或日志拿到证据，再下结论；没查就说没查。',
}

export function hintFor(text) {
  const k = classifyAsk(text)
  return k ? HINTS[k] : null
}
