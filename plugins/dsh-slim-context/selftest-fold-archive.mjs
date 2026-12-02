/**
 * selftest-fold-archive.mjs —— 对话轮次折叠归档自测（不碰真实 shared/、不联网、不调模型）
 *
 * 跑法：node selftest-fold-archive.mjs
 * 覆盖：
 *   1. 选择规则：只折老的，最近 keepRecentRounds 轮 + 最后一条 user 不动
 *   2. 卡片：短、带归档路径和关键结论、不含流水账原文
 *   3. 归档文档：8 块齐全（含 结论/关键细节/未完成项），流水账只写「仅存原文」
 *   4. 全量原文文件：一条不丢、UTF-8 无 BOM、原子写
 *   5. 折叠节点：摘要/关键词/原文路径
 *   6. 规则式输出与「按 FILTER-RULES 手动模拟的模型输出」四块结构一致（都是 8 块）
 *   7. safe-append 最小复现：pre-step 排队 → step/start 补写 → 队列清零
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {
  FOLD_ROUNDS_DEFAULTS, BLOCK_TITLES, normalizeFoldRounds, planFoldRounds,
  renderArchiveDoc, renderCard, renderRawDoc, writeFoldArchive, buildFoldNodeText,
  buildRounds, buildRoundBlocks, isChitchat, pickKeySentences, collectConclusions,
  healthFoldRounds, installFoldRounds,
} from './lib/fold-rounds.mjs'
import { installSafeAppend } from './lib/safe-append.mjs'

const results = []
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); console.log(`  ok  ${name}`) }
  catch (e) { results.push({ name, ok: false, error: e }); console.log(`FAIL  ${name}\n      ${e?.message ?? e}`) }
}
async function testAsync(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok  ${name}`) }
  catch (e) { results.push({ name, ok: false, error: e }); console.log(`FAIL  ${name}\n      ${e?.message ?? e}`) }
}

let seq = 1
function mk(role, text, extra = {}) {
  const message = {
    id: `m${seq}`,
    role,
    source: { kind: role === 'user' ? 'user' : 'plugin' },
    content: [{ type: 'text', text }],
    ...extra,
  }
  return { seq: seq++, event: { type: `${role}/message`, data: { turn: Math.ceil(seq / 4), step: 1 } }, message }
}

function buildSample() {
  seq = 1
  const entries = []
  entries.push(mk('system', '你是米萨。'))
  entries.push(mk('developer', '（注入块）根页摘要'))
  // 12 轮，前 4 轮带细节，第 5 轮是流水账
  const rounds = [
    ['把压缩没生效的问题修掉，日志里一直写「归档 0 条」。', '结论是 safe-append 的 sidOf 取错了，改成读 session.header.id。已在 lib/safe-append.mjs 里补了日志，队列在 step/start 能清掉。剩下的风险是折叠和平台压缩抢跑，还没验。'],
    ['收到。', '收到，按老顺序。'],
    ['给插件加对话轮次折叠归档，要 8 块结构。', '决定按 FILTER-RULES.md 的 8 块写，规则式和模型共用。归档写到 folds/YYYYMMDD/fold-<sid>-<seq>.md，原文另存 .raw.md。keepRecentRounds 默认 8 轮。'],
    ['阈值定多少？', '定了 65% 触发，目标压到 40%，绝对线 72%。每轮最多 8 句关键句，卡片上限 600 字。'],
    ['测试写哪？', '已经写了 selftest-fold-archive.mjs，跑法是 node selftest-fold-archive.mjs。没办完的是真实会话只读核验，待办里记着。'],
    ['帮我看看 shared/折叠.md 的节点格式。', '结论：节点复用 folds.appendFoldNode，别新写一套。关键词取 3 到 6 个实词。'],
    ['归档目录用哪个？', '改成 <archiveDir>/folds/YYYYMMDD/，跟 archive.mjs 的日期分法一致。已完成。'],
    ['卡片要多长？', '决定卡片上限 600 字，只放 3 到 5 条关键结论。下一步是接进 trim 的 pre-step。'],
    ['不要动 system 和注入块。', '确认：system、injected、placeholder、tool 四类一律跳过，只折 user/assistant 文字。'],
    ['记住默认不调模型。', '定了 allowModelSummary=false，默认不调模型、不联网、不花钱。'],
    ['最近 8 轮别动。', '已经按 keepRecentRounds=8 保护，最后一条 user 永远留着。'],
    ['好，先这样。', '好。'],
  ]
  for (let i = 0; i < rounds.length; i++) {
    entries.push(mk('user', rounds[i][0]))
    entries.push(mk('assistant', rounds[i][1]))
  }
  return entries
}

const entries = buildSample()
const totalRounds = buildRounds(entries).length
const plan = planFoldRounds(entries, {
  pct: 70, window: 100000, tokens: 50000, needChars: 4000,
  keepRecentRounds: 8, foldMaxRounds: 8, archiveDir: '',
})

console.log(`样本：${entries.length} 条消息 / ${totalRounds} 轮`)

test('触发条件：65% 以下不折', () => {
  const low = planFoldRounds(entries, { pct: 60, window: 100000, tokens: 50000 })
  assert.equal(low.qualified, false)
  assert.match(low.reason, /触发线/)
})

test('只折老轮次：最近 8 轮和最后一条 user 不动', () => {
  assert.equal(plan.qualified, true, plan.reason)
  assert.ok(plan.selected.length > 0)
  const keepStart = plan.keepRounds[0].startIdx
  const lastUserIdx = plan.lastUserIdx
  for (const r of plan.selected) {
    assert.ok(r.startIdx < keepStart, `第 ${r.index} 轮侵入了保留区`)
    assert.ok(r.endIdx < lastUserIdx, `第 ${r.index} 轮碰到最后一条 user`)
  }
  const keepSeqs = new Set()
  for (let i = keepStart; i < entries.length; i++) keepSeqs.add(Number(entries[i].seq))
  for (const r of plan.selected) {
    for (let i = r.startIdx; i <= r.endIdx; i++) assert.ok(!keepSeqs.has(Number(entries[i].seq)))
  }
  console.log(`      折叠第 ${plan.selected[0].index}–${plan.selected[plan.selected.length - 1].index} 轮，保留第 ${plan.keepRounds[0].index} 轮起`)
})

test('卡片短、带归档路径和关键结论、不含流水账原文', () => {
  const card = renderCard({ plan, file: 'D:/tmp/folds/fold-x.md', rawFile: 'D:/tmp/folds/fold-x.raw.md', config: { keepRecentRounds: 8, foldCardMaxChars: 600 } })
  assert.ok(card.length <= 600, `卡片 ${card.length} 字`)
  assert.match(card, /折叠卡片/)
  assert.match(card, /归档：D:\/tmp\/folds\/fold-x\.md/)
  assert.match(card, /关键结论：/)
  assert.match(card, /最近 8 轮和最后一条 user 未动/)
  assert.ok(!card.includes('收到，按老顺序'), '流水账原文漏进卡片')
  const cons = collectConclusions(plan)
  assert.ok(cons.length >= 1 && cons.length <= 5)
})

test('归档文档 8 块齐全，有结论/关键细节/未完成项', () => {
  const doc = renderArchiveDoc({ plan, sessionId: 'sess-12345678', at: Date.now(), rawFile: 'fold-x.raw.md' })
  for (const title of BLOCK_TITLES) assert.ok(doc.includes(`### ${title}`), `缺区块 ${title}`)
  assert.match(doc, /关键结论：/)
  assert.match(doc, /关键细节：/)
  assert.match(doc, /未完成项：/)
  assert.match(doc, /覆盖轮次：第 \d+–\d+ 轮/)
  // 8 块 × 选中轮数
  const count = (doc.match(/### /g) || []).length
  assert.equal(count, BLOCK_TITLES.length * plan.selected.length)
})

test('流水账轮次只写「仅存原文」，细节句仍在', () => {
  const chit = plan.roundRecords.find(r => r.round.chitchat)
  assert.ok(chit, '样本里没有流水账轮次')
  assert.match(chit.blocks[0].text, /流水账，仅存原文/)
  assert.equal(chit.decisions.length, 0)
  const withDetails = plan.roundRecords.find(r => !r.round.chitchat && r.blocks[2].text.startsWith('关键细节：'))
  assert.ok(withDetails, '没有带细节的轮次')
})

test('规则式 8 块 vs 按 FILTER-RULES 手动模拟的模型输出：结构一致', () => {
  const rec = plan.roundRecords.find(r => !r.round.chitchat)
  // 手动模拟：模型也按 FILTER-RULES 输出 8 块（这里用同一份样本事实手写一遍，只核结构）
  const simulated = {
    '主要请求和意图': '把压缩没生效的问题修掉',
    '关键技术概念': 'safe-append、surface、step/start',
    '文件和代码': '关键细节：lib/safe-append.mjs',
    '错误和修复': 'sidOf 取错，改成 session.header.id',
    '没干完的活': '未完成项：折叠和平台压缩抢跑还没验',
    '当前在做': '队列在 step/start 能清掉',
    '下一步': '(none)',
    '关键上下文': '已经补了日志',
  }
  assert.deepEqual(Object.keys(simulated), BLOCK_TITLES)
  assert.deepEqual(rec.blocks.map(b => b.title), BLOCK_TITLES)
  for (const b of rec.blocks) assert.ok(typeof b.text === 'string' && b.text.length > 0)
})

test('句子打分：结论/细节句入选，寒暄被踢', () => {
  assert.equal(isChitchat('收到。'), true)
  assert.equal(isChitchat('好的，按老顺序'), true)
  assert.equal(isChitchat('嗯'), true)
  assert.equal(isChitchat('收到，改成回发起会话优先'), false)
  const keys = pickKeySentences(['结论是改成 65% 触发。好的。lib/fold-rounds.mjs 里加了 keepRecentRounds=8。'])
  assert.ok(keys.some(k => k.includes('65%')))
  assert.ok(keys.some(k => k.includes('lib/fold-rounds.mjs')))
  assert.ok(!keys.some(k => k === '好的。'))
})

// —— 落盘（临时目录） ——
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-fold-'))
const archiveCfg = { archiveDir: tmp, foldArchiveSubdir: 'folds' }
const written = writeFoldArchive({ plan, entries, sessionId: 'sess-12345678', at: Date.now(), config: archiveCfg })

test('落盘：文档 + 全量原文，UTF-8 无 BOM，原文一条不丢', () => {
  assert.equal(written.ok, true, written.reason)
  assert.ok(fs.existsSync(written.file))
  assert.ok(fs.existsSync(written.rawFile))
  for (const f of [written.file, written.rawFile]) {
    const head = fs.readFileSync(f).subarray(0, 3)
    assert.notDeepEqual([...head], [0xef, 0xbb, 0xbf], `${f} 带 BOM`)
  }
  const raw = fs.readFileSync(written.rawFile, 'utf8')
  for (const r of plan.selected) assert.ok(raw.includes(r.userText), `原文漏了：${r.userText.slice(0, 20)}`)
  assert.ok(raw.includes('收到，按老顺序'), '流水账原文没进全量备份')
  // 没有残留 .tmp
  const dir = path.dirname(written.file)
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0)
})

test('折叠节点：摘要/关键词/原文路径', () => {
  const node = buildFoldNodeText({ plan, file: written.file })
  assert.match(node, /摘要：折叠第 \d+–\d+ 轮/)
  assert.match(node, /关键词：/)
  assert.match(node, /关键结论：/)
  assert.ok(node.includes(written.file))
})

test('healthFoldRounds 能读到刚写的归档', () => {
  const h = healthFoldRounds({ config: archiveCfg })
  assert.equal(h.ok, true)
  assert.ok(h.files >= 1)
  assert.ok(h.rounds >= 1)
  assert.ok(h.latest.endsWith('.md') && !h.latest.endsWith('.raw.md'))
})

// —— safe-append 最小复现：开步 → 排队 → step/start → 队列清零 ——
await testAsync('safe-append：pre-step 排队，step/start 补写后队列清零', async () => {
  const handlers = []
  const ctx = { on: (name, fn) => { handlers.push({ name, fn }) }, logger: { warn: () => {} } }
  const logFile = path.join(tmp, 'safe-append.log')
  const appender = installSafeAppend(ctx, { tag: 'test', logFile })
  const session = {
    id: 'sess-abc',
    header: { id: 'sess-abc' },
    log: [],
    publishing: false,
    append(type, data, opts) {
      if (this.publishing) throw new Error('session append cannot reenter while another append is being published')
      this.publishing = true
      try {
        const event = { type, data, opts }
        this.log.push(event)
        for (const h of handlers) if (h.name === 'session/event') h.fn(this, event)
      } finally { this.publishing = false }
      return this.log.length - 1
    },
  }
  const payload = { turn: 3, step: 2, message: { id: 'card', role: 'developer', content: [{ type: 'text', text: '卡片' }] } }
  const first = appender.append(session, 'developer/message', payload, { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2] })
  assert.equal(first, false, '没有开步时不该算落盘')
  assert.equal(appender.pending(session), 1)
  // step/start：补写推到 microtask
  for (const h of handlers) if (h.name === 'session/event') h.fn(session, { type: 'step/start', data: { turn: 3, step: 2 } })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(appender.pending(session), 0, '队列没清零')
  assert.equal(session.log.length, 1) // 测试里 step/start 是直接喂给 handler 的，只有补写这条进日志
  const writtenCard = session.log[0]
  assert.equal(writtenCard.type, 'developer/message')
  assert.equal(writtenCard.data.turn, 3)
  assert.equal(writtenCard.data.step, 2)
  assert.deepEqual(writtenCard.opts.surfaceOp, { op: 'replace', startSeq: 1, endSeq: 2 })
})

await testAsync('装配层：installFoldRounds 真跑一遍（卡片+归档+折叠节点）', async () => {
  const ctx = { on: () => {}, logger: { info: () => {}, warn: () => {} } }
  const captured = []
  const appender = { append: (_s, type, data, opts) => { captured.push({ type, data, opts }); return true } }
  let foldCall = null
  const session = {
    id: 'sess-int-1',
    header: { id: 'sess-int-1' },
    surface: { nodes: entries.map(e => e.seq) },
    eventAt: (seq) => entries.find(e => e.seq === seq)?.event,
    deriveEventMessage: (event) => entries.find(e => e.event === event)?.message,
    snapshotEvents: () => [{ type: 'compaction/end' }],
    append: () => 0,
  }
  const inst = installFoldRounds(ctx, {
    archiveDir: tmp, foldArchiveSubdir: 'folds',
    keepRecentRounds: 8, foldMaxRounds: 8, foldTriggerPct: 65, foldTargetPct: 40,
  }, {
    meter: { measure: () => ({ pct: 70, tokens: 50000, window: 100000 }) },
    appender,
    appendFold: (args) => { foldCall = args },
    logFile: path.join(tmp, 'fold.log'),
  })
  const res = inst.run({ session })
  assert.equal(res.folded, true, res.reason)
  assert.equal(captured.length, 1)
  const card = captured[0].data.message.content[0].text
  assert.match(card, /\[折叠卡片\]/)
  assert.match(card, /归档：/)
  assert.ok(card.length <= 600)
  assert.ok(foldCall && foldCall.nodeText.includes('原文：'))
  assert.ok(fs.existsSync(res.file))
  // 最近 8 轮和最后一条 user 不在被替换的 seq 范围里
  const endSeq = captured[0].opts.surfaceOp.endSeq
  const keepStartSeq = plan.keepRounds[0].seqStart
  assert.ok(endSeq < keepStartSeq)
})
const failed = results.filter(r => !r.ok)
console.log('')
console.log(`共 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`)
console.log(`临时目录：${tmp}`)
if (failed.length) {
  for (const f of failed) console.log(`- ${f.name}: ${f.error?.stack || f.error}`)
  process.exitCode = 1
}
