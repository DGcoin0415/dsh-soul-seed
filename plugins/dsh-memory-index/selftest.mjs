// dsh-memory-index 自检：临时目录造 3 个 md，验同义扩词 / 即时入库 / 词表损坏不抛 / 因果线。
// 运行：& 'C:\Program Files\nodejs\node.exe' selftest.mjs
// 全程只碰临时目录，不碰真实 shared/。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-index-test-'))
const ws = path.join(tmp, 'ws')
const shared = path.join(ws, 'shared')
const tagsFile = path.join(tmp, 'memory-index', 'tags.json')
const causalFile = path.join(tmp, 'memory-index', 'causal.jsonl')
const clustersFile = path.join(tmp, 'memory-index', 'clusters.jsonl')
const containersFile = path.join(tmp, 'memory-index', 'containers.jsonl')

const checks = []
function record(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail == null ? '' : String(detail) })
}
function show(value) {
  try {
    const s = JSON.stringify(value)
    return s.length > 240 ? `${s.slice(0, 240)}…` : s
  } catch {
    return String(value)
  }
}

let mod = null
try {
  fs.mkdirSync(shared, { recursive: true })
  // 3 个 md：两个写「清理」，一个写「午休」，都是 UTF-8 中文。
  fs.writeFileSync(path.join(shared, '运维.md'), '# 运维\n今天把缓存清理干净，腾出空间。\n', 'utf8')
  fs.writeFileSync(path.join(shared, '任务.md'), '# 任务\n记得给服务器做一次清理。\n', 'utf8')
  fs.writeFileSync(path.join(shared, '杂记.md'), '# 杂记\n午休的时候眯一会，下午有精神。\n', 'utf8')

  // 必须在调用前设，插件按调用时解析路径。
  process.env.DSH_WORKSPACE = ws
  process.env.DSH_MEMORY_INDEX_TAGS = tagsFile
  process.env.DSH_MEMORY_INDEX_CAUSAL = causalFile
  process.env.DSH_MEMORY_INDEX_CLUSTERS = clustersFile
  process.env.DSH_MEMORY_INDEX_CONTAINERS = containersFile
  process.env.DSH_MEMORY_INDEX_ROOT = shared

  mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)

  // ① 同义词扩展：问「清盘」要能找到写「清理」的那段。
  const r1 = mod.memorySearch({ query: '清盘', limit: 8 })
  const hit1 = r1.ok && Array.isArray(r1.results) && r1.results.some((r) => String(r.text || '').includes('清理'))
  record('① 同义词扩展命中（清盘→清理）', hit1, show({ expanded: r1 && r1.expanded, count: r1 && r1.count }))
  record('①b 返回字段齐全', r1.ok && r1.results.every((r) => 'file' in r && 'line' in r && 'text' in r && typeof r.score === 'number'), show(r1.results && r1.results[0]))

  // ② memory_tag 新增后立刻能搜到（问「小憩」找到写「午休」的段落）。
  const t2 = mod.memoryTag({ name: '午休', synonyms: '小憩，眯一会', note: '自测新增' })
  const r2 = mod.memorySearch({ query: '小憩' })
  const hit2 = t2.ok && r2.ok && r2.results.some((r) => String(r.text || '').includes('午休'))
  record('② memory_tag 新增后立即可搜', hit2, show({ tag: t2, count: r2 && r2.count, expanded: r2 && r2.expanded }))

  // ③ 因果线：3 条边串成「平台压缩 → 剔除归档 → 关工具组」，方向不能乱。
  const e1 = mod.memoryEdge({ cause: '上下文涨得太快', effect: '平台压缩', tags: '省钱,压缩', source: '任务.md#L37' })
  const e2 = mod.memoryEdge({ cause: '平台压缩', effect: '剔除归档', tags: '省钱,压缩', source: '任务.md#L38' })
  const e3 = mod.memoryEdge({ cause: '剔除归档', effect: '关掉暂不用的工具组', tags: '省钱,工具组', source: '任务.md#L39' })
  const c3 = mod.memoryChain({ query: '省钱' })
  const idx = (s) => (c3.chain || []).findIndex((x) => String(x.cause) === s || String(x.effect) === s)
  const ordered = c3.ok && c3.count >= 3 && idx('上下文涨得太快') >= 0 && idx('平台压缩') >= idx('上下文涨得太快') && idx('剔除归档') >= idx('平台压缩')
  record('③ 因果线按顺序串出省钱三方案', [e1, e2, e3].every((x) => x.ok) && e1.edges === 1 && e2.edges === 2 && e3.edges === 3 && ordered, show({ edges: [e1.edges, e2.edges, e3.edges], count: c3.count }))
  record('③b 边字段齐全（因/果/标签/来源/时间）', c3.ok && c3.chain.every((x) => 'cause' in x && 'effect' in x && Array.isArray(x.tags) && 'source' in x && 'at' in x), show(c3.chain && c3.chain[0]))

  // ④ 同义词：问「折叠」要能借词表扩到「压缩」，命中那两条边。
  const c4 = mod.memoryChain({ query: '折叠' })
  const synHit = c4.ok && c4.expanded.includes('压缩') && (c4.chain || []).some((x) => String(x.effect) === '剔除归档')
  record('④ 同义词扩词命中（折叠→压缩）', synHit, show({ expanded: c4 && c4.expanded, count: c4 && c4.count }))

  // ⑤ 另一个主题：问「重启」借词表扩到「翻身」，同样按因果顺序串出来。
  const e5 = mod.memoryEdge({ cause: 'DSH 卡住', effect: '跑翻身脚本', tags: '翻身', source: '任务.md#L60' })
  const e6 = mod.memoryEdge({ cause: '跑翻身脚本', effect: '会话重连', tags: '翻身', source: '任务.md#L61' })
  const c5 = mod.memoryChain({ query: '重启' })
  const posFan = (c5.chain || []).findIndex((x) => String(x.effect) === '跑翻身脚本')
  const posRe = (c5.chain || []).findIndex((x) => String(x.effect) === '会话重连')
  record('⑤ 另一主题（翻身）同法可拎', e5.ok && e6.ok && c5.ok && c5.expanded.includes('翻身') && posFan >= 0 && posRe > posFan, show({ expanded: c5 && c5.expanded, count: c5 && c5.count }))

  // ⑤b 多对多：一个因出多个果、多个因共同导致一个果。
  const m1 = mod.memoryEdge({ cause: '模型调用太多', effect: '费用告警', tags: '省钱' })
  const m2 = mod.memoryEdge({ cause: '费用告警', effect: '关工具组', tags: '省钱' })
  const m3 = mod.memoryEdge({ cause: '费用告警', effect: '剔除归档', tags: '省钱' })
  const m4 = mod.memoryEdge({ cause: '上下文太长', effect: '费用告警', tags: '省钱' })
  const cm = mod.memoryChain({ query: '费用告警', depth: 3 })
  const fanOut = (cm.chain || []).filter((x) => String(x.cause) === '费用告警').length
  const fanIn = (cm.chain || []).filter((x) => String(x.effect) === '费用告警').length
  record('⑤b 多对多（一因多果 / 多因一果）', m1.ok && m2.ok && m3.ok && m4.ok && fanOut >= 2 && fanIn >= 2, show({ fanOut, fanIn }))

  // ⑤c 有因有果、不许成环：闭环/自环/空因四类写入都要拒。
  const cyc = mod.memoryEdge({ cause: '关工具组', effect: '模型调用太多', tags: '省钱' })
  const selfLoop = mod.memoryEdge({ cause: '自己', effect: '自己' })
  const emptyCause = mod.memoryEdge({ cause: '  ', effect: '后果' })
  const emptyEffect = mod.memoryEdge({ cause: '前因', effect: '' })
  record('⑤c 成环 / 自环 / 空因 / 空果一律拒', cyc.ok === false && selfLoop.ok === false && emptyCause.ok === false && emptyEffect.ok === false, show({ cyc, selfLoop }))

  // ⑤d 词团库：同名合并（词取并集），首次自动从词表建团。
  const cl1 = mod.memoryCluster({ name: '省钱方案', terms: '省钱,压缩,归档', note: '费用高时按层压', link: '省钱' })
  const cl2 = mod.memoryCluster({ name: '省钱方案', terms: '关工具组' })
  const mergedTerms = (cl2.cluster && cl2.cluster.terms) || []
  record('⑤d 词团库建团 / 同名合并', cl1.ok && cl2.ok && cl1.created === true && cl2.created === false && mergedTerms.length >= 4 && cl1.seeded >= 1, show({ created: [cl1.created, cl2.created], terms: mergedTerms.length, seeded: cl1.seeded }))

  // ⑤e 联想总入口：词团 + 因果线 + 相似句一次给全。
  const rel1 = mod.memoryRelated({ query: '省钱', limit: 3 })
  const rel2 = mod.memoryRelated({ query: '清理服务器', limit: 3 })
  const simHit = (rel2.similarSentences || []).some((x) => String(x.text || '').includes('清理'))
  record('⑤e 联想入口（词团 + 因果线 + 相似句）', rel1.ok && rel1.clusters.length >= 1 && rel1.chain.length > 0 && rel2.ok && rel2.similarSentences.length >= 0 && simHit, show({ clusters: rel1.clusters && rel1.clusters.length, chain: rel1.chain && rel1.chain.length, sim: rel2.similarSentences && rel2.similarSentences.length, simHit }))

  // ⑤f 容器索引：造一个假容器，按名字读回来要能拿到 summary 和 children；文件不存在返回空不抛。
  const fakeContainer = { id: 'test-container', name: '测试容器', kind: 'test', path: 'shared/测试', summary: '放自测用的假容器', children: ['甲.md', '乙'], updated: '2026-11-30' }
  fs.writeFileSync(containersFile, JSON.stringify(fakeContainer) + '\n', 'utf8')
  const ctn1 = mod.memoryContainer({ name: '测试容器' })
  const ctn2 = mod.memoryContainers({ kind: 'test' })
  fs.unlinkSync(containersFile)
  let ctn3 = null
  let ctnThrew = null
  try { ctn3 = mod.memoryContainer({ name: '测试容器' }) } catch (err) { ctnThrew = err }
  const ctnOk = ctn1.found === true && ctn1.summary === fakeContainer.summary && Array.isArray(ctn1.children) && ctn1.children.length === 2 && ctn2.total === 1 && !ctnThrew && ctn3 && ctn3.found === false
  record('⑤f 容器索引（假容器读回 summary + children，缺文件不抛）', ctnOk, show({ ctn1, total: ctn2 && ctn2.total, missing: ctn3, threw: ctnThrew && String(ctnThrew.message || ctnThrew) }))

  // ⑥ 空查询 + 坏文件不抛：坏行跳过，好行照用。
  const c6empty = mod.memoryChain({})
  fs.writeFileSync(causalFile, '{ 坏行不是 json\n{"cause":"只有因"}\n{"effect":"只有果"}\n{"cause":"有因","effect":"有果","tags":["省钱"]}\n', 'utf8')
  let threw = null
  let c6 = null
  try {
    c6 = mod.memoryChain({ query: '省钱' })
  } catch (err) {
    threw = err
  }
  record('⑥ 空 query / 坏文件不抛', c6empty.ok === false && !threw && c6 && c6.ok === true && c6.bad === 3 && c6.count === 1, show({ emptyOk: c6empty.ok, threw: threw && String(threw.message || threw), bad: c6 && c6.bad, count: c6 && c6.count }))

  // ⑦ 残缺数据不崩：缺 effect 被拒，缺 cause 的行跳过，仍可继续追加。
  const e7bad = mod.memoryEdge({ cause: '只有因' })
  const c7 = mod.memoryChain({ query: '不崩' })
  const e7 = mod.memoryEdge({ cause: '残缺后追加', effect: '不崩' })
  record('⑦ 残缺数据不崩', e7bad.ok === false && typeof e7bad.error === 'string' && c7.ok === true && e7.ok === true && e7.edges === 2, show({ bad: e7bad, edges: e7 && e7.edges }))

  // ⑧ 词表坏了：查询和入库都不能抛。
  fs.writeFileSync(tagsFile, '{ 这不是合法 json 坏掉了', 'utf8')
  threw = null
  let r3 = null
  let t3 = null
  try {
    r3 = mod.memorySearch({ query: '清盘' })
    t3 = mod.memoryTag({ name: '坏词表测试', synonyms: '破词表,损坏词表' })
  } catch (err) {
    threw = err
  }
  record('⑧ 词表坏了不抛', !threw && r3 && r3.ok === true && t3 && t3.ok === true, show({ threw: threw && String(threw.message || threw), searchOk: r3 && r3.ok, tagOk: t3 && t3.ok }))

  // ⑨ 空 query / 越界 limit 也不崩。
  const r4 = mod.memorySearch({})
  record('⑨ 空 query 返回 ok:false 不抛', r4.ok === false && typeof r4.error === 'string', show(r4))

  // ⑩ health 三件事：组数、检索可用、上次查询耗时。
  const h = mod.health()
  record('⑩ health 报告组数/可用/耗时', h.ok === true && h.groups >= 10 && h.searchAvailable === true && typeof h.lastQueryMs === 'number', show(h))
  record('⑩b selfCheck 是 health 别名', mod.selfCheck === mod.health, '')

  // ⑪ 分层 tierOf（2026-12-05 HSFG 三分）：纯函数，不碰文件。
  const tierOk =
    typeof mod.tierOf === 'function' &&
    mod.tierOf('shared/任务.md') === 'goal' &&
    mod.tierOf('plugins/dsh-x/index.js') === 'code' &&
    mod.tierOf('shared/资料/说话规矩.md') === 'fact'
  record('⑪ tierOf 分 goal/fact/code', tierOk, show({ fn: typeof mod.tierOf }))

  // ⑫ 新模块都能加载、导出都在（不真跑，只查接线）。
  const lib = async (f) => import(pathToFileURL(path.join(HERE, 'lib', f)).href)
  const assoc = await lib('assoc.mjs')
  const edges = await lib('edges.mjs')
  const sleep = await lib('sleep-consolidate.mjs')
  const evalMod = await lib('memory-eval.mjs')
  const night = await lib('night-job.mjs')
  const causal = await lib('causal-extract.mjs')
  record(
    '⑫ 新模块导出齐全',
    typeof assoc.assocFromLines === 'function' &&
      typeof assoc.buildAssociations === 'function' &&
      typeof assoc.findAssociations === 'function' &&
      typeof edges.listEdges === 'function' &&
      typeof edges.edgeStats === 'function' &&
      typeof sleep.sleepConsolidate === 'function' &&
      typeof sleep.readSleepReport === 'function' &&
      typeof evalMod.runMemoryEval === 'function' &&
      typeof night.runNightJob === 'function' &&
      typeof night.nightJobDoneToday === 'function' &&
      typeof causal.extractCausal === 'function',
    'lib 模块导出检查'
  )

  // ⑬ assocFromLines：纯字符串统计，给两句带 query 的文本。
  const aLines = assoc.assocFromLines(['马桶这个牌子是潜水艇，价格一千四', '坐便器安装费150元'], '马桶')
  record(
    '⑬ assocFromLines 抽得出关联词',
    aLines && aLines.query === '马桶' && Array.isArray(aLines.related) && aLines.related.length >= 1,
    show(aLines)
  )

  // ⑭ 关联边空库也要能返回结构（不抛）。
  const aStatus = assoc.assocStatus()
  record('⑭ assocStatus 不抛', aStatus && typeof aStatus.edges === 'number', show(aStatus))
} catch (err) {
  record('自检主流程', false, String((err && err.stack) || err))
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch { /* 临时目录删不掉不算失败 */ }
}

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  —  ${c.detail}` : ''}`)
}
console.log('')
if (failed || !checks.length) {
  console.log(`FAILED  ${failed}/${checks.length} 条没过`)
  process.exit(1)
}
console.log(`OK  ${checks.length}/${checks.length} 条全过`)
