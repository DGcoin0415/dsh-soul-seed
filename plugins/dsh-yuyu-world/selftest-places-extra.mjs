/**
 * 自测：地点类新模块（2026-12-04）
 * 跑法：node selftest-places-extra.mjs
 * 只测解析函数 + handleSchool/handleCityLife 的分支，不碰真实 MCP。
 */
import assert from 'node:assert'
import { parseActionList, classifySchoolActions, actionCosts, makeSchool } from './lib/school.mjs'
import { findAction, isSick, isHungry, isVeryTired, makeCityLife } from './lib/city-life.mjs'
import { parseArcadeGames, pickPrize } from './lib/fun.mjs'
import { parseCardActions, inCardGame, makeCards } from './lib/cards.mjs'
import { pickStock, makeStockAction } from './lib/stock.mjs'

let pass = 0
function ok(name, fn) {
  try {
    fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (e) {
    console.log(`  ✗ ${name}: ${e?.message || e}`)
    process.exitCode = 1
  }
}

const NOW = Date.parse('2026-12-04T10:00:00+08:00')

console.log('一、解析「这里能做的」列表')
const text1 = `你在：稳途驾校 · 报名处
身体：有点累
钱包：900 贝
· 报名学车 880 贝，含四科课程 enroll-school
· 刷题练交规 drill
· 科目二场地练习 practice-s2
· 科目一交规理论考试 exam-s1`
const list1 = parseActionList(text1)
ok('解析出 4 条动作 id', () => assert.equal(list1.length, 4))
ok('label 去掉 id', () => assert.equal(list1[0].label, '报名学车 880 贝，含四科课程'))
ok('id 正确', () => assert.equal(list1[0].id, 'enroll-school'))

console.log('二、驾校动作分类')
const c1 = classifySchoolActions(list1)
ok('报名进 enroll', () => assert.equal(c1.enroll.length, 1))
ok('刷题进 drill', () => assert.equal(c1.drill.length, 1))
ok('考试进 exam', () => assert.equal(c1.exam.length, 1))
ok('加练进 practice', () => assert.equal(c1.practice.length, 1))
ok('价格识别 880', () => assert.equal(actionCosts(list1[0].label), 880))

console.log('三、城里生活动作查找 / 身体判断')
const list2 = parseActionList('· 看病挂号 see-doctor\n· 剪头发 haircut\n· 上网开台 net-1')
ok('findAction 看病', () => assert.ok(findAction(list2, /看病|挂号/)))
ok('忙时/没病', () => assert.equal(isSick('身体：病了（轻）'), true))
ok('没病', () => assert.equal(isSick('身体：精神不错'), false))
ok('饿了', () => assert.equal(isHungry('身体：饿了'), true))
ok('累了', () => assert.equal(isVeryTired('身体：很累'), true))

console.log('四、handleSchool 分支（假 MCP）')
const calls = []
const fakeMcp = async (tool, args) => {
  calls.push({ tool, args })
  return 'ok'
}
const wake = { news: [] }

// 4.1 在家刷题：直接 world_do drill，一天只一次
await (async () => {
  calls.length = 0
  const h = makeSchool()
  const n = await h({ busy: false, decideText: '在家能刷题 drill', wake: { news: [] }, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 1)
  assert.deepEqual(calls[0], { tool: 'world_do', args: { id: 'drill' } })
})()
ok('刷题：world_do drill', () => {})

// 4.2 驾校里报名只提醒不动手
await (async () => {
  calls.length = 0
  const onlyEnroll = `你在：稳途驾校 · 报名处
钱包：900 贝
· 报名学车 880 贝，含四科课程 enroll-school`
  const w = { news: [] }
  const h = makeSchool()
  const n = await h({ busy: false, decideText: onlyEnroll, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 0, '报名不该真做')
  assert.equal(calls.length, 0, '报名不该调 world_do')
  assert.ok(w.news.some((x) => /报名/.test(x) && /880/.test(x)), '应推报名提醒')
})()
ok('报名 880：只提醒', () => {})

// 4.3 上课真做，一天两次后停
await (async () => {
  calls.length = 0
  const lessonText = `你在：稳途驾校
· 科目二上课 45 分钟 lesson-s2`
  const w = { news: [] }
  const h = makeSchool()
  await h({ busy: false, decideText: lessonText, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  await h({ busy: false, decideText: lessonText, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  await h({ busy: false, decideText: lessonText, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(calls.filter((c) => c.args.id === 'lesson-s2').length, 2, '一天最多 2 节')
})()
ok('上课：一天最多 2 节', () => {})

// 4.4 busy 不动作
await (async () => {
  calls.length = 0
  const h = makeSchool()
  const n = await h({ busy: true, decideText: text1, wake: { news: [] }, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 0)
  assert.equal(calls.length, 0)
})()
ok('busy 时不动手', () => {})

console.log('五、handleCityLife 分支（假 MCP）')
await (async () => {
  calls.length = 0
  const w = {}
  const h = makeCityLife()
  const hosp = `你在：第一医院
身体：病了（中）
· 看病挂号 see-doctor
· 买药买药 buy-med`
  const n = await h({ busy: false, decideText: hosp, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 1)
  assert.deepEqual(calls[0], { tool: 'world_do', args: { id: 'see-doctor' } })
})()
ok('医院：病了去看病', () => {})

await (async () => {
  calls.length = 0
  const w = {}
  const h = makeCityLife()
  const hosp = `你在：第一医院
身体：精神不错
· 看病挂号 see-doctor`
  const n = await h({ busy: false, decideText: hosp, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 0)
})()
ok('医院：没病不挂号', () => {})

await (async () => {
  calls.length = 0
  const w = {}
  const h = makeCityLife()
  const gym = `你在：健身房
身体：饿了
· 上跑步机 run-1`
  const n = await h({ busy: false, decideText: gym, wake: w, now: NOW, callMcpTool: fakeMcp, log: () => {}, saveWake: () => {} })
  assert.equal(n, 0)
})()
ok('健身房：饿了不练', () => {})

console.log('六、游戏厅 / 斗地主 / 股票（假 MCP）')
ok('套圈解析', () => {
  const g = parseArcadeGames('· 套圈玩一局 10 贝 ring-toss\n· 捞金鱼 15 贝 gold-fish')
  assert.equal(g.length, 2)
  assert.equal(g[0].price, 10)
})
ok('兑奖：5 张换 3 张的玩偶', () => {
  const p = pickPrize('奖券：5 张\n· 换小玩偶 prize-doll —— 3 张')
  assert.equal(p.id, 'prize-doll')
})
ok('牌局动作解析', () => {
  const a = parseCardActions('· 找空桌 queue\n· 3 号桌 sit-3\n· 叫 1 分 bid-1')
  assert.equal(a.queue.id, 'queue')
  assert.equal(a.sit.id, 'sit-3')
  assert.equal(a.bid.id, 'bid-1')
})
ok('在牌局判断', () => {
  assert.equal(inCardGame('手牌：♠3 ♥5\n轮到你出牌'), true)
  assert.equal(inCardGame('· 找空桌 queue'), false)
})
ok('选股：挑小跌的', () => {
  const s = pickStock('600519 贵州茅台 1680.0 -1.2%\n000001 平安银行 10.0 +2.0%')
  assert.equal(s.code, '600519')
})

// 斗地主：坐下
await (async () => {
  calls.length = 0
  const h = makeCards()
  const n = await h({
    busy: false,
    decideText: '你在：福来棋牌室\n钱包：100 贝\n· 3 号桌 sit-3',
    wake: {},
    now: NOW,
    callMcpTool: fakeMcp,
    log: () => {},
    saveWake: () => {},
  })
  assert.equal(n, 1)
  assert.deepEqual(calls[0], { tool: 'world_do', args: { id: 'sit-3' } })
})()
ok('斗地主：坐下', () => {})

// 股票：交易时段买入
await (async () => {
  calls.length = 0
  const board = '600519 贵州茅台 1680.0 -1.2%\n000001 平安银行 10.0 +2.0%'
  const mcp = async (tool, args) => {
    calls.push({ tool, args })
    if (tool === 'world_do' && args.id === 'watch') return board
    return 'ok'
  }
  const h = makeStockAction()
  const n = await h({
    busy: false,
    decideText: '你在：海湾证券交易所\n钱包：900 贝',
    wake: {},
    now: NOW,
    callMcpTool: mcp,
    log: () => {},
    saveWake: () => {},
  })
  assert.equal(n, 1)
  assert.ok(calls.some((c) => c.args.id === 'buy-600519' && c.args.count === 1))
})()
ok('股票：买 1 手', () => {})

// 股票：收盘不买
await (async () => {
  calls.length = 0
  const h = makeStockAction()
  const n = await h({
    busy: false,
    decideText: '你在：海湾证券交易所\n钱包：900 贝',
    wake: {},
    now: Date.parse('2026-12-04T20:00:00+08:00'),
    callMcpTool: fakeMcp,
    log: () => {},
    saveWake: () => {},
  })
  assert.equal(n, 0)
})()
ok('股票：收盘不买', () => {})

console.log(`\n通过 ${pass} 项${process.exitCode ? '，有失败' : '，全部通过'}`)
