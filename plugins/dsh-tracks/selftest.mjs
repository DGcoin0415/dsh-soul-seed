// dsh-tracks 自测：临时目录里造一个假运维.md，五条 action 全过。
// 跑法：<node> selftest.mjs
// 不碰真实 shared/，跑完删临时目录。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tracks-'))
const trackPath = path.join(tmp, '资料', '运维.md')
const logPath = path.join(tmp, '轨道运行.md')

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: String((err && err.stack) || err) })
    console.log(`FAIL ${name}\n  ${String((err && err.message) || err)}`)
  }
}

// 异步用例（pre-execute 钩子是 Promise）单独走这个，调用处要 await
async function checkAsync(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (err) {
    results.push({ name, ok: false, error: String((err && err.stack) || err) })
    console.log(`FAIL ${name}\n  ${String((err && err.message) || err)}`)
  }
}

const FAKE = `# 运维与细节

## 固定轨道（2026-11-06，站点式）

> 这些是试错试出来的，别再重新摸一遍。

- 推仓库：改的文件放进 repo-push-20261103/ → 跑 push-repo.mjs 提 commit → bom-check 复查｜退回：推失败看 API 报错，回第 1 站补文件。
- 重启 DSH（代号「翻身」，2026-11-18 定，2026-11-23 改）：跑 fanshen.ps1 → 先起 keepalive → 再杀进程｜退回：没起来就手动点桌面图标。
  - 子注：没提权就只起看门，别碰 WMI。

## 机器上的关键路径

- 这一节的东西不算轨道

## 硬约束（插件每轮注入，别手改格式）

> 说明行和引用块不算条目，只收「- 」开头的。

- 删/挪文件前先查「清盘能挪 / 不能动」那条：只挪纯数据。
- 推仓库、发 npm、装卸插件，一律先 track show 照站走，不凭记性现摸。
- 翻身先问 master，他点头才跑 fanshen.ps1。

## 最后一个小节（边界：硬约束到这里就停）

- 这一节不能混进硬约束
`

fs.mkdirSync(path.dirname(trackPath), { recursive: true })
fs.writeFileSync(trackPath, FAKE, 'utf8')

process.env.DSH_WORKSPACE = tmp
process.env.DSH_TRACK_FILE = trackPath
process.env.DSH_TRACK_LOG_FILE = logPath

const tracks = await import('./index.js')

let added = null
let addedFile = ''

check('list：按文件顺序列出两条，带行号，只认固定轨道小节', () => {
  const r = tracks.listTracks()
  assert.equal(r.ok, true, r.error)
  assert.equal(r.count, 2)
  assert.deepEqual(r.tracks.map((t) => t.name), ['推仓库', '重启 DSH'])
  assert.equal(r.tracks[0].line, 7)
  assert.equal(r.tracks[1].line, 8)
  assert.ok(!r.text.includes('这一节的东西不算轨道'))
})

check('show：打印完整内容（含退回那段）', () => {
  const r = tracks.showTrack('推仓库')
  assert.equal(r.ok, true, r.error)
  assert.ok(r.content.includes('repo-push-20261103'))
  assert.ok(r.content.includes('退回：推失败看 API 报错'))
  assert.equal(r.line, 7)
})

check('show：括注不算名字（「重启 DSH」能直接命中）', () => {
  const r = tracks.showTrack('重启 DSH')
  assert.equal(r.ok, true, r.error)
  assert.equal(r.name, '重启 DSH')
  assert.ok(r.content.includes('子注：没提权就只起看门'), '缩进子行要并进正文')
})

check('search：子串命中和空格分词命中', () => {
  const a = tracks.searchTracks('仓库')
  assert.equal(a.ok, true, a.error)
  assert.equal(a.count, 1)
  assert.equal(a.tracks[0].name, '推仓库')

  const b = tracks.searchTracks('翻身 fanshen')
  assert.equal(b.ok, true, b.error)
  assert.equal(b.count, 1)
  assert.equal(b.tracks[0].name, '重启 DSH')

  const c = tracks.searchTracks('找不到的词xyz')
  assert.equal(c.ok, true, c.error)
  assert.equal(c.count, 0)
})

check('add：追加一条，格式带日期/来源/退回', () => {
  const r = tracks.addTrack({ name: '发 npm', steps: '改版本号 → pnpm publish → 看 npm 页面', fallback: '看 npm 报错，回第一站' })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.added, true)
  added = r
  addedFile = fs.readFileSync(trackPath, 'utf8')
  const line = addedFile.split(/\r?\n/).find((l) => l.startsWith('- 发 npm'))
  assert.ok(line, '文件里要有新条目')
  assert.match(line, /^- 发 npm（\d{4}-\d{2}-\d{2} 补，dsh-tracks）：改版本号 → pnpm publish → 看 npm 页面｜退回：看 npm 报错，回第一站$/)

  const list = tracks.listTracks()
  assert.equal(list.count, 3)
  assert.equal(list.tracks[2].name, '发 npm')
  // 追加在小节末尾，不能涨到下一节里
  assert.ok(addedFile.indexOf('- 发 npm') < addedFile.indexOf('## 机器上的关键路径'))
})

check('add：重名不重复加，返回「已存在」', () => {
  const r = tracks.addTrack({ name: '发 npm', steps: '别的做法' })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.existed, true)
  assert.ok(r.text.includes('已存在'))
  const text = fs.readFileSync(trackPath, 'utf8')
  assert.equal(text.split(/\r?\n/).filter((l) => l.startsWith('- 发 npm')).length, 1)
})

check('log：新建带表头，追加行格式对', () => {
  const r = tracks.logRun({ name: '推仓库', result: '成功', note: '推完 bom-check 过了' })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.created, true, '第一次要新建文件')
  assert.ok(fs.existsSync(logPath))
  const text = fs.readFileSync(logPath, 'utf8')
  assert.ok(text.startsWith('# 轨道运行'), '要有表头')
  assert.match(text, /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2}｜推仓库｜成功｜推完 bom-check 过了$/m)

  const r2 = tracks.logRun({ name: '重启 DSH', result: '部分', note: '没提权' })
  assert.equal(r2.ok, true, r2.error)
  assert.equal(r2.created, false)

  const bad = tracks.logRun({ name: '推仓库', result: '还行' })
  assert.equal(bad.ok, false)
})

check('log：追加失败不抛，只返回 ok:false', () => {
  // 把日志路径指到「文件当目录」的坏位置：父路径是文件，写必失败
  const blocker = path.join(tmp, 'blocker')
  fs.writeFileSync(blocker, 'x')
  process.env.DSH_TRACK_LOG_FILE = path.join(blocker, 'x.log')
  let r
  assert.doesNotThrow(() => {
    r = tracks.logRun({ name: '推仓库', result: '失败', note: '测试' })
  })
  assert.equal(r.ok, false)
  process.env.DSH_TRACK_LOG_FILE = logPath
})

check('health：条数、文件在、最近一次 log 时间', () => {
  const h = tracks.health()
  assert.equal(h.ok, true, h.error)
  assert.equal(h.tracks, 3)
  assert.equal(h.exists, true)
  assert.match(String(h.lastLog), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

check('硬约束：只抽「- 」行，不碰引用块和下一小节；超长截断加 …', () => {
  const full = tracks.hardRulesPrompt()
  assert.ok(full.startsWith('## 硬约束（每轮必看）'), '要有标题')
  assert.equal(full, '## 硬约束（每轮必看）\n\n- 删/挪文件前先查「清盘能挪 / 不能动」那条：只挪纯数据。\n- 推仓库、发 npm、装卸插件，一律先 track show 照站走，不凭记性现摸。\n- 翻身先问 master，他点头才跑 fanshen.ps1。')
  assert.ok(!full.includes('说明行和引用块'), '引用块不能混进来')
  assert.ok(!full.includes('这一节不能混进硬约束'), '下一小节不能混进来')

  const r = tracks.readHardRules({ maxChars: 40 })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.count, 3, '行数按「- 」行算')
  assert.equal(r.truncated, true, '超过 40 字符要截断')
  assert.ok(r.chars <= 40, `截断后不超过上限，实际 ${r.chars}`)
  assert.ok(r.text.endsWith('…'), '截断末尾要有 …')

  const p = tracks.hardRulesPrompt({ maxChars: 40 })
  assert.ok(p.length <= 40, `整段（含标题）不超过上限，实际 ${p.length}`)
  assert.ok(p.startsWith('## 硬约束（每轮必看）'), '整段要带标题')
  assert.ok(p.endsWith('…'), '整段截断末尾要有 …')
})

check('硬约束：文件缺失不抛、不注入（不返回空标题）', () => {
  const saved = process.env.DSH_TRACK_FILE
  process.env.DSH_TRACK_FILE = path.join(tmp, '没有这个文件.md')
  try {
    let r
    let p
    assert.doesNotThrow(() => {
      r = tracks.readHardRules()
      p = tracks.hardRulesPrompt()
    })
    assert.equal(r.ok, false)
    assert.equal(r.count, 0)
    assert.equal(r.text, '')
    assert.equal(p, '', '读不到就返回空串，绝不注入空标题')
  } finally {
    process.env.DSH_TRACK_FILE = saved
  }
  // 恢复后还能正常读到
  assert.ok(tracks.hardRulesPrompt().includes('翻身先问 master'))
})

check('run()：统一入口按 action 分发，未知 action 不抛', () => {
  const r = tracks.run({ action: 'list' })
  assert.equal(r.ok, true, r.error)
  const bad = tracks.run({ action: 'nope' })
  assert.equal(bad.ok, false)
})

// ---------- 跑前查轨道（2026-12-10） ----------
check('跑前查轨道：指纹里有脚本名和轨道名', () => {
  const item = { name: '重启 DSH', text: '跑 fanshen.ps1 → 先起 keepalive' }
  const fps = tracks.guardFingerprints(item)
  assert.ok(fps.includes('fanshen.ps1'), `要有 fanshen.ps1，实际 ${fps.join(',')}`)
  assert.ok(fps.includes('重启 dsh'), '要有轨道名')
})

check('跑前查轨道：命中命令能匹配到轨道', () => {
  const hit = tracks.matchTrack('powershell -File C:\\x\\fanshen.ps1')
  assert.ok(hit, 'fanshen.ps1 应该命中')
  assert.equal(hit.name, '重启 DSH')
})

check('跑前查轨道：无关命令不命中', () => {
  assert.equal(tracks.matchTrack('npm run build'), null)
  assert.equal(tracks.matchTrack('git status'), null)
})

await checkAsync('跑前查轨道：第一次 deny 带轨道全文，第二次放行', async () => {
  const exec = {
    name: 'pwsh',
    args: { command: 'powershell -File C:\\x\\fanshen.ps1' },
    session: { id: 'selftest-session-guard' }
  }
  let nextCalled = 0
  const next = async () => {
    nextCalled++
    return { kind: 'allow' }
  }
  const d1 = await tracks.handlePreExecute(exec, next)
  assert.equal(d1.kind, 'deny', '第一次要拦')
  assert.ok(d1.reason.includes('固定轨道'), 'reason 要说明命中轨道')
  assert.ok(d1.reason.includes('fanshen.ps1'), 'reason 要带轨道全文')
  assert.equal(nextCalled, 0, '拦下时不该调 next')

  const d2 = await tracks.handlePreExecute(exec, next)
  assert.equal(d2.kind, 'allow', '同会话第二次放行')
  assert.equal(nextCalled, 1)
})

await checkAsync('跑前查轨道：只读命令不拦', async () => {
  const exec = { name: 'pwsh', args: { command: 'Get-Content fanshen.ps1' }, session: { id: 's2' } }
  const d = await tracks.handlePreExecute(exec, async () => ({ kind: 'allow' }))
  assert.equal(d.kind, 'allow')
})

await checkAsync('跑前查轨道：非 shell 工具不拦', async () => {
  const exec = { name: 'read', args: { file_path: 'fanshen.ps1' }, session: { id: 's3' } }
  const d = await tracks.handlePreExecute(exec, async () => ({ kind: 'allow' }))
  assert.equal(d.kind, 'allow')
})

await checkAsync('跑前查轨道：查轨道本身的命令不拦', async () => {
  const exec = { name: 'pwsh', args: { command: 'node track.mjs show 翻身' }, session: { id: 's4' } }
  const d = await tracks.handlePreExecute(exec, async () => ({ kind: 'allow' }))
  assert.equal(d.kind, 'allow')
})

// 清理：只删自己造的临时目录，确认真在系统临时目录下
try {
  const realTmp = fs.realpathSync(tmp)
  const realRoot = fs.realpathSync(os.tmpdir())
  if (realTmp.startsWith(realRoot + path.sep) && path.basename(realTmp).startsWith('dsh-tracks-')) {
    fs.rmSync(realTmp, { recursive: true, force: true })
  }
} catch { /* ignore */ }

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length ? 1 : 0)
