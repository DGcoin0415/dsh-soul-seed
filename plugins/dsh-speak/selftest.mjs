/**
 * dsh-speak 自测：临时目录覆盖 list / show / add 去重 / replace 四条。
 * 跑法：node selftest.mjs
 * 不碰真实工作区，全部在系统临时目录里。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0
let fail = 0
const failures = []

function check(name, ok, detail) {
  if (ok) {
    pass++
    console.log(`  ok   ${name}`)
  } else {
    fail++
    failures.push(name)
    console.log(`  FAIL ${name}${detail ? `：${detail}` : ''}`)
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-speak-selftest-'))
const pageDir = path.join(tmp, 'shared', '资料')
fs.mkdirSync(pageDir, { recursive: true })
const rulesFile = path.join(pageDir, '说话规矩.md')
const wordsFile = path.join(pageDir, '口语词表.md')

const rulesText = [
  '# 说话规矩（米萨）',
  '',
  '> 一处改、每轮自动进提示。',
  '',
  '## 语气',
  '',
  '- 收尾带一个语气词。',
  '',
  '## 长度',
  '',
  '- 一条一两句。',
  '',
  '## 别这么说不（2026-11-30 master 定）',
  '',
  '> 图里那串是 AI 腔。',
  '',
  '- 「这句话稳」→「这话在理」',
  '',
].join('\n')
const wordsText = [
  '# 口语词表',
  '',
  '## 日常词',
  '',
  '- 拉胯 → 不行',
  '',
  '## 生词',
  '',
  '- 网感 → 会玩网上的梗',
  '',
].join('\n')
fs.writeFileSync(rulesFile, rulesText, 'utf8')
fs.writeFileSync(wordsFile, wordsText, 'utf8')

// 用 DSH_WORKSPACE 推路径；清掉会抢先命中的覆盖变量
delete process.env.DSH_SPEAK_HOME
delete process.env.DSH_SPEAK_RULES
delete process.env.DSH_SPEAK_WORDS
delete process.env.DSH_SPEAK_LEXICON
process.env.DSH_WORKSPACE = tmp

const mod = await import('./index.js')
const H = mod._internals

console.log('dsh-speak selftest')

check('路径按 DSH_WORKSPACE 推', H.pageFile('规矩') === rulesFile, H.pageFile('规矩'))
check('词表路径也按工作区推', H.pageFile('词表') === wordsFile, H.pageFile('词表'))

// 1. list
const listed = mod.listPages()
check('list 能同时列两页', listed.ok === true && listed.pages.length === 2)
const rulePage = listed.pages.find((p) => p.page === '规矩')
const wordPage = listed.pages.find((p) => p.page === '词表')
check('list 认出规矩页小节', !!rulePage && rulePage.ok && rulePage.sections.map((s) => s.title).join('|') === '语气|长度|别这么说不（2026-11-30 master 定）')
check('list 认出词表页小节', !!wordPage && wordPage.ok && wordPage.sections.map((s) => s.title).join('|') === '日常词|生词')
check('list 数出每节条数', rulePage.sections[0].count === 1 && rulePage.sections[2].count === 1 && wordPage.sections[0].count === 1)

// 2. show
const shown = mod.showSection({ section: '语气' })
check('show 只给 section 也能定位', shown.ok === true && shown.page === '规矩' && shown.content.includes('收尾带一个语气词'))
const shown2 = mod.showSection({ page: '词表', section: '日常词' })
check('show 能给 page 精确取页', shown2.ok === true && shown2.content.includes('拉胯'))
check('show 找不到小节返回 ok:false', mod.showSection({ section: '不存在的小节' }).ok === false)

// 3. add + 去重
const beforeLines = fs.readFileSync(rulesFile, 'utf8').split('\n').length
const added = mod.addEntry({ page: '规矩', section: '语气', text: '新加一条，试自测。' })
const afterText = fs.readFileSync(rulesFile, 'utf8')
check('add 返回 added:true', added.ok === true && added.added === true)
check('add 真的写进去了', afterText.includes('- 新加一条，试自测。'))
check('add 行数只加一', afterText.split('\n').length === beforeLines + 1)
check('add 加在语气小节里（长度小节之前）', afterText.indexOf('新加一条') < afterText.indexOf('## 长度'))

const dup = mod.addEntry({ page: '规矩', section: '语气', text: '新加一条，试自测。' })
check('add 同内容不重复加', dup.ok === true && dup.added === false && dup.existed === true)
const dupHead = mod.addEntry({ page: '规矩', section: '语气', text: '新加一条，换个说法。' })
check('add 同条目名不重复加', dupHead.ok === true && dupHead.added === false)
check('去重后文件里只有一条', fs.readFileSync(rulesFile, 'utf8').split('新加一条').length - 1 === 1)

// 4. replace 精确替换
const replaced = mod.replaceExact({ page: '词表', from: '拉胯 → 不行', to: '拉胯 → 差点意思' })
check('replace 精确替换成功', replaced.ok === true && replaced.replaced === 1)
check('replace 文件内容真的变了', fs.readFileSync(wordsFile, 'utf8').includes('拉胯 → 差点意思'))
const miss = mod.replaceExact({ page: '词表', from: '压根没有这句', to: '随便' })
check('replace 找不到返回 ok:false', miss.ok === false && /没找到/.test(miss.error || ''))
const multi = mod.replaceExact({ page: '词表', from: ' → ', to: '：' })
check('replace 多处出现不替换', multi.ok === false && multi.count === 2)

// 5. health + 原子写
const h = mod.health()
check('health 两页都在', h.ok === true && h.pages.规矩.exists === true && h.pages.词表.exists === true)
check('health 有行数和最后写入时间', h.pages.规矩.lines > 0 && !!h.pages.规矩.lastWrite)
const tmpLeft = fs.readdirSync(pageDir).filter((f) => f.endsWith('.tmp'))
check('原子写没留临时文件', tmpLeft.length === 0, tmpLeft.join(','))

// 收尾
try {
  fs.rmSync(tmp, { recursive: true, force: true })
} catch {
  // 临时目录删不掉不影响结果
}

console.log(`\n结果：${pass} 过 / ${fail} 挂`)
if (fail > 0) {
  console.log(`挂了：${failures.join('；')}`)
  process.exitCode = 1
}
