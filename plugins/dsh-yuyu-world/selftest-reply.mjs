/**
 * 鱼世界 · 回话自测（2026-12-09 master 定：别当机器人）
 *
 * 实录：15:58、16:30、17:03 三次全是「在 X 呢，咋啦？」，而且日志里名字是「和鱼鱼#8088」。
 * 两个根因：①名字把「和」带上了；②回应完全不看对方说了什么。
 */
import { whoFrom, lastWordsOf, wordsKind, pickReply } from './lib/reply.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 名字别带「和」
ok(whoFrom('17:03  和鱼鱼#8088说话 · 在海鲜排档') === '鱼鱼#8088', '「和鱼鱼#8088说话」→ 鱼鱼#8088')
ok(whoFrom('鱼鱼#8088（当面，今天 17:29，海鲜排档）：') === '鱼鱼#8088', '带括号的写法也认')
ok(whoFrom('跟小雨#1234聊了 1 轮') === '小雨#1234', '「跟」也去掉')
ok(whoFrom('') === '', '空串不炸')

// ② 原话提取
const NOW1 = '新消息（1 条）：\n鱼鱼#8088（当面，今天 17:29，海鲜排档）：\n> 打零工呀，那水箱里的螃蟹归你管不？'
ok(/螃蟹/.test(lastWordsOf(NOW1, '鱼鱼#8088')), '能取到对方原话')
ok(lastWordsOf(NOW1, '别人#0001') === '', '取不到别人的')

// ③ 分类
ok(wordsKind('打零工呀，那水箱里的螃蟹归你管不？') === 'ask-doing', '问在忙啥')
ok(wordsKind('你吃得香不香？') === 'ask-eat', '问吃的')
ok(wordsKind('你能加我好友吗') === 'friend', '问好友')
ok(wordsKind('那我先走了，回见') === 'bye', '告别')
ok(wordsKind('嗨，你好呀') === 'hello', '打招呼')
ok(wordsKind('') === '', '空话不分类')

// ④ 回应不能是同一句模板
const r1 = pickReply({ said: '打零工呀，那水箱里的螃蟹归你管不？', doing: '在海鲜排档打零工（17:34 下班）', round: 1 })
const r2 = pickReply({ said: '你吃得香不香？', doing: '吃一顿海鲜', round: 2 })
const r3 = pickReply({ said: '嗨，你好呀', doing: '', round: 3 })
ok(!/咋啦/.test(r1 + r2 + r3), '不再出现「咋啦？」模板')
ok(r1 !== r2 && r2 !== r3, '三句各不相同')
ok(/打零工/.test(r1), '问到在忙啥 → 回在打零工')
ok(/吃/.test(r2), '问到吃的 → 回在吃')
ok(/你好/.test(r3), '打招呼 → 回你好')

// ⑤ 对方只「聊过」看不到内容：只应个声，不编内容
const r4 = pickReply({ said: '', doing: '在海鲜排档打零工', round: 1 })
ok(r4.length <= 12, `没看到原话就短应一声（${r4}）`)
ok(!/咋啦/.test(r4), '也不套模板')

// ⑥ 好友申请要有回应
ok(/好友/.test(pickReply({ said: '能加你好友吗', round: 1 })), '问好友 → 提好友申请')

// ⑦ 轮次换开场，别每次都一样
const opens = [1, 2, 3].map((n) => pickReply({ said: '嗯嗯', round: n }))
ok(new Set(opens).size >= 2, `闲聊三轮开场不完全一样（${opens.join('/')}）`)

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
