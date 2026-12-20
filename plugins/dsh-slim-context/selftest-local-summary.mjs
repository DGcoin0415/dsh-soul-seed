// 自测：本机小模型写摘要（fail-soft + 真调一次）
// 用法：node selftest-local-summary.mjs
import { normalizeFoldRounds, localSummaryReady, summarizeRoundWithModel, summarizePlanWithModel, summarizeWithCloud } from './lib/fold-rounds.mjs'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok   ' + name) }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')) }
}

console.log('配置')
const cfg = normalizeFoldRounds({ allowModelSummary: true, localSummaryModel: 'qwen2.5:3b' })
ok('开关读进来', cfg.allowModelSummary === true)
ok('模型名读进来', cfg.localSummaryModel === 'qwen2.5:3b')
ok('超时有默认值', cfg.localSummaryTimeoutMs >= 3000)
const cfgOff = normalizeFoldRounds({})
ok('默认关着', cfgOff.allowModelSummary === false)
ok('云端兜底默认关着', cfgOff.allowCloudSummaryFallback === false)

console.log('fail-soft（连不上就返回 ok:false，不抛）')
const oldBase = process.env.OLLAMA_BASE
process.env.OLLAMA_BASE = 'http://127.0.0.1:59999'
ok('连不上 → ready=false', (await localSummaryReady()) === false)
const dead = await summarizeRoundWithModel({ userText: '用户：把文件挪一下' + 'x'.repeat(200) }, { timeoutMs: 3000 })
ok('连不上 → ok:false', dead.ok === false)
ok('连不上 → 有原因', typeof dead.reason === 'string' && dead.reason.length > 0, String(dead.reason))
const planDead = await summarizePlanWithModel({ selected: [{ userText: '用户：测试' + 'y'.repeat(100) }] }, { config: cfg })
ok('整段折叠也 fail-soft', planDead.ok === false)
if (oldBase === undefined) delete process.env.OLLAMA_BASE
else process.env.OLLAMA_BASE = oldBase

console.log('云端兜底（mock，不真联网）')
const cfgCloud = normalizeFoldRounds({ allowModelSummary: true, allowCloudSummaryFallback: true, cloudSummaryModel: 'xing4.1-preview', cloudSummaryTimeoutMs: 60000 })
ok('云端兜底开关读进来', cfgCloud.allowCloudSummaryFallback === true)
ok('云端模型名读进来', cfgCloud.cloudSummaryModel === 'xing4.1-preview')
const fakeCred = { key: 'test-key', endpoint: 'https://example.invalid/v1/chat/completions', model: 'xing4.1-preview' }
const longRound = { selected: [{ userText: '用户：把文件挪一下' + 'x'.repeat(200) }] }
let cloudCalls = 0
let cloudBody = null
process.env.OLLAMA_BASE = 'http://127.0.0.1:59999'
const fakeOk = async (_url, init) => {
  cloudCalls++
  cloudBody = JSON.parse(init.body)
  return { ok: true, json: async () => ({ choices: [{ message: { content: '摘要正文。' + '测'.repeat(20) } }] }) }
}
const rCloud = await summarizePlanWithModel(longRound, { config: cfgCloud, cloudCred: fakeCred, fetchImpl: fakeOk })
ok('本地不通 → 走云端', rCloud.ok === true && rCloud.source === 'cloud', String(rCloud.reason || ''))
ok('云端带 model', rCloud.model === 'xing4.1-preview')
ok('云端被调用一次', cloudCalls === 1)
ok('云端 max_tokens 留够推理（≥2000）', Number(cloudBody?.max_tokens) >= 2000, String(cloudBody?.max_tokens))
const fake401 = async () => ({ ok: false, status: 401 })
const r401 = await summarizeWithCloud('测试'.repeat(40), { cred: fakeCred, fetchImpl: fake401 })
ok('云端 401 → fail-soft', r401.ok === false && /401/.test(r401.reason || ''))
const fakeLong = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '长'.repeat(1300) } }] }) })
const rLong = await summarizeWithCloud('测试'.repeat(40), { cred: fakeCred, fetchImpl: fakeLong })
ok('云端太长 → 拒绝', rLong.ok === false && /太长/.test(rLong.reason || ''))
let fetchedNoCred = 0
const rNoCred = await summarizePlanWithModel(longRound, {
  config: cfgCloud,
  cloudCred: null,
  fetchImpl: async () => { fetchedNoCred++; return fakeOk() },
})
ok('没凭据 → 跳过云端', rNoCred.ok === false && fetchedNoCred === 0)
if (oldBase === undefined) delete process.env.OLLAMA_BASE
else process.env.OLLAMA_BASE = oldBase

console.log('内容太短不调模型')
const short = await summarizeRoundWithModel({ userText: '嗯' })
ok('太短直接跳过', short.ok === false && /太短/.test(short.reason || ''))

console.log('真调一次（本机 ollama 在跑才测）')
const ready = await localSummaryReady()
if (!ready) {
  console.log('  skip ollama 没起，跳过真实调用')
} else {
  const sample = {
    userText: '把 dsh-slim-context 的面板「已省」为什么一直是 0 查一下',
    assistantTexts: [
      '查到了：日志里写的是会话 id 的后 8 位，面板取的是前 8 位，永远对不上，所以恒为 0。',
      '改成后 8 位，拿真会话 fe7206be-2cf8-473a-92c0-f5ff82af4cae 试：已省 408591 tok、命中率 99%。',
      '还要重载 slim-context 才生效。',
    ],
  }
  const t0 = Date.now()
  const r = await summarizeRoundWithModel(sample, { timeoutMs: 90000 })
  const ms = Date.now() - t0
  ok('真调成功', r.ok === true, String(r.reason || ''))
  if (r.ok) {
    ok('摘要非空', r.text.trim().length > 10)
    ok('摘要不太长', r.text.length <= 1200, `${r.text.length} 字`)
    ok('没吐 markdown 围栏', !r.text.includes('```'))
    console.log('  --- 摘要（' + ms + 'ms, ' + r.model + '）---')
    console.log('  ' + r.text.split('\n').join('\n  '))
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
