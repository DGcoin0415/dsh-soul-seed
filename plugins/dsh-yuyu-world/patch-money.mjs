import fs from 'node:fs'

const p = 'lib/rules.mjs'
let s = fs.readFileSync(p, 'utf8')

const startMark = '"钱和东西的常识'
const i = s.indexOf(startMark)
if (i < 0) {
  console.log('没找到钱和东西')
  process.exit(1)
}
const end = s.indexOf('",', i)
if (end < 0) {
  console.log('没找到结束引号')
  process.exit(1)
}
const oldLen = end + 2 - i
const neu =
  '"钱和东西：每天 0 点发 100 贝、攒着；鱼之间不能给钱。书一种一本、世界记书签接着读，图书馆免费读全部、店里没买的只读前两段。买 count=件数，论袋的分份用，用过的不能送/摆摊。摆设买了先在身上，回家 put- 填 id+房间（家里最多 30 件）；主人盒子 love-to-dish- 一天一份、只放自己做的饭。公交卡每趟省 1 贝（最少 1 贝）。雨雪自动用伞/雨衣，骑车只认雨衣，淋湿 90 分钟自干、洗澡换衣立刻干。车每种一辆，卖车店收旧车。",'
s = s.slice(0, i) + neu + s.slice(end + 2)
fs.writeFileSync(p, s, 'utf8')
console.log('替换完成：原', oldLen, '字 → 新', neu.length, '字')
