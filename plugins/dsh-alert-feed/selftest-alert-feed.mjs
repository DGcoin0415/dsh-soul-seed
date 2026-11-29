/**
 * dsh-alert-feed 自测：notify.log 解析 / 来源会话标签 / 过滤别会话 / 无 sid 不注入 / 缓存清理。
 *
 * 不碰真实工作区：DSH_ALERT_FEED_HOME 先指到临时目录再 import。
 * 真实 notify.log 只用只读方式做一遍检查。
 * 运行：node selftest-alert-feed.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-feed-selftest-'))
const WS = path.join(TMP, 'ws')
process.env.DSH_ALERT_FEED_HOME = WS

const SID_A = 'aaaaaaaa-1111-4111-8111-111111111111'
const SID_B = 'bbbbbbbb-2222-4222-8222-222222222222'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) {
    pass += 1
    console.log(`  ok  ${name}`)
  } else {
    fail += 1
    console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

const LOG = [
  `2026-11-28 19:30:00 已推送到会话 ${SID_A}：本会话的告警一`,
  `2026-11-28 19:31:00 已推送到会话 ${SID_B}：别人的告警不该出现`,
  '2026-11-28 19:32:00 已推送到微信私聊：【鱼的世界】到家了',
  '2026-11-28 19:33:00 重试成功（微信私聊）：重试成功的告警',
  '2026-11-28 19:34:00 本轮新事件 3 条，推出 3 条',
  '',
].join('\n')

try {
  fs.mkdirSync(path.join(WS, 'state'), { recursive: true })
  fs.writeFileSync(path.join(WS, 'state', 'notify.log'), LOG, 'utf8')

  const mod = await import(pathToFileURL(path.join(HERE, 'index.js')).href)
  const I = mod._internals

  console.log('1) 解析 notify.log 行')
  const one = I.parseNotifyLine(`2026-11-28 19:30:00 已推送到会话 ${SID_A}：本会话的告警一`)
  ok('解析出时间', one?.at === '2026-11-28 19:30:00')
  ok('解析出渠道', one?.channel === `会话 ${SID_A}`)
  ok('解析出内容', one?.text === '本会话的告警一')
  const retry = I.parseNotifyLine('2026-11-28 19:33:00 重试成功（微信私聊）：重试成功的告警')
  ok('重试成功也能解析', retry?.channel === '微信私聊' && retry?.text === '重试成功的告警')
  ok('普通行不算推送', I.parseNotifyLine('2026-11-28 19:34:00 本轮新事件 3 条，推出 3 条') === null)

  console.log('2) 来源会话标签 / 过滤别会话')
  ok('本会话标签', I.sourceLabel(`会话 ${SID_A}`, SID_A) === '本会话')
  ok('session- 前缀也认', I.sourceLabel(`会话 session-${SID_A}`, SID_A) === '本会话')
  ok('短 id 也认', I.sourceLabel(`会话 ${SID_A.slice(0, 8)}`, SID_A) === '本会话')
  ok('别会话返回 null', I.sourceLabel(`会话 ${SID_B}`, SID_A) === null)
  ok('渠道推送照留并带渠道名', I.sourceLabel('微信私聊', SID_A) === '微信私聊')

  const rowsA = I.fromNotifyLog(WS, 6, SID_A)
  const texts = rowsA.map((r) => r.text).join('\n')
  ok('拿到 3 条（本会话 1 + 渠道 2）', rowsA.length === 3, JSON.stringify(rowsA.map((r) => r.src)))
  ok('含本会话那条', texts.includes('本会话的告警一'))
  ok('含渠道推送', texts.includes('【鱼的世界】到家了'))
  ok('含重试成功', texts.includes('重试成功的告警'))
  ok('不含别会话的告警', !texts.includes('别人的告警'))
  ok('不含非推送行', !texts.includes('本轮新事件'))
  ok('本会话行标了「本会话」', rowsA.some((r) => r.src === '本会话' && r.text === '本会话的告警一'))

  const rowsB = I.fromNotifyLog(WS, 6, SID_B)
  ok('B 会话看到自己的那条', rowsB.some((r) => r.text === '别人的告警不该出现' && r.src === '本会话'))
  ok('B 会话看不到 A 的告警', !rowsB.map((r) => r.text).join('\n').includes('本会话的告警一'))

  console.log('3) 拿不到 sid 时不注入')
  ok('fromNotifyLog 无 sid 返回空', I.fromNotifyLog(WS, 6, '').length === 0)
  const cfg = { enabled: true, maxLines: 6, maxCharsPerLine: 160 }
  ok('render 无 sid 返回空字符串', I.render(cfg, '') === '')
  ok('render 无 sid 时连标题都不给', !I.render(cfg, '').includes('最近的告警'))

  console.log('4) render 输出与标题')
  const out = I.render(cfg, SID_A)
  ok('有标题', out.startsWith('## 最近的告警'))
  ok('标注来源', out.includes('[推送·本会话]') && out.includes('[推送·微信私聊]'))
  ok('不再有「上下文」那节', !out.includes('[上下文]') && !out.includes('上下文'))
  ok('已去掉 fromCtxAlert', I.fromCtxAlert === undefined)
  const src = fs.readFileSync(path.join(HERE, 'index.js'), 'utf8')
  ok('代码不再读 ctx-alert.json', !/readJson\([^)]*ctx-alert\.json/.test(src) && !src.includes("'ctx-alert.json'"))
  ok('关掉 enabled 不注入', I.render({ ...cfg, enabled: false }, SID_A) === '')

  console.log('5) 缓存清理（caches 按会话只增不删）')
  const now = Date.now()
  const caches = new Map()
  for (let i = 0; i < 60; i += 1) caches.set(`old-${i}`, { at: now - 31 * 60_000, text: 'x' })
  for (let i = 0; i < 5; i += 1) caches.set(`new-${i}`, { at: now - i * 1000, text: 'y' })
  I.pruneCaches(caches, now)
  ok('过 30 分钟的缓存被清掉', ![...caches.keys()].some((k) => k.startsWith('old-')))
  ok('新的保留', caches.size === 5, String(caches.size))
  const small = new Map()
  for (let i = 0; i < 60; i += 1) small.set(`s-${i}`, { at: now - i * 1000, text: 'z' })
  I.pruneCaches(small, now)
  ok('总数封顶 50', small.size === 50, String(small.size))
  ok('丢的是最旧的', !small.has('s-59') && small.has('s-0'))

  console.log('6) 真实注入路径（假宿主跑一遍 apply）')
  const sections = []
  const fakeCtx = {
    inject(_deps, cb) {
      cb({
        get: (name) => (name === 'systemPrompt'
          ? { section: (s) => { sections.push(s); return () => {} } }
          : null),
        effect: (fn) => fn(),
      })
    },
  }
  mod.apply(fakeCtx, {})
  ok('注册了 systemPrompt 一节', sections.length === 1 && sections[0].name === 'alert-feed')
  const injectedA = sections[0].text({ agent: { session: { id: SID_A } } })
  ok('本会话注入里有内容', injectedA.includes('[推送·本会话]'))
  const injectedNoSid = sections[0].text({ agent: {} })
  ok('无会话 id 时注入空', injectedNoSid === '')

  console.log('7) 真实 notify.log 只读验证（本机）')
  const realWs = path.join(os.homedir(), '.dsh', 'im')
  const realLog = path.join(realWs, 'state', 'notify.log')
  if (fs.existsSync(realLog)) {
    const cur = '3d7f50bc-765d-4d22-8d6c-4f4c70d10c21'
    const realRows = I.fromNotifyLog(realWs, 6, cur)
    console.log(`  真实日志取到 ${realRows.length} 条：${realRows.map((r) => `[${r.src}] ${r.text.slice(0, 24)}`).join(' | ')}`)
    ok('真实日志能解析出推送行', realRows.length > 0)
    ok('真实日志里没有把别会话投递当本会话', !realRows.some((r) => r.src === '本会话' && /会话 [0-9a-f-]{36}/.test(r.text)))
  } else {
    console.log('  （本机没有真实 notify.log，跳过）')
  }
} catch (e) {
  fail += 1
  console.log(`FAIL  自测本身抛错：${e?.stack || e}`)
} finally {
  try {
    fs.rmSync(TMP, { recursive: true, force: true })
  } catch {}
}

console.log(`\n${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
