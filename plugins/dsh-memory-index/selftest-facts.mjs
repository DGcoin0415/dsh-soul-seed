// 事实槽位 + 精排/弃答 自测（2026-12-08）
// 跑：node selftest-facts.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.DSH_MEMORY_INDEX = (process.env.DSH_MEMORY_INDEX || '') + ''

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-facts-test-'))
process.env.DSH_MEMORY_INDEX = path.join(tmp, 'memory-index')
const { factCandidates, upsertFact, currentFacts, allFacts, factStats, annotateHits } = await import('./lib/fact-slots.mjs')
const { heuristicScore, rerank, denyGuard } = await import('./lib/rerank.mjs')
const checks = []
const rec = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: detail == null ? '' : String(detail) })

try {
  // ① 抽取：手机号 / 邮箱 / 住址 / 称呼 / 模型 / 端口
  const c1 = factCandidates('我的手机号是 13812345678，有事打我电话')
  rec('①a 抽手机号', c1.some((c) => c.slot === '手机号' && c.value === '13812345678'), JSON.stringify(c1))
  const c2 = factCandidates('邮箱 abc@qq.com 常用')
  rec('①b 抽邮箱', c2.some((c) => c.slot === '邮箱' && c.value === 'abc@qq.com'), JSON.stringify(c2))
  const c3 = factCandidates('我住在 南昌市红谷滩区')
  rec('①c 抽住址', c3.some((c) => c.slot === '住址' && c.value.includes('南昌')), JSON.stringify(c3))
  const c4 = factCandidates('以后叫他 老王')
  rec('①d 抽称呼', c4.some((c) => c.slot === '称呼' && c.value === '老王'), JSON.stringify(c4))
  const c5 = factCandidates('模型改成 deepseek-v4.1-flash')
  rec('①e 抽模型', c5.some((c) => c.slot === '模型' && c.value.includes('deepseek')), JSON.stringify(c5))
  const c6 = factCandidates('端口 11434 是 ollama')
  rec('①f 抽端口', c6.some((c) => c.slot === '端口' && c.value === '11434'), JSON.stringify(c6))
  rec('①g 无关句不瞎抽', factCandidates('今天天气不错，出去走走').length === 0, JSON.stringify(factCandidates('今天天气不错，出去走走')))

  // ② 槽位更新：旧值 superseded、只回当前值
  const a = upsertFact({ who: 'master', slot: '住址', value: '南昌市红谷滩区' })
  rec('②a 首次写入 add', a.action === 'add', JSON.stringify(a))
  const b = upsertFact({ who: 'master', slot: '住址', value: '南昌市红谷滩区' })
  rec('②b 同值 NOOP', b.action === 'noop', JSON.stringify(b))
  const c = upsertFact({ who: 'master', slot: '住址', value: '南昌市西湖区' })
  rec('②c 换值 supersede', c.action === 'supersede', JSON.stringify(c))
  const live = currentFacts({ who: 'master', slot: '住址' })
  rec('②d current 只回新值', live.length === 1 && live[0].value === '南昌市西湖区', JSON.stringify(live))
  const hist = allFacts({ who: 'master', slot: '住址' })
  rec('②e history 有两条', hist.length === 2, JSON.stringify(hist.map((h) => h.value)))
  rec('②f 旧值有 supersededBy', hist.some((h) => h.value === '南昌市红谷滩区' && h.supersededBy), JSON.stringify(hist))
  const st = factStats()
  rec('②g stats 分得清 live/superseded', st.live === 1 && st.superseded === 1, JSON.stringify(st))

  // ③ 命中打标：命中文本含旧值 → 标 superseded 并给当前值
  annotateHits([]) // 确保文件可读
  const marked = annotateHits([{ text: '我之前住在南昌市红谷滩区那边', file: 'x.md', line: 1 }])
  rec('③a 旧值命中被打标', marked[0].status === 'superseded', JSON.stringify(marked[0]))
  rec('③b 打标给当前值', String(marked[0].currentValue || '').includes('西湖'), JSON.stringify(marked[0].currentValue))
  const notMarked = annotateHits([{ text: '今天天气不错', file: 'y.md', line: 2 }])
  rec('③c 无关不入标', !notMarked[0].status, JSON.stringify(notMarked[0]))

  // ④ 精排启发式：相关句分高于无关句
  const hi = heuristicScore('住址 搬家', '我上周搬到了南昌市西湖区')
  const lo = heuristicScore('住址 搬家', '今天天气不错出去走走')
  rec('④a 相关 > 无关', hi > lo, `hi=${hi.toFixed(3)} lo=${lo.toFixed(3)}`)
  rec('④b 分数在 0..1', hi >= 0 && hi <= 1 && lo >= 0 && lo <= 1, `${hi} ${lo}`)
  const r1 = await rerank('我的手机号', [{ text: '手机号是 13812345678' }, { text: '今天吃了面' }], { useOllama: false })
  rec('④c rerank 排对了', r1[0].text.includes('手机号'), JSON.stringify(r1.map((x) => x.text)))
  rec('④d rerank 标了来源', r1[0].rerankSource === 'heuristic', r1[0].rerankSource)

  // ⑤ 弃答：空 → 不可答；强命中 → 可答；弱 → 不可答
  const g0 = denyGuard([])
  rec('⑤a 空候选不可答', g0.answerable === false, JSON.stringify(g0))
  const g1 = denyGuard([{ rerank: 0.9 }, { rerank: 0.8 }])
  rec('⑤b 强命中可答', g1.answerable === true, JSON.stringify(g1))
  const g2 = denyGuard([{ rerank: 0.1 }, { rerank: 0.05 }])
  rec('⑤c 弱证据不可答', g2.answerable === false, JSON.stringify(g2))
  const g3 = denyGuard([{ rerank: 0.3 }])
  rec('⑤d 单条中等不可答', g3.answerable === false, JSON.stringify(g3))
} catch (e) {
  rec('主流程', false, String((e && e.stack) || e))
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch {}
}

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `   — ${c.detail}` : ''}`)
}
console.log('')
if (failed || !checks.length) {
  console.log(`FAILED  ${failed}/${checks.length} 条没过`)
  process.exit(1)
}
console.log(`OK  ${checks.length}/${checks.length} 条全过`)
