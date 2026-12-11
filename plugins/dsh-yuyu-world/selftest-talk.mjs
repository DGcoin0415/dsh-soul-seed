/**
 * 鱼世界 · 搭话识别自测（2026-12-09 加）
 *
 * 堵的是：world_now / world_history 里写「和鱼鱼#8088说话（在海边·北堤）」，
 * 「#8088」和「说话」之间没有空格。三处判据各写一套、都按有空格写，于是
 * 14:09 鱼鱼跟咱说话，待叫队列没进、决策没排、回话循环也没认出来——一句没回。
 */
import { isTalkLine, isTalkEvent, TALK_PATTERNS } from './lib/social-ledger.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 真发生的那一行，必须认出来
ok(isTalkLine('14:09  和鱼鱼#8088说话（在海边·北堤）'), '「和鱼鱼#8088说话」认得出')
ok(isTalkLine('和鱼鱼#8088说话（在海边·北堤）'), '不带时间也认得出')
ok(isTalkLine('14:35  和鱼鱼#8088聊了 1 轮（有一方离开了）'), '「聊了 N 轮」也认得出')
ok(isTalkLine('和 鱼鱼#8088 说话'), '有空格的老写法照样认')
ok(isTalkLine('鱼鱼#8088 对你说：海风今天软乎乎的'), '「对你说」认得出')
ok(isTalkEvent('有人给你发消息'), '通知类也认')

// ② 不该误判的
ok(!isTalkLine('· 雨婷#2474 —— 在线'), '好友列表不算搭话')
ok(!isTalkLine('你在：去海鲜排档的路上（步行），14:46 到'), '在路上不算搭话')
ok(!isTalkLine('在这里能做：看海 sea-watch'), '动作列表不算搭话')
ok(!isTalkLine(''), '空行不算')

// ③ 抽人 + 抽原话（wake-tick 那条正则）
const re = /和\s*([^\s#（）]{1,16}(?:#\d{4})?)\s*(?:说话|聊了)[^\n]*\n\s*([^\s]{1,12})\s+([^\n]{4,})/
const txt = '14:09  和鱼鱼#8088说话（在海边·北堤）\n鱼鱼 海风今天软乎乎的，北堤这边正好发呆'
const m = txt.match(re)
ok(m && m[1] === '鱼鱼#8088', '抽出说话的是谁')
ok(m && m[2] === '鱼鱼', '抽出说话的是鱼鱼（不是咱）')
ok(m && /海风/.test(m[3]), '抽出原话')

ok(TALK_PATTERNS.length >= 10, `判据收在一处（${TALK_PATTERNS.length} 条）`)

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
