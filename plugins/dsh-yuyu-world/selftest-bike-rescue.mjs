import { bikeRescue, RESCUE } from './lib/bike-rescue.mjs'

let pass = 0
let fail = 0
const ok = (c, name) => { if (c) { pass++ } else { fail++; console.log('FAIL ' + name) } }

// 今天那单：时限 60，步行 83，取车 3，骑车（举例 25）
let r = bikeRescue({ limitMin: 60, walkMin: 83, walkToBikeMin: 3, rideMin: 25 })
ok(r.kind === RESCUE.VIABLE, '取车 3 + 骑 25 = 28 分钟，能救回来')
ok(/赶得上/.test(r.why), '理由里要说赶得上')

// 骑车也来不及
r = bikeRescue({ limitMin: 30, walkMin: 83, walkToBikeMin: 3, rideMin: 40 })
ok(r.kind === RESCUE.HOPELESS, '取车+骑也超过时限 → 放弃')
ok(/不接/.test(r.why), '理由里要说不接')

// 步行本来就来得及，别折腾
r = bikeRescue({ limitMin: 60, walkMin: 10 })
ok(r.kind === RESCUE.NOT_NEEDED, '步行就够 → 不用取车')

// 不知道骑车多久 → 必须去查，不许拍脑袋
r = bikeRescue({ limitMin: 60, walkMin: 83, walkToBikeMin: 3 })
ok(r.kind === RESCUE.UNKNOWN, '缺骑车时间 → unknown，先去查')
ok(r.totalMin === null, 'unknown 不给总时间')

// 连车在哪都不知道
r = bikeRescue({ limitMin: 60, walkMin: 83 })
ok(r.kind === RESCUE.UNKNOWN, '不知道车在哪 → unknown')

// 余量边界：正好卡在时限上（步行 58 + 余量 5 = 63 > 60 → 步行不行）
r = bikeRescue({ limitMin: 60, walkMin: 58 })
ok(r.kind === RESCUE.UNKNOWN, '步行 58 + 余量 5 超过 60，步行不算「来得及」')

// 余量刚好够（步行 55 + 5 = 60 ≤ 60）
r = bikeRescue({ limitMin: 60, walkMin: 55 })
ok(r.kind === RESCUE.NOT_NEEDED, '步行 55 + 余量 5 = 60，刚好够')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
