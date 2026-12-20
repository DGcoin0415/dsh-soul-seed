// 出门判定自测（2026-12-13 master 定：决策只认状态，一处在算）
import { decideGo, readWorldState, inDeliveryWindow } from './lib/decide-go.mjs'

let pass = 0, fail = 0
const ck = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok ? '' : `  得 ${JSON.stringify(got)} 应 ${JSON.stringify(want)}`))
}

const spots = { chargeIds: new Set(['home', 'tiema-bike', 'zaochun-buns']), workIds: new Set(['canteen', 'campus-mart']) }
const now = (t) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

// 状态读取
const st1 = readWorldState('你在：海鲜排档\n电动车：停在海鲜排档（电还有 19%）')
ck('读位置', st1.here, '海鲜排档')
ck('读车位置', st1.bikeAt, '海鲜排档')
ck('读电量', st1.battery, 19)
ck('车在身边', st1.bikeHere, true)

const st2 = readWorldState('你在：去家的路上（坐 52 路），13:25 到\n电动车：停在海鲜排档（电还有 19%）')
ck('路上：车不在身边', st2.bikeHere, false)

// 充电点：任何窗口都放行
ck('充电点放行（窗口内 2/6 单）', decideGo({ nowText: '你在：海鲜排档\n电动车：停在海鲜排档（电还有 19%）', place: 'tiema-bike', nowMin: now('12:00'), delivered: 2, spots }).ok, true)

// 低电 + 车不在身边 + 真要骑车 + 非充电点 → 拦
const lowNoBike = decideGo({ nowText: '你在：家\n电动车：停在海鲜排档（电还有 19%）', place: 'canteen', by: 'ebike', nowMin: now('14:00'), delivered: 2, spots })
ck('低电且车不在身边 + ebike → 拦', lowNoBike.ok, false)
ck('拦的理由说清电量', /19%/.test(lowNoBike.reason || ''), true)
// 同样的电量，打车不该被拦（2026-12-13 修：打车不看车）
ck('低电但打车 → 放', decideGo({ nowText: '你在：家\n电动车：停在海鲜排档（电还有 19%）', place: 'canteen', by: 'taxi', nowMin: now('14:00'), delivered: 2, spots }).ok, true)

// 招工点 + 外卖窗口 + 没跑满 → 拦
ck('窗口内去招工点 → 拦', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'canteen', nowMin: now('12:00'), delivered: 2, spots }).ok, false)
// 跑满 → 放
ck('单跑满 → 放', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'canteen', nowMin: now('12:00'), delivered: 6, spots }).ok, true)
// 窗口外 → 放
ck('窗口外 → 放', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'canteen', nowMin: now('05:00'), delivered: 2, spots }).ok, true)
ck('15:00 在下午窗内、单没跑满 → 不逼去贴单店（只提示）', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'cafeteria', nowMin: now('15:00'), delivered: 2, spots }).ok, true)
// 刚看过单 → 放
ck('刚看过单 → 放', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'canteen', nowMin: now('12:00'), delivered: 2, lastSpotMissedAt: Date.now() - 60e3, spots }).ok, true)
// 普通地点 → 放
ck('非招工点 → 放', decideGo({ nowText: '你在：家\n电动车：停在家（电还有 80%）', place: 'library', nowMin: now('12:00'), delivered: 2, spots }).ok, true)

// 窗口判定
ck('08:30 在窗口', inDeliveryWindow(now('08:30')), true)
ck('16:00 在下午窗口（14–17）', inDeliveryWindow(now('16:00')), true)
ck('10:45 不在窗口', inDeliveryWindow(now('10:45')), false)

// 2026-12-16：车在车行充电（人不在车边）→ 没车送外卖，不拦去上工
ck('车在车行充电 → 不逼去贴单店', decideGo({
  nowText: '你在：车行\n电动车：停在车行（电还有 45%，在充电）',
  place: 'canteen-1', nowMin: now('16:00'), delivered: 1, spots,
}).ok, true)

console.log(`\n${pass} 过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
