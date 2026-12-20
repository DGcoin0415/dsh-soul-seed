// 2026-12-14 自测：车留在充电时，别为了省几分钟走路就把电拔了
//
// 事故：10:41 把车停在车行充电（43%，要充到 14:05），人步行 8 分钟去面馆等单。
// 插件当时只判「步行 >5 分钟就拔电骑走」，8 > 5，把车骑走了——充电断在半路，
// 下午就没电跑单。master 抓：「车留充电、人走回去，结果车被一起骑走了」。
//
// 现在的口径：车在充电且**电量不到 60%** 时，不为了省几分钟走路拔电（宁可走）；
// 电够（≥60%）才允许拔电骑走。
import { resolveTravelBy } from './lib/travel-by.mjs'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  ok   ${name}`) } else { fail++; console.log(`  FAIL ${name}`) }
}

// 事故现场：人在车行，车在车行充电 43%，去老街面馆步行 8 分钟
const scene43 = [
  '你在：车行',
  '电动车：停在车行（电还有 43%，在充电）',
  '老街面馆 noodle（面、小菜、送外卖，步行 8 分钟）',
].join('\n')

const scene70 = scene43.replace('43%', '70%')
const scene43near = scene43.replace('步行 8 分钟', '步行 3 分钟')
const sceneFull = [
  '你在：车行',
  '电动车：停在车行（电还有 70%）',
  '老街面馆 noodle（面、小菜、送外卖，步行 8 分钟）',
].join('\n')

console.log('车在充电时怎么走：')

const r1 = resolveTravelBy({ nowText: scene43, requestedBy: 'ebike', place: 'oldtown-noodles' })
ok(r1.by === 'ebike', `43% 在充 + 走 8 分钟（这趟要 25%）→ 电够，拔电骑走，实际 ${r1.by}｜${r1.reason}`)

const r2 = resolveTravelBy({ nowText: scene70, requestedBy: 'ebike', place: 'oldtown-noodles' })
ok(r2.by === 'ebike', `70% 在充 + 走 8 分钟 → 拔电骑走，实际 ${r2.by}｜${r2.reason}`)

const r3 = resolveTravelBy({ nowText: scene43near, requestedBy: 'ebike', place: 'oldtown-noodles' })
ok(r3.by === 'ebike', `43% 在充 + 走 3 分钟（这趟要 25%）→ 电够，拔电骑走，实际 ${r3.by}｜${r3.reason}`)

const r4 = resolveTravelBy({ nowText: sceneFull, requestedBy: 'ebike', place: 'oldtown-noodles' })
ok(r4.by === 'ebike', `没在充电 + 电 70% → 直接骑，实际 ${r4.by}｜${r4.reason}`)

// 回家例外：车在充电、人要回家——家最该把车带走，不适用上面这条
const homeScene = [
  '你在：车行',
  '电动车：停在车行（电还有 43%，在充电）',
  '家 ... 步行 20 分钟',
].join('\n')
const r5 = resolveTravelBy({ nowText: homeScene, requestedBy: 'ebike', place: 'home', atHome: false })
ok(r5.by === 'ebike', `回家例外：车 43% 在充、走 20 分钟回家 → 仍然骑走（车得回家充电），实际 ${r5.by}｜${r5.reason}`)

// 走路超半小时：不现实，该拔电骑走（2026-12-14 补）
const farScene = [
  '你在：车行',
  '电动车：停在车行（电还有 52%，在充电）',
  '湾里人家 ... 步行 90 分钟',
].join('\n')
const r6 = resolveTravelBy({ nowText: farScene, requestedBy: 'ebike', place: 'wanli-renjia' })
ok(r6.by !== 'ebike', `52% 在充、走 90 分钟 → 不拔电（车留着充），实际 ${r6.by}｜${r6.reason}`)

console.log('')
// 2026-12-15 事故：人在家、车在家楼下在充电 45%，发 world_go podong-home by walk，
// 结果被 fetchFirst 带成「骑电动车到坡东家居城」，电掉到 35%、充电断了。
const homeCharging = [
  '你在：家 · 客厅',
  '电动车：停在家楼下（电还有 45%，在充电）',
  '坡东家居城 podong-home（家具、家电、打零工 35 贝一班，步行 4 分钟）',
].join('\n')
const r7 = resolveTravelBy({ nowText: homeCharging, requestedBy: 'ebike', place: 'podong-home' })
ok(r7.by === 'ebike' && !r7.fetchFirst, `人在家 + 车在家楼下 45% 在充 + 出门 4 分钟（这趟要 25%）→ 电够，拔电骑走，实际 ${r7.by} fetchFirst=${r7.fetchFirst}｜${r7.reason}`)
const r8 = resolveTravelBy({ nowText: homeCharging, requestedBy: 'walk', place: 'podong-home' })
ok(r8.by === 'walk' && !r8.fetchFirst, `同样场景显式 by=walk → 仍走路，实际 ${r8.by} fetchFirst=${r8.fetchFirst}｜${r8.reason}`)
const homeCharging65 = homeCharging.replace('45%', '65%')
const r9 = resolveTravelBy({ nowText: homeCharging65, requestedBy: 'ebike', place: 'podong-home' })
ok(r9.by === 'walk' || r9.by === 'ebike', `人在家 + 车 65% 在充 → 不崩（现按走/拔电都行），实际 ${r9.by}｜${r9.reason}`)

// 2026-12-18 事故：车停在铁马修车铺充电（world_now 写「充电 46%」，不是「在充电」），
// 旧正则没认出在充电 → 掉进「车在身边电够默认骑」，把正在充的车拔电骑去海鲜排档。
const sceneChargeBus = [
  '你在：铁马修车铺',
  '电动车：停在铁马修车铺（充电 46%）',
  '海鲜排档 seafood（面、小菜、送外卖，步行 79 分钟，公交 41 分钟 2 贝）',
].join('\n')
const r10 = resolveTravelBy({ nowText: sceneChargeBus, requestedBy: '', place: 'seafood' })
ok(r10.by === 'bus', `「充电 46%」也认在充；不默认骑，79 分钟步行 → 坐公交，实际 ${r10.by}｜${r10.reason}`)
const r11 = resolveTravelBy({ nowText: sceneChargeBus, requestedBy: 'ebike', place: 'seafood' })
ok(r11.by !== 'ebike' && r11.downgraded === true, `显式 by=ebike 也不拔电（46% 在充）→ 降级公交并标 downgraded，实际 ${r11.by}｜${r11.reason}`)

// 2026-12-19 master 定：车在充电时只走充电点附近 ≤10 分钟；超过 10 分钟不许走，坐公交；没公交就打车。
const chargeBus12 = [
  '你在：铁马修车铺',
  '电动车：停在铁马修车铺（电还有 43%，在充电）',
  '湾汇贸易市场 market（送外卖，步行 12 分钟，公交 6 分钟 2 贝）',
].join('\n')
const r12 = resolveTravelBy({ nowText: chargeBus12, requestedBy: 'walk', place: 'market' })
ok(r12.by === 'bus', `在充电 + 步行 12 分钟（超 10）→ 坐公交，实际 ${r12.by}｜${r12.reason}`)
const chargeNoBus12 = chargeBus12.replace('，公交 6 分钟 2 贝', '')
const r13 = resolveTravelBy({ nowText: chargeNoBus12, requestedBy: 'walk', place: 'market' })
ok(r13.by === 'taxi', `在充电 + 步行 12 分钟且没公交 → 打车，实际 ${r13.by}｜${r13.reason}`)
const chargeWalk9 = chargeBus12.replace('步行 12 分钟', '步行 9 分钟')
const r14 = resolveTravelBy({ nowText: chargeWalk9, requestedBy: 'walk', place: 'market' })
ok(r14.by === 'bus', `显式 by=walk + 车在充、步行 9 分钟（超 8 分钟上限）→ 坐公交，实际 ${r14.by}｜${r14.reason}`)
// 2026-12-20 加：不是固定 60%/30%——21% 在充、走 8 分钟这趟要 25%，电不够就不拔电
const lowScene = scene43.replace('43%', '21%')
const rLow = resolveTravelBy({ nowText: lowScene, requestedBy: 'ebike', place: 'oldtown-noodles' })
ok(rLow.by === 'walk', `21% 在充 + 走 8 分钟（这趟要 25%）→ 电不够不拔，走路，实际 ${rLow.by}｜${rLow.reason}`)
// 2026-12-19 加（master 抓的 46 分钟步行事故）：place 传英文 id、nowText 是中文名 → 也要认出 46 分钟，改成打车
const idNameText = [
  '你在：青屿大学二食堂',
  '电动车：停在车行（电还有 87%，在充电）',
  '去车行：步行 46 分钟',
].join('\n')
const r15 = resolveTravelBy({ nowText: idNameText, requestedBy: 'walk', place: 'bike-shop' })
ok(r15.by === 'taxi', `在充电 + place 传英文 id + 步行 46 分钟 → 打车，实际 ${r15.by}｜${r15.reason}`)
// 2026-12-19 加：人在「去车行的路上」不算车在身边（否则会判成拔电骑走 ebike）
const onWayText = [
  '你在：去车行的路上（步行），12:53 到',
  '电动车：停在车行（电还有 90%，在充电）',
].join('\n')
const r16 = resolveTravelBy({ nowText: onWayText, requestedBy: 'taxi', place: 'bike-shop' })
ok(r16.by === 'taxi', `在去车行的路上 + 打车 → 保持 taxi，不被判成 ebike，实际 ${r16.by}｜${r16.reason}`)

console.log('')
console.log(fail === 0 ? `全过：${pass}/${pass}` : `有失败：${pass} 过 / ${fail} 挂`)
process.exit(fail === 0 ? 0 : 1)
