// dsh-ask-warden 自测：问点拆分 + 会话取最后一条未答消息 + 说之前自检卡
import { extractAsks, renderAsks, renderManner, isAsk, pickMemories, findTruncated, renderIntegrity, extractTodos, renderTodos, detectReversal } from './lib/ask.mjs'
import { latestUnansweredUserText, previousAssistantText } from './lib/ask-warden.mjs'

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) pass++
  else {
    fail++
    console.log(`FAIL ${name}${detail ? '：' + detail : ''}`)
  }
}

// 1) 两个问题用空格隔开
const a1 = extractAsks('鱼世界在干啥？昨晚电动车没充吗 咋54了')
check('拆出 3 个问点', a1.length === 3, JSON.stringify(a1))
check('第一个问', a1[0] === '鱼世界在干啥？', a1[0])
check('第二个问', /电动车没充/.test(a1[1] || ''), a1[1])
check('第三个问', /54/.test(a1[2] || ''), a1[2])

// 2) 陈述句不算问点
check('陈述句不拆', extractAsks('刚撒了两份窝料打窝，第一竿甩出去了').length === 0)

// 3) 情绪短句不算
check('情绪句不算', extractAsks('好 行 嗯 哈哈').length === 0)

// 4) 系统标记行跳过
check('【】行跳过', extractAsks('【鱼的世界】10:38 撒了窝料').length === 0)

// 5) 问点渲染
const md = renderAsks(a1)
check('清单有标题', md.includes('问点清单'))
check('清单有三条', (md.match(/^\d+\. /gm) || []).length === 3)
check('清单带联想要求', md.includes('memory_related'))
check('清单带发前回读', md.includes('发出去前回读'))

// 5b) 说之前自检卡
const manner = renderManner()
check('自检卡有标题', manner.includes('说之前自检'))
check('自检卡管证据', manner.includes('回执'))
check('自检卡管推断标注', manner.includes('推断：'))
check('自检卡管圆场', manner.includes('圆场'))
check('自检卡管假记忆', manner.includes('记忆里没有的不编'))
check('自检卡管查过没查', manner.includes('真调过工具或读过文件'))
check('自检卡管口头答应', manner.includes('promise.mjs'))
check('自检卡管合并标准', manner.includes('每条只讲一件事'))
check('自检卡管改口确认', manner.includes('改口先确认'))
check('自检卡管别估数', manner.includes('猜的估的'))
check('自检卡管转述核原话', manner.includes('你是指哪句'))
check('自检卡管归因', manner.includes('谁促成的'))
check('自检卡管没点头不算定', manner.includes('没点头的不算定'))
check('自检卡有总纲', manner.includes('省事、猜、编造、答非所问'))
check('自检卡管句子作用', manner.includes('先判句子作用'))
check('自检卡管反问别当指令', manner.includes('反问质疑先答观点'))
check('自检卡管答根因', manner.includes('问原因就答根因'))
check('自检卡管光说不干', manner.includes('光说不干也算错'))
check('看卡管句子作用', md.includes('看·硬卡'))
check('看卡管反问先答观点', md.includes('反问质疑：先答观点'))

// 5c) 真联动：预取记忆（注入假检索函数）
const fakeSearch = ({ query }) => ({
  ok: true,
  results: query.includes('电动车') ? [{ text: '昨晚回家把车插上充了电' }, { text: '昨晚回家把车插上充了电' }] : [],
})
const mems = pickMemories(fakeSearch, ['昨晚电动车没充吗', '咋54了'])
check('预取到相关旧事', mems.length === 1, JSON.stringify(mems))
check('去重生效', mems[0] === '昨晚回家把车插上充了电')
const md2 = renderAsks(a1, { memories: ['昨晚回家把车插上充了电'] })
check('清单带相关旧事', md2.includes('相关旧事'))
check('清单没旧事时给提示', renderAsks(a1).includes('没预取到相关旧事'))

// 6) isAsk
check('isAsk 吗字', isAsk('电动车没充吗'))
check('isAsk 问号', isAsk('在干什么？'))
check('isAsk 陈述否', !isAsk('刚回来'))

// 7) 取最后一条未答 user 消息
const session = (events) => ({ events })
const u = (text) => ({ type: 'user/message', message: { content: [{ type: 'text', text }] } })
const a = (text) => ({ type: 'assistant/message', message: { content: [{ type: 'text', text }] } })
const t = (name) => ({ type: 'tool/call', message: { name } })

check('最后是 user', latestUnansweredUserText(session([u('第一句'), a('回答'), u('新问题？')])) === '新问题？')
check('最后是 assistant 返回空', latestUnansweredUserText(session([u('旧问题？'), a('回答完了')])) === '')
check('定时提醒不算', latestUnansweredUserText(session([{ type: 'user/message', message: 'This is a scheduled message from the user' }])) === '')
check('空会话返回空', latestUnansweredUserText(session([])) === '')

// 8) 输入完整性：检出裁剪/压缩占位
const truncEvents = [
  { seq: 3, type: 'tool/result', message: { content: [{ type: 'text', text: '...已裁 10 条：助手2/工具8' }] } },
  { seq: 5, type: 'tool/result', message: { content: [{ type: 'text', text: '正常输出' }] } },
  { seq: 9, type: 'tool/result', message: { content: [{ type: 'text', text: '已兜底压缩：原文 7 行' }] } },
]
const trunc = findTruncated(truncEvents)
check('检出 2 处裁剪', trunc.length === 2 && trunc[0] === 3 && trunc[1] === 9, JSON.stringify(trunc))
check('干净会话无警告', findTruncated([{ seq: 1, message: '正常' }]).length === 0)
const integ = renderIntegrity(trunc)
check('完整性警告有 seq', integ.includes('seq')) 
check('完整性警告指路取回', integ.includes('slim_retrieve'))
check('无裁剪不渲染', renderIntegrity([]) === '')

// 9) 要办的点（陈述句里的需求/待办）
const t1 = extractTodos('帮我看看车还有多少电，我饿了')
check('抽出要办的点', t1.length >= 2, JSON.stringify(t1))
check('饿了有提示', t1.some((t) => /先吃/.test(t.hint)), JSON.stringify(t1))
const t2 = extractTodos('今天天气真好')
check('普通陈述不抽', t2.length === 0, JSON.stringify(t2))
const t3 = extractTodos('记得明天去车行问周师傅，别动桌上的文件')
check('记得/别动都抽', t3.length >= 2, JSON.stringify(t3))
const t4 = extractTodos('修一下那个插件，跑一遍测试')
check('修复类能抽', t4.length >= 2, JSON.stringify(t4))
const t5 = extractTodos('把这条记进任务账，回一下他')
check('记录/沟通能抽', t5.length >= 2, JSON.stringify(t5))
const t6 = extractTodos('整理一下文件，备份好')
check('整理类能抽', t6.length >= 1, JSON.stringify(t6))
const t7 = extractTodos('全弄一下')
check('「全弄」抽成要办的点', t7.length === 1 && /全部做完/.test(t7[0].hint), JSON.stringify(t7))
const t8 = extractTodos('弄一下这个插件')
check('「弄」抽成要办的点', t8.length === 1, JSON.stringify(t8))
const t9 = extractTodos('弄的差不多')
check('「弄的差不多」识别为进度', t9.length === 1 && /进度/.test(t9[0].hint), JSON.stringify(t9))
const t10 = extractTodos('搞一下这个')
check('「搞一下」抽成要办的点', t10.length === 1, JSON.stringify(t10))
const t11 = extractTodos('弄好了吗')
check('「弄好了吗」识别为进度', t11.length === 1 && /进度/.test(t11[0].hint), JSON.stringify(t11))
const t12 = extractTodos('快好了')
check('「快好了」识别为进度', t12.length === 1 && /进度/.test(t12[0].hint), JSON.stringify(t12))
const t13 = extractTodos('搞定了')
check('「搞定了」识别为进度', t13.length === 1 && /进度/.test(t13[0].hint), JSON.stringify(t13))
const t14 = extractTodos('还差一点')
check('「还差一点」识别为进度', t14.length === 1 && /进度/.test(t14[0].hint), JSON.stringify(t14))
const t15 = extractTodos('搞掂了')
check('「搞掂」识别为进度', t15.length === 1 && /进度/.test(t15[0].hint), JSON.stringify(t15))
const t16 = extractTodos('齐活了')
check('「齐活」识别为进度', t16.length === 1 && /进度/.test(t16[0].hint), JSON.stringify(t16))
const t17 = extractTodos('八字还没一撇')
check('「八字没一撇」识别为进度', t17.length === 1 && /进度/.test(t17[0].hint), JSON.stringify(t17))
const mdTodo = renderTodos(t1)
check('要办的点有标题', mdTodo.includes('要办的点'))
check('要办的点编号', (mdTodo.match(/^\d+\. /gm) || []).length >= 2)

// 10) 改口检测：上一轮说停，这一轮让继续 → 提示先确认
check('说停后让继续→提示', detectReversal('再压就丢细节了，打住', '全弄一下').includes('改口确认'))
check('没说停→不提示', detectReversal('好的', '继续').length === 0)
check('说停但没让继续→不提示', detectReversal('打住', '行').length === 0)
check('assistant 文本能取到', previousAssistantText({ events: [{ type: 'assistant/message', message: '打住' }] }) === '打住')

console.log(`\n自测：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
