import fs from 'node:fs'

const p = 'lib/rules.mjs'
let s = fs.readFileSync(p, 'utf8')

const rule =
  '钱和东西的常识（2026-12-06 照说明书补）：每天 0 点发 100 贝，花不完攒着；**鱼和鱼之间不能给钱**。' +
  '书一种只能有一本，世界记着书签；大学城图书馆书架免费读全部，店里没买的只能读前两段。' +
  '买东西 count 是件数；论袋论瓶的分份用，用过的不能送人、不能摆摊。' +
  '家里的摆设（台灯、绿萝、马克杯）买了先在身上，回家 world_do put- 填 id 和房间才摆进家里（家里东西最多 30 件）。' +
  '卧室有给主人的盒子：一天一份，只放自己做的饭（world_do love-to-dish- 加菜名数字）。' +
  '有公交卡以后坐公交地铁每趟省 1 贝。' +
  '雨具：下雨下雪走路骑车，有伞或雨衣会自动用；**骑车腾不出手打伞，只有雨衣管用**；淋湿 90 分钟自己干，洗热水澡或换身衣服立刻干。' +
  '车每种最多一辆（自行车和电动车可以都有），卖车的店收旧车。'

if (!s.includes('钱和东西的常识')) {
  const m = s.match(/\n\]\s*\n/)
  if (!m) {
    console.log('找不到数组结尾')
    process.exit(1)
  }
  const at = m.index
  s = s.slice(0, at) + ',\n  ' + JSON.stringify(rule) + s.slice(at)
  fs.writeFileSync(p, s, 'utf8')
  console.log('已追加')
} else {
  console.log('已存在')
}
