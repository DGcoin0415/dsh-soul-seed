// 自测：轨道变量表 + 次日预排（2026-12-13 master 定）
// 跑法：node selftest-track-vars.mjs
import {
  batteryOf, detectVariables, branchLine, buildNextDayPlan, replanFrom,
  VAR_TABLE, LOW_BATTERY_PCT, isLate, readNextDayPlan,
} from './lib/track-vars.mjs'

let pass = 0, fail = 0
function ok(c, n) {
  if (c) { pass++; console.log('  ✓ ' + n) }
  else { fail++; console.log('  ✗ ' + n) }
}
const ids = (t, now = Date.parse('2026-12-13T15:00:00+08:00')) => detectVariables(t, now).map((v) => v.id)

// 一、读数
ok(batteryOf('电动车：停在家楼下（电还有 31%，在充电）') === 31, '电量读得准')
ok(batteryOf('什么都没有') === null, '读不到电量返回 null（不是 0）')

// 二、变量识别（按历史日志里真出现过的）
ok(ids('到了老街面馆，没有单').includes('no-order'), '没单 → no-order')
ok(ids('电只剩 19%，车也不在身边').includes('low-battery'), '电 19% → low-battery')
ok(ids('早春包子铺现在没开门').includes('closed'), '店没开门 → closed')
ok(ids('有人找你：门口有人喊').includes('social'), '有人找 → social')
ok(ids('身体：很饿 · 有点累').includes('body'), '身体报警 → body')
ok(ids('世界回执：E_QUOTA 今天出行次数用完').includes('quota'), '额度 → quota')
ok(!ids('电还有 80%，正常跑单').includes('low-battery'), '电量够不报 low-battery')
ok(ids('现在 22:30 了', Date.parse('2026-12-13T22:30:00+08:00')).includes('late'), '22 点后 → late')
ok(isLate(Date.parse('2026-12-13T22:30:00+08:00')) && !isLate(Date.parse('2026-12-13T15:00:00+08:00')), 'isLate 判点对')

// 三、改道文案
const v = detectVariables('电只剩 19%', Date.parse('2026-12-13T15:00:00+08:00'))[0]
ok(/电量|电/.test(v.branch) && /充电/.test(v.branch), 'low-battery 改道指向充电')
ok(/改道/.test(branchLine(v)) && /变量/.test(branchLine(v)), '一行文案含「变量」「改道」')
ok(VAR_TABLE.every((x) => x.id && x.label && x.branch), '变量表每条都有 id/label/branch')

// 四、次日预排
const NOW = Date.parse('2026-12-13T22:10:00+08:00')
const p = buildNextDayPlan(NOW)
ok(p.date === '2026-12-14', `预排日期是明天（得到 ${p.date}）`)
// 2026-12-14 起日程改成四段制（早上/中午/下午/晚上）；旧用例还按 8 块/order+home 独立块断言，已过期。
const segs = ['morning', 'noon', 'afternoon', 'evening']
ok(Array.isArray(p.blocks) && p.blocks.length === 4 && segs.every((k) => p.blocks.some((b) => b.kind === k)), '预排按四段制排 4 块（早上/中午/下午/晚上）')
ok(p.blocks.every((b) => typeof b.assume === 'string' && b.assume.trim().length > 0), '每块都带假设/说明（assume 非空）')
ok(p.blocks.every((b) => typeof b.fallback === 'string'), '每块都带兜底变量')
ok(p.blocks.some((b) => (b.steps || []).some((s) => /order/.test(String(s.place || s.id || '')))) && p.blocks.some((b) => (b.steps || []).some((s) => s.place === 'home')), '步骤里含外卖看单和回家')
ok(p.vars.some((x) => x.id === 'no-order'), '预排记住了变量表')

// 五、改道后重排
for (const id of ['low-battery', 'no-order', 'closed', 'social', 'body', 'quota', 'late']) {
  const r = replanFrom(id, NOW)
  ok(Array.isArray(r.steps) && r.steps.length >= 2 && r.steps.every((s) => typeof s.text === 'string'), `${id} 改道后排出后续站`)
}
ok(replanFrom('low-battery', NOW).steps[0].text.includes('充电'), 'low-battery 第一站是充电')
ok(replanFrom('late', NOW).steps[0].text.includes('收工'), 'late 第一站是收工回家')

// 六、读回（今天请求明天，文件不存在应 null，不能抛）
ok(readNextDayPlan(NOW) === null, '没有预排文件返回 null 不抛')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
