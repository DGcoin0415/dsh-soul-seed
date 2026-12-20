// 自测：判动没动（只看位置/在路上，不看「在做」栏）
import { hasMoved, sentButNotMoved, placeOf, onRoadOf } from './lib/move-check.mjs'

let pass = 0, fail = 0
function check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return }
  fail++
  console.log(`✗ ${name}: 得到 ${JSON.stringify(got)}，应为 ${JSON.stringify(want)}`)
}

const A = '你在：银杏里楼下\n在做：在小区里转一圈'
const B = '你在：家 · 客厅\n在做：在银杏树下的长椅上坐一会儿'
const C = '你在：去榕下米粉的路上\n在做：在小区里转一圈'
const D = '你在：银杏里楼下\n在做：在小区里转一圈（12:00 结束）'

check('位置名', placeOf(A), '银杏里楼下')
check('在路上', onRoadOf(C), true)
check('位置变了算动', hasMoved(A, B), true)
check('位置没变、只在路上算动', hasMoved(A, C), true)
check('位置没变、都不在路上=没动', hasMoved(A, D), false)
check('「在做」变了但位置没变=没动', hasMoved(A, D), false)
check('没动会被标出来', sentButNotMoved(A, D), true)
check('动了不标', sentButNotMoved(A, B), false)
check('空文本不算动', hasMoved('', B), false)

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
