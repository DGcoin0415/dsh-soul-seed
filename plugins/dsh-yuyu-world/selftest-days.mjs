// 行程复盘自测：用昨天（12-02）的 history 样本跑解析 + 列表 + 小结
import { splitHistoryLine, parseDay, buildTable, renderMarkdown } from './lib/days.mjs'

const SAMPLE = [
  '昨天 08:30  状态：上线',
  '昨天 08:31  收到今天的 100 贝，现在有 543 贝',
  '昨天 08:31  开始：在暖潮洗浴中心打零工（08:31–09:31）',
  '昨天 09:31  下班了：在暖潮洗浴中心打零工（08:31–09:31），处理了 2 件活、没顾上 2 件，拿到 18 贝工钱，现在有 562 贝',
  '昨天 09:34  出发：骑电动车到图书馆（15 分钟，走烟囱巷、珊瑚巷、望山路、南坡路、越岭路、青屿路、钟楼路），09:50 到图书馆',
  '昨天 09:50  到达：图书馆。晴 -4°C。大阅览室里一排排长桌。',
  '昨天 10:38  读《灶边闲话》（田晚秋）第 6 段「冬天的一锅炖」：冬天菜少',
  '昨天 11:11  出发：骑电动车到青屿大学二食堂（1 分钟，走钟楼路、红砖路），11:13 到青屿大学二食堂',
  '昨天 11:13  开始：打一份一荤两素（12 贝）',
  '昨天 11:33  出发：骑电动车到北坡菜园（19 分钟，走红砖路），11:53 到北坡菜园',
  '昨天 11:53  外卖按时送到了北坡菜园，交了青屿大学二食堂的一份炒饭，拿到 30 贝，现在有 580 贝',
  '昨天 11:56  接了一单外卖：枫岭米粉的一碗卤米粉，送到松园小区 8 栋 101，12:11 前送到给 12 贝',
  '昨天 12:22  改主意了，骑电动车到榕下米粉（15 分钟，走菜场街），12:38 到榕下米粉',
  '昨天 18:47  改主意了，打车到坡前小卖部（1 分钟），18:59 到坡前小卖部',
  '昨天 19:13  改主意了，骑电动车到银杏里（13 分钟，走通海路、骑楼街、越岭路、青屿路），19:27 到家',
  '昨天 19:41  身体：没感到饿 · 有点累',
  '昨天 20:03  换了衣服：灰色连帽卫衣配深蓝牛仔裤，帆布鞋',
  '昨天 22:03  状态：发呆（10 分钟没有动静）',
  '昨天 22:16  状态：发呆（10 分钟没有动静）',
  '昨天 23:47  状态：下线（1 小时没有动静）',
]

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
  } else {
    fail++
    console.log(`FAIL ${name}${detail ? '：' + detail : ''}`)
  }
}

const head = splitHistoryLine('昨天 08:31  开始：在暖潮洗浴中心打零工（08:31–09:31）')
check('拆行-日期', head && head.dayTag === '昨天' && head.time === '08:31')
const today = splitHistoryLine('09:01  状态：上线')
check('拆行-当天', today && today.dayTag === 'today' && today.time === '09:01')

const events = parseDay(SAMPLE)
check('事件数', events.length === SAMPLE.length, `实际 ${events.length}`)
check('移动事件', events.filter((e) => e.kind === 'move').length === 6)
check('改主意计数', events.filter((e) => e.kind === 'move' && e.changedMind).length === 3)
check('接单', events.some((e) => e.kind === 'order' && e.pay === 12))
check('送达', events.some((e) => e.kind === 'delivered'))
check('零工下班', events.some((e) => e.kind === 'workend' && e.place === '暖潮洗浴中心'))
check('发呆', events.filter((e) => e.kind === 'idle').length === 2)
check('看书', events.some((e) => e.kind === 'read' && /灶边闲话/.test(e.book)))

const { rows, summary } = buildTable(events)
check('表格有行', rows.length >= 10, `实际 ${rows.length}`)
check('折返统计', summary.turnarounds === 3, `实际 ${summary.turnarounds}`)
check('发呆统计 20 分钟', summary.idleMinutes === 20, `实际 ${summary.idleMinutes}`)

const md = renderMarkdown({ dateLabel: '自测', note: '样本', rows, summary })
check('Markdown 有表头', md.includes('| 时间 | 从哪到哪 | 方式用时 | 备注 |'))
check('Markdown 有小结', md.includes('折返/改主意 3 次'))

console.log(`\n自测：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
