// bench/selftest.mjs —— 适配层自测：泄漏边界 / 回退 / 聚合 / 最近窗口
// 用临时目录跑，不碰仓库里的 history.jsonl。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-adapter-'))

const srv = spawn(process.execPath, [path.join(HERE, 'memory-server.mjs')], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, BENCH_HISTORY_FILE: path.join(TMP, 'history.jsonl') },
})
let buf = ''
const ready = []
srv.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (line.trim()) ready.push(JSON.parse(line))
  }
})

function call(msg, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    srv.stdin.write(JSON.stringify(msg) + '\n')
    const t0 = Date.now()
    const tick = () => {
      if (ready.length) return resolve(ready.shift())
      if (Date.now() - t0 > timeoutMs) return reject(new Error('memory-server 超时'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) pass++
  else {
    fail++
    console.log(`FAIL ${name}${detail ? '：' + detail : ''}`)
  }
}

const T = (turn, user, assistant = '嗯') => ({
  turn,
  time: `2026-09-${String(turn).padStart(2, '0')}T10:00:00+08:00`,
  user,
  assistant,
})

await call({ cmd: 'reset' })
// 1–5 轮：老事（北京行）
for (let i = 1; i <= 5; i++) {
  await call({ cmd: 'ingest', turn: T(i, i === 3 ? '我下周三去北京，住在前门' : `第${i}轮闲聊`) })
}
// 6–10 轮：cutoff 之后的新事（猫、鱼）
await call({ cmd: 'ingest', turn: T(6, '猫叫团子，今天把花盆打了') })
await call({ cmd: 'ingest', turn: T(7, '去鱼市买了三条鲈鱼') })
await call({ cmd: 'ingest', turn: T(8, '团子又偷喝鱼缸水') })
await call({ cmd: 'ingest', turn: T(9, '晚上把鱼清蒸了') })
await call({ cmd: 'ingest', turn: T(10, '周末带团子去打疫苗') })

// 2) 泄漏边界：cutoff=5，问句里带 cutoff 后的词，也不该返回 cutoff 后的块
const r1 = await call({ cmd: 'retrieve', question: '我下周三去哪儿？团子是谁？', now: '2026-09-06T10:00:00+08:00', cutoff: 5 })
check('cutoff 后内容不泄漏', !/团子|三条鲈鱼|花盆|打疫苗|鱼缸/.test(r1.prompt), r1.prompt.slice(0, 200))
check('cutoff 内内容能召回', /北京/.test(r1.prompt), r1.prompt.slice(0, 200))
check('used_turns 全在 cutoff 内', (r1.used_turns || []).every((t) => t <= 5), JSON.stringify(r1.used_turns))

// 3) 回退：喂尾巴 → mark → 再喂尾巴 → rewind → 看不见尾巴
const mark = await call({ cmd: 'mark' })
await call({ cmd: 'ingest', turn: T(11, '尾巴：拍卖行的密码是 7788') })
const rTail = await call({ cmd: 'retrieve', question: '拍卖行密码是多少？', now: '2026-09-11T12:00:00+08:00', cutoff: 11 })
check('尾巴（rewind 前）可见', /7788/.test(rTail.prompt), rTail.prompt.slice(0, 200))
await call({ cmd: 'rewind', token: mark.token })
const rAfter = await call({ cmd: 'retrieve', question: '拍卖行密码是多少？', now: '2026-09-11T12:00:00+08:00', cutoff: 10 })
check('rewind 后尾巴不可见', !/7788/.test(rAfter.prompt), rAfter.prompt.slice(0, 200))

// 4) 聚合题：cutoff=10 问「买了几条鱼」
const rAgg = await call({ cmd: 'retrieve', question: '我一共买了几条鱼？', now: '2026-09-10T12:00:00+08:00', cutoff: 10 })
check('聚合题能召回买鱼那轮', /三条鲈鱼|买了三条/.test(rAgg.prompt), rAgg.prompt.slice(0, 200))

// 5) 最近窗口保底：问「最近怎么样」cutoff=10，最后几轮在 prompt 里
const rRecent = await call({ cmd: 'retrieve', question: '最近都发生了什么？', now: '2026-09-10T12:00:00+08:00', cutoff: 10 })
check('最近窗口有保底', /第 9–10 轮|第 8–10 轮|第 9–9 轮/.test(rRecent.prompt) || /打疫苗|清蒸/.test(rRecent.prompt), rRecent.prompt.slice(0, 200))

// 6) 空历史
await call({ cmd: 'reset' })
const rEmpty = await call({ cmd: 'retrieve', question: '随便问问', now: '2026-09-01T00:00:00+08:00', cutoff: 0 })
check('空历史返回空 prompt', rEmpty.prompt === '' && (rEmpty.used_turns || []).length === 0)

// 7) 因果边 + 稀有专名：接 soul-seed 的检索思路
await call({ cmd: 'reset' })
for (let i = 1; i <= 6; i++) {
  await call({ cmd: 'ingest', turn: T(i, i === 4 ? '因为下雨，所以没去成爬山' : `第${i}轮闲聊`) })
}
await call({ cmd: 'ingest', turn: T(7, '今天遇到覃玲，她说下周回老家') })
const rCausal = await call({ cmd: 'retrieve', question: '为什么没去爬山？', now: '2026-09-08T10:00:00+08:00', cutoff: 7 })
check('因果块能召回', /下雨/.test(rCausal.prompt), rCausal.prompt.slice(0, 200))
const rRare = await call({ cmd: 'retrieve', question: '覃玲是谁？', now: '2026-09-08T10:00:00+08:00', cutoff: 7 })
check('稀有专名块能召回', /覃玲/.test(rRare.prompt), rRare.prompt.slice(0, 200))

console.log(`\n自测：${pass} 通过 / ${fail} 失败`)
srv.stdin.end()
srv.kill()
fs.rmSync(TMP, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
