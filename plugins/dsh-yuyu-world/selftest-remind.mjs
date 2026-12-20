// remind.mjs 自测（2026-12-13）：统一出口的去重/排序/截断
import { PRI, remind, flushNews, compactNews } from './lib/remind.mjs'

let pass = 0, fail = 0
function t(name, ok) { if (ok) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

// 1. 基本推送
let w = { news: [] }
t('推一条成功', remind(w, { kind: 'test', text: 'hello', key: 'k1' }) === true)
t('news 有一条', w.news.length === 1)

// 2. 同 key 冷却期内去重
t('同 key 被挡', remind(w, { kind: 'test', text: 'hello again', key: 'k1' }) === false)
t('news 还是一条', w.news.length === 1)

// 3. 不同 key 可推
t('不同 key 能推', remind(w, { kind: 'test', text: 'second', key: 'k2' }) === true)

// 4. 文案相同被挡（防不同 key 说同一句）
let w2 = { news: [] }
remind(w2, { kind: 'a', text: '电量只剩 21%，先充', key: 'a1' })
t('同文案不同 key 被挡', remind(w2, { kind: 'b', text: '电量只剩 21%，先充', key: 'b1' }) === false)

// 5. 排序：pri 小的在前
let w3 = { news: [] }
remind(w3, { kind: 'low', pri: PRI.LOW, text: '衣服脏了', key: 'c1' })
remind(w3, { kind: 'urgent', pri: PRI.URGENT, text: '班上来活了', key: 'c2' })
remind(w3, { kind: 'mid', pri: PRI.HIGH, text: '电量低', key: 'c3' })
const lines = flushNews(w3, 10)
t('紧急排第一', lines[0] === '班上来活了')
t('高优先级第二', lines[1] === '电量低')
t('低优先级最后', lines[2] === '衣服脏了')

// 6. 截断：只留最重要的
const cut = flushNews(w3, 2)
t('截断留 2 条', cut.length === 2 && cut[0] === '班上来活了')

// 7. 兼容老格式（纯字符串）
let w4 = { news: ['老格式一条'] }
const old = flushNews(w4, 5)
t('老格式能读', old.length === 1 && old[0] === '老格式一条')

// 8. compactNews 就地压平
let w5 = { news: [] }
remind(w5, { kind: 'x', pri: 1, text: 'A', key: 'd1' })
remind(w5, { kind: 'y', pri: 9, text: 'B', key: 'd2' })
const comp = compactNews(w5, 5)
t('compact 后是纯字符串', typeof w5.news[0] === 'string')
t('compact 有序', comp[0] === 'A' && comp[1] === 'B')

// 9. 空文本不推
let w6 = { news: [] }
t('空文本不推', remind(w6, { kind: 'z', text: '   ', key: 'e1' }) === false)

// 10. 冷却可自定义（0 = 不冷却）
let w7 = { news: [] }
remind(w7, { kind: 'n', text: 'X', key: 'f1', cooldownMs: 0 })
t('冷却 0 可再推（文案不同）', remind(w7, { kind: 'n', text: 'Y', key: 'f1', cooldownMs: 0 }) === true)

console.log(`\n${pass}/${pass + fail} 通过`)
if (fail) process.exit(1)
