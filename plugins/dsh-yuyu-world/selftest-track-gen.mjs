// 自测：轨道生成（读现状：身体/电量/时间/今天还剩什么）+ 发送前两道门
import {
  buildTrack, trackGate, TRACK_ONLY, atWork, onTheWay, atWater, hasWorkHere,
  batteryOf, isHungry, fishInBag, gardenNeedsWater, inOrderWindow,
  effHour, TIME_GRACE_MS,
} from './lib/track-gen.mjs'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }
const T = (h, m = 10) => Date.parse(`2026-12-13T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`)
const NONE = { orderLeft: 0, workLeft: 0 }
const first = (o) => (buildTrack({ nowMs: T(15), nowText: '', stats: NONE, ...o }).steps[0] || {})

// 一、读现状
ok(batteryOf('电还有 31%') === 31 && batteryOf('没有') === null, '电量：读得到，读不到返回 null')
ok(isHungry('身体：有点饿') && !isHungry('身体：很好'), '饿：认得出、不误判')
ok(fishInBag('身上带着：鲫鱼 fish-crucian') === 'fish-crucian', '鱼：认得出 id')
ok(gardenNeedsWater('菜地 82 号地缺水了'), '菜地：认得出缺水')
ok(inOrderWindow(T(9)) && inOrderWindow(T(18)) && !inOrderWindow(T(13, 45)), '外卖窗口：早/晚在内、13:45 空档')
// 2026-12-13 master 定：边界留 20 秒余量，别在 10:30:00 硬卡。
ok(TIME_GRACE_MS === 20_000, '时间余量 = 20 秒')
ok(inOrderWindow(Date.parse('2026-12-13T10:30:10+08:00')), '窗口刚过 10 秒还算在窗口内（有 20 秒余量）')
ok(!inOrderWindow(Date.parse('2026-12-13T10:30:30+08:00')), '窗口过 30 秒就不算了')
ok(inOrderWindow(Date.parse('2026-12-13T16:59:50+08:00')), '窗口开始前 10 秒就算在窗口内（提前 20 秒）')
ok(effHour(Date.parse('2026-12-13T22:00:10+08:00')) === 21, '22:00:10 还算 21 点（整点余量）')
ok(effHour(Date.parse('2026-12-13T22:00:30+08:00')) === 22, '22:00:30 才进 22 点')
ok(atWork('在做：在海鲜排档打零工') && onTheWay('在去老街面馆的路上（步行）') && atWater('你在：海堤'), '上班/在路上/水边 都认得出')
ok(hasWorkHere('在这里能做：work（招零工，55 贝一班）'), '认得出招零工')

// 二、两道门
ok(trackGate({ tool: 'world_go', args: { place: 'home' }, nowText: '在去家的路上（步行）' }).ok === false, '门①：在路上不重发 go')
ok(trackGate({ tool: 'world_go', args: { place: 'home' }, nowText: '在家' }).ok === true, '门①：不在路上放行')
ok(trackGate({ tool: 'world_do', args: { id: 'task-1' }, nowText: '在家 · 在做：打扫' }).ok === false, '门②：没上班不发班活')
ok(trackGate({ tool: 'world_do', args: { id: 'task-1' }, nowText: '在做：在青禾超市打零工' }).ok === true, '门②：上班放行')

// 三、读现状排轨道（身体 > 电量 > 时间 > 挣钱 > 钓鱼/菜园 > 家务）
{
  const s = first({ nowText: '身体：有点饿' })
  ok(s.place === 'food-near' || /^eat/.test(s.id || ''), '饿了 → 先吃（压过一切）')
}
ok(buildTrack({ nowMs: T(15), nowText: '身体：有点饿\n在做：在海鲜排档打零工', stats: NONE }).why === '饿了就近吃', '上班中饿了也先吃')
ok(first({ nowText: '电只剩 18%，停在家楼下' }).place === 'home', '电 18% 且在家 → 回家插电')
ok(first({ nowText: '电只剩 18%' }).place === 'bike-shop', '电 18% 且不在家 → 车行充')
ok(first({ nowMs: T(22, 10), nowText: '你在：海鲜排档' }).place === 'home', '22 点后在外 → 回家')
ok(buildTrack({ nowMs: T(22, 10), nowText: '你在：家', stats: NONE }).steps[0]?.id === 'sleep', '22 点后在家 → 睡觉')
ok(first({ nowText: '在做：在青禾超市打零工' }).id === 'task-1', '上班中 → 处理班活')
ok(buildTrack({ nowMs: T(15), nowText: '在去老街面馆的路上（步行）', stats: NONE }).steps.length === 0, '在路上 → 不插话')
ok(first({ nowText: '身上带着：鲫鱼 fish-crucian' }).id === 'sell-fish-crucian', '身上有鱼 → 先卖')
ok(first({ nowMs: T(9), nowText: '菜地 82 号地缺水了' }).place === 'garden', '早 9 点菜地缺水 → 去菜园')
ok(first({ nowMs: T(9), nowText: '你在：家', stats: { orderLeft: 4, workLeft: 0 } }).place === 'order-near', '外卖窗口内 + 剩 4 单 → 去看单')
ok(first({ nowText: '你在：青禾超市\n在这里能做：work（招零工）', stats: { orderLeft: 0, workLeft: 2 } }).id === 'work', '到店招零工 → 上工')
ok(/^cast-/.test(first({ nowText: '你在：海堤\n身上带着：鱼竿、蚯蚓饵', stats: NONE }).id || ''), '水边有竿 → 挂竿（cast-<饵>）')
ok(first({ nowMs: T(3), nowText: '你在：家', stats: NONE }).id !== undefined, '凌晨在家也有事可排（睡/歇），不空转')
ok(!/stretch|clean|window/.test(JSON.stringify(buildTrack({ nowMs: T(23, 30), nowText: '你在：家', stats: NONE }))), '夜里在家不排伸展/打扫')
ok(TRACK_ONLY === true, 'TRACK_ONLY 默认开')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
