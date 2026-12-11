// judge.mjs + taxonomy.mjs 自测（2026-12-08）
// 跑：node selftest-judge.mjs
import { judge, scoreCategory, explain, mineProps } from './judge.mjs'
import { INTERACTIONS, EDGE_KINDS, RELATION_KINDS, YUYU_KINDS, ALL, indexById } from './taxonomy.mjs'

const checks = []
const rec = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: detail == null ? '' : String(detail) })

// ① 基本判定：每类各挑一句该判对的
const cases = [
  ['他把鱼竿给了我', 'give'],
  ['我告诉他明天带竿', 'speech'],
  ['陪他去北堤钓鱼', 'together'],
  ['我讨厌他催我', 'attitude'],
  ['他是我同事', 'identity'],
  ['听他建议改了配置', 'influence'],
  ['约好周六见面', 'contract'],
  ['骂了他一顿', 'conflict'],
]
for (const [text, want] of cases) {
  const r = judge(text, INTERACTIONS)
  rec(`① ${want}：${text}`, r.winner === want, JSON.stringify({ winner: r.winner, scores: r.scores.slice(0, 2), ambiguous: r.ambiguous }))
}

// ② 排他：绝不可能的词要挡住
const neverCases = [
  ['替他做完了', 'give'], // 不该判成物转移
  ['一起说他坏话', 'speech'], // 一起说是 together，不是 speech
  ['抢着说了一句', 'conflict'], // 抢着说是 speech，不是 conflict
  ['想约他出去玩', 'contract'], // 只是想法，不是约定
]
for (const [text, notWant] of neverCases) {
  const r = judge(text, INTERACTIONS)
  rec(`② 不该判成 ${notWant}：${text}`, r.winner !== notWant, JSON.stringify({ winner: r.winner, killed: r.killed }))
}

// ③ 歧义：两边分差不多时不许硬猜
const amb = judge('他跟他', INTERACTIONS)
rec('③ 无实义不瞎判', !amb.ok || amb.ambiguous, JSON.stringify({ ok: amb.ok, winner: amb.winner, ambiguous: amb.ambiguous }))

// ④ 边类别：因果 / 顺序能分开
const e1 = judge('因为没重启所以注入还是旧的', EDGE_KINDS)
rec('④a 因果', e1.winner === 'cause-effect', JSON.stringify({ winner: e1.winner, scores: e1.scores.slice(0, 2) }))
const e2 = judge('先检查语法然后翻身', EDGE_KINDS)
rec('④b 顺序', e2.winner === 'sequence', JSON.stringify({ winner: e2.winner, scores: e2.scores.slice(0, 2) }))

// ⑤ 鱼世界类别
const y1 = judge('去北堤钓鱼，饵快没了', YUYU_KINDS)
rec('⑤ 鱼世界-钓鱼', y1.winner === 'yuyu-fish' || y1.winner === 'yuyu-move', JSON.stringify({ winner: y1.winner, scores: y1.scores.slice(0, 3) }))

// ⑥ 多标签：multi 类别可以共存
const multi = judge('他骂了我还抢走了东西', INTERACTIONS, { allowMulti: true })
rec('⑥ 多标签有输出', multi.ok && multi.candidates.length >= 1, JSON.stringify(multi.candidates))

// ⑦ 词表挖掘：只在一类出现的词能被挖出来（语料要够，5 句一条的样本统计不了）
const mined = mineProps(
  [
    {
      id: 'A',
      texts: [
        '车筐坏了', '给车插电', '车筐装不下', '骑着去送外卖', '车锁忘开',
        '电瓶没电了', '找车筐放东西', '骑电动车去北堤', '车筐里还有雨衣', '踏板松了',
      ],
    },
    {
      id: 'B',
      texts: [
        '刷卡进站', '等班次', '坐地铁换乘', '站台上车', '公交车来了',
        '刷卡扣费', '班次改了', '换乘要走路', '坐公交去上班', '站台人很多',
      ],
    },
  ],
  { minHits: 2, ratio: 0.2, limit: 12 },
)
const aWords = (mined.A || []).map((x) => x.word)
const bWords = (mined.B || []).map((x) => x.word)
rec('⑦a 挖出电动车独有词', aWords.some((w) => w.includes('车筐') || w.includes('插电') || w.includes('电瓶')), JSON.stringify(aWords.slice(0, 8)))
rec('⑦b 挖出公交独有词', bWords.some((w) => w.includes('班次') || w.includes('站台') || w.includes('刷卡') || w.includes('换乘')), JSON.stringify(bWords.slice(0, 8)))
rec('⑦c 不把共有词当独有', !aWords.includes('车') && !bWords.includes('车'), `A:${aWords.slice(0, 4)} B:${bWords.slice(0, 4)}`)

// ⑧ 词表索引可用
const idx = indexById(ALL)
rec('⑧ 词表按 id 索引', idx.size === ALL.length && idx.get('give')?.name === '物转移', `size=${idx.size}`)

// ⑨ explain 能给排查信息
const ex = explain('他骂了我还抢走了东西', INTERACTIONS)
rec('⑨ explain 有分数', ex.length === INTERACTIONS.length && ex.some((x) => x.score > 0), JSON.stringify(ex.filter((x) => x.score > 0).slice(0, 2)))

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
