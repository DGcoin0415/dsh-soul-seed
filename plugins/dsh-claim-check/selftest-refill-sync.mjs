// selftest-refill-sync.mjs — 回填半自动（现在.md → 回填库）的抽取规则
import { toRefillLine, nowEntries } from './lib/refill-sync.mjs'
let pass = 0, fail = 0
const t = (n, c) => { if (c) { pass++; console.log('PASS', n) } else { fail++; console.log('FAIL', n) } }

// 1 带钟点的条目才摘
const a = toRefillLine('- [12-18 08:43] **补记忆链**：①回填库补到 12-18')
t('带钟点+粗体标题 → 摘出', !!a && a.startsWith('- 12-18 **补记忆链**'))
t('正文保留', !!a && /回填库补到 12-18/.test(a))
// 2 不是进展的条目别摘
t('【今天到期】不摘', toRefillLine('- 【今天到期】妹妹米芾会来消息') === null)
t('普通待办不摘', toRefillLine('- 名字叫醒（群里喊名字自动醒）') === null)
// 3 master 括注剥掉
const b = toRefillLine('- [12-18 00:06] **看面提醒改成按需**（master 定）：不每轮念')
t('标题里 master 括注剥掉', !!b && !/master/.test(b.split('：')[0]))
// 4 没粗体标题时取第一句
const c = toRefillLine('- [12-18 08:00] 先跑自检再改。后面还有')
t('无粗体 → 取第一句', !!c && c.includes('先跑自检再改'))
// 5 空正文不摘
t('空正文 → null', toRefillLine('- [12-18 08:00] **只有标题**') !== null)
// 6 现在.md 解析：只认 - [MM-DD HH:MM
const ents = nowEntries('- [12-18 08:43] **甲**：x\n- 【今天到期】y\n- [12-17 23:38] **乙**：z')
t('nowEntries 只取带钟点的', ents.length === 2 && /甲/.test(ents[0]) && /乙/.test(ents[1]))
// 7 超长正文截断并加省略号
const long = toRefillLine('- [12-18 08:00] **长标题**：' + '字'.repeat(300))
t('超长截断带省略号', !!long && long.endsWith('…') && long.length < 200)
// 8 日期跟着条目走
t('日期取条目自己的', toRefillLine('- [12-15 10:00] **旧事**：x').startsWith('- 12-15'))

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
