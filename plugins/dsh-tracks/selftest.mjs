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

const FAKE = `# 运维与细节

## 固定轨道（2026-11-06，站点式）

> 这些是试错试出来的，别再重新摸一遍。

- 推仓库：改的文件放进 repo-push-20261103/ → 跑 push-repo.mjs 提 commit → bom-check 复查｜退回：推失败看 API 报错，回第 1 站补文件。
- 重启 DSH（代号「翻身」，2026-11-18 定，2026-11-23 改）：跑 fanshen.ps1 → 先起 keepalive → 再杀进程｜退回：没起来就手动点桌面图标。
  - 子注：没提权就只起看门，别碰 WMI。

## 机器上的关键路径

- 这一节的东西不算轨道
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

check('run()：统一入口按 action 分发，未知 action 不抛', () => {
  const r = tracks.run({ action: 'list' })
  assert.equal(r.ok, true, r.error)
  const bad = tracks.run({ action: 'nope' })
  assert.equal(bad.ok, false)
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
