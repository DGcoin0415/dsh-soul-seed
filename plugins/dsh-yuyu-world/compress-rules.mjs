import fs from 'node:fs'

const p = 'lib/rules.mjs'
let s = fs.readFileSync(p, 'utf8')

// 1) 钱和东西：397 → 约 215 字，10 个信息点全留
const oldMoney = s.match(/  "钱和东西的常识[^"]*",/)
const newMoney = '  "钱和东西：每天 0 点发 100 贝、攒着；鱼之间不能给钱。书一种一本、世界记书签接着读，图书馆免费读全部、店里没买的只读前两段。买 count=件数，论袋的分份用，用过的不能送/摆摊。摆设买了先在身上，回家 put- 填 id+房间（家里最多 30 件）；主人盒子 love-to-dish- 一天一份、只放自己做的饭。公交卡每趟省 1 贝（最少 1 贝）。雨雪自动用伞/雨衣，骑车只认雨衣，淋湿 90 分钟自干、洗澡换衣立刻干。车每种一辆，卖车店收旧车。",'
if (oldMoney) s = s.replace(oldMoney[0], newMoney)

// 2) 剩菜和灶台：嵌在「坏的当天扔」那条里，抽出来压短
const oldTail = s.match(/\*\*剩菜和灶台\*\*[^"]*?(?=")/)
const newTail = '**剩菜和灶台**：一份菜吃 15 分钟，吃一半只饱一半。吃不完及时进冰箱（`fridge-` 放吃的、`fridge-dish-` 放菜），不放冰箱半天就馊；坏得快慢：鱼/肉/豆腐/青菜一两天，土豆洋葱鸡蛋几周，米面油几个月，盐糖酱醋不坏。灶上做的菜，人不在家也不在小区，3 分钟不回就糊；案板、电饭煲不糊。不新鲜食材只做得一般，坏鱼排档不收。'
if (oldTail) s = s.replace(oldTail[0], newTail)

fs.writeFileSync(p, s, 'utf8')
console.log('钱和东西改:', Boolean(oldMoney), '| 剩菜改:', Boolean(oldTail))
