// selftest-folds.mjs — 折叠节点与检索的自测（临时目录，不碰真实数据）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendFold, searchFolds } from './lib/folds.mjs'

let pass = 0
let fail = 0
function ok(cond, name, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '：' + extra : ''}`) }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'fold-test-'))
const sid = 'session-test-12345678'
const handoff = [
  '# 交接',
  '- 把钓鱼比赛的饵补齐了，活虾两盒 78 贝',
  '- 插件 plugins/ 已推到仓库，commit 24816c2e',
  '- 还没做：npm 0.2.0 卡在 2FA',
].join('\n')

const at = Date.now()
const r1 = appendFold({ workspace: ws, sessionId: sid, handoffText: handoff, at, config: {} })
ok(r1.ok && r1.appended === true, '第一次写折叠节点成功', JSON.stringify(r1))
const foldFile = path.join(ws, 'shared', '折叠.md')
const text1 = fs.existsSync(foldFile) ? fs.readFileSync(foldFile, 'utf8') : ''
ok(/会话 .*｜压缩第 1 次/.test(text1), '节点带会话与第 1 次', text1.slice(0, 120))
ok(/摘要：/.test(text1) && /关键词：/.test(text1) && /原文：/.test(text1), '节点含摘要/关键词/原文三段')
ok(!text1.includes('npm 0.2.0 卡在 2FA\n- 还没做'), '摘要不整段抄交接')

const dup = appendFold({ workspace: ws, sessionId: sid, handoffText: handoff, at, config: {} })
ok(dup.ok && dup.appended === false, '同一时间戳不重复写', JSON.stringify(dup))
const countNodes = (fs.readFileSync(foldFile, 'utf8').match(/^- \[/gm) || []).length
ok(countNodes === 1, '文件里只有一条节点', String(countNodes))

const hits = searchFolds('钓鱼 活虾', { workspace: ws, limit: 5 })
const arr = Array.isArray(hits) ? hits : (hits && hits.hits) || []
ok(arr.length > 0, 'searchFolds 能命中折叠页', JSON.stringify(arr).slice(0, 200))

fs.rmSync(ws, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
