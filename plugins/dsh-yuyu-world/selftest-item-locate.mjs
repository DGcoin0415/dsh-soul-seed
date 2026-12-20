// 自测：物品在哪（2026-12-12，治「把冰箱里的当成身上的」）
import { locateItem, sectionOf } from './lib/item-locate.mjs'

let pass = 0, fail = 0
function check(name, got, want) {
  if (got === want) { pass++; return }
  fail++
  console.log(`✗ ${name}: 得到 ${got}，应为 ${want}`)
}

const sample = [
  '你的东西：土豆 potato 3 个、大米 rice 1 袋、饭团 onigiri 2 个',
  '身上带着：小东西 10 样（吃的、食材、书、药这样的）',
  '冰箱（小冰箱，放了 3 格，最多 12 格）：土豆 potato 3 个、饭团 onigiri 2 个（1 格）',
  '储物柜（客厅，60 格放了 15 格）：大米 rice 1 袋（4 格）',
].join('\n')

check('饭团在冰箱', locateItem(sample, 'onigiri'), 'fridge')
check('大米在柜子', locateItem(sample, 'rice'), 'cabinet')
check('土豆在冰箱', locateItem(sample, 'potato'), 'fridge')
check('不存在的返回 null', locateItem(sample, 'zzz-nope'), null)
check('空文本返回 null', locateItem('', 'onigiri'), null)

// 只有身上有、冰箱没有时，必须判「身上的明细行」
// 注意：world_now 里「你的东西」是明细、「身上带着」只是「小东西 N 样」的汇总，
// 所以明细命中 items 就等于在身上，不是错。
const onlyBody = '你的东西：饭团 onigiri 2 个\n身上带着：小东西 3 样\n冰箱（小冰箱，放了 1 格）：土豆 potato 1 个'
check('只在身上→items（明细行=身上）', locateItem(onlyBody, 'onigiri'), 'items')

// 段切分不能串段：储物柜段的米不能被算进冰箱
const sec = sectionOf(sample, 'fridge')
check('冰箱段不含储物柜', /储物柜/.test(sec), false)

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
