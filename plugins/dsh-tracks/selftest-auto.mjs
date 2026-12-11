// 自动铺轨自测：过滤只读、识别 shell 工具、抽草稿写文件
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tracks-auto-'))
const TRACK = path.join(TMP, '运维.md')
process.env.DSH_TRACK_FILE = TRACK
fs.writeFileSync(TRACK, '# 运维\n\n## 固定轨道\n\n- demo：一条\n', 'utf8')

const { autoDraft } = await import('./index.js')

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) pass++
  else {
    fail++
    console.log(`FAIL ${name}${detail ? '：' + detail : ''}`)
  }
}

// 1) 工具识别
check('认 bash', autoDraft.isShellTool('bash'))
check('认 pwsh', autoDraft.isShellTool('pwsh'))
check('不认 read', !autoDraft.isShellTool('read'))
check('不认 grep', !autoDraft.isShellTool('grep'))

// 2) 命令提取
check('取 command', autoDraft.cmdOf({ command: 'node a.mjs' }) === 'node a.mjs')
check('取 script', autoDraft.cmdOf({ script: 'echo hi' }) === 'echo hi')
check('空参数空串', autoDraft.cmdOf(null) === '')

// 3) 成功判定
check('exit 0 算成功', autoDraft.resultLooksOk({ ok: true, exitCode: 0 }))
check('exit 1 算失败', !autoDraft.resultLooksOk({ exitCode: 1 }))
check('文本 exit code 1 算失败', !autoDraft.resultLooksOk('exit code: 1'))
check('ok false 算失败', !autoDraft.resultLooksOk({ ok: false }))

// 4) 只读过滤
check('ls 只读', autoDraft.isReadonly('ls -la'))
check('Get-Content 只读', autoDraft.isReadonly('Get-Content a.txt'))
check('node --check 只读', autoDraft.isReadonly('node --check a.js'))
check('node 跑脚本不算只读', !autoDraft.isReadonly('node run.mjs'))
check('改文件不算只读', !autoDraft.isReadonly('Set-Content -Path x -Value y'))

// 5) 写草稿
autoDraft.appendAutoDraft(['node bench/run.mjs', 'Set-Content -Path a.txt -Value b'])
const after = fs.readFileSync(TRACK, 'utf8')
check('建了待审小节', after.includes('## 自动轨道·待审'))
check('草稿带命令', after.includes('node bench/run.mjs') && after.includes('Set-Content'))
check('草稿带退回', after.includes('退回'))
check('固定轨道没被破坏', after.includes('## 固定轨道') && after.includes('demo：一条'))

// 6) 再抽一次，追加进同一小节
autoDraft.appendAutoDraft(['node build.mjs'])
const after2 = fs.readFileSync(TRACK, 'utf8')
check('第二次追加', (after2.match(/自动轨道·/g) || []).length >= 2)
check('只一个待审标题', (after2.match(/## 自动轨道·待审/g) || []).length === 1)

// 7) 钩子必须调 next（2026-12-03 不调 next 把整条工具链挂掉的根因）
let nextCalled = false
autoDraft.handlePostExecute(
  { name: 'pwsh', args: { command: 'node build.mjs' }, session: { id: 's1' } },
  { ok: true },
  () => {
    nextCalled = true
  },
)
check('shell 钩子调了 next', nextCalled)
let nextCalled2 = false
autoDraft.handlePostExecute({ name: 'read', args: {} }, { ok: true }, () => {
  nextCalled2 = true
})
check('非 shell 也调 next', nextCalled2)
let nextCalled3 = false
autoDraft.handlePostExecute({ name: 'pwsh', args: { command: 'ls' } }, { ok: false }, () => {
  nextCalled3 = true
})
check('失败结果也调 next', nextCalled3)
let nextCalled4 = false
autoDraft.handlePostExecute(null, null, () => {
  nextCalled4 = true
})
check('空参数也调 next', nextCalled4)

// 8) 待审只留最近 12 条，更早的进归档页（2026-12-06 master 定：别把一堆草稿堆在运维里）
for (let i = 0; i < 14; i++) autoDraft.appendAutoDraft([`node task-${i}.mjs`])
const after3 = fs.readFileSync(TRACK, 'utf8')
const kept = (after3.match(/^- 自动轨道·/gm) || []).length
check('待审封顶 12 条', kept === 12, `实际 ${kept}`)
const month = new Date().toISOString().slice(0, 7).replace('-', '')
const archive = path.join(TMP, '归档', `运维-自动轨道草稿-${month}.md`)
const archived = fs.existsSync(archive) ? fs.readFileSync(archive, 'utf8') : ''
check('旧草稿进了归档页', /^- 自动轨道·/m.test(archived))
check('归档后固定轨道没被破坏', after3.includes('## 固定轨道') && after3.includes('demo：一条'))

console.log(`\n自测：${pass} 通过 / ${fail} 失败`)
fs.rmSync(TMP, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
