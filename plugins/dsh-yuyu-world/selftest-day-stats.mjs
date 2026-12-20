/**
 * 鱼世界 · 工作量计数自测（2026-12-09 加）
 *
 * 堵两件事：
 *  ① `wake.workCount` 全库没有任何一处写它 → 「今天还能上 4 班」永远显示 4，上完了也不知道。
 *  ② 送达只认 world_do 回执，可送达是「到地方就自动交给客人」走通知 → 12:16 送到铁马修车铺那单没算上。
 *
 * 2026-12-09 16:39 又验到第三个坑：计数原来存在 wake.json 里，被同拍的旧副本盖回去，
 * 状态里明明写着「在做：…打零工（17:34 下班）」班数还是 0。现在单独落 day-stats.json。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { statKindOf, applyEventToStats, remaining, loadStats, statsFile } from './lib/day-stats.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }
const DAY = '2026-12-09'

// 测试用临时目录，别动真账本
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-stats-'))
const reset = () => { try { fs.unlinkSync(statsFile(TMP)) } catch {} }
reset()

// ① 认得出游戏自己的话
ok(statKindOf('好的，你接了一单外卖：红汤记麻辣烫的两碗麻辣烫，送到松园小区 二期 1 栋 401') === 'order', '认接单')
ok(statKindOf('11:53 外卖按时送到了北坡菜园，交了青屿大学二食堂的一份炒饭，拿到 30 贝') === null, '送达不再单独算一单（接单时已经记过）')
ok(statKindOf('下班了：在海鲜排档打零工（16:00–17:00），处理了 4 件活，拿到 65 贝工钱') === 'workEnd', '认下班')
ok(statKindOf('钓上一条小杂鱼') === 'fishCatch', '认上鱼')
ok(statKindOf('你在：海鲜排档') === null, '普通状态不算事件')

// ② 2026-12-12 master 定：接了单就算一单，送达不再另加
applyEventToStats(DAY, '好的，你接了一单外卖：A 的 B，送到 C', TMP)
applyEventToStats(DAY, '外卖按时送到了 C，给了 8 贝', TMP)
let r = remaining(DAY, TMP)
ok(r.order === 1, '接单数 1')
ok(r.delivered === 1, '接到就算 1 单（送达不重复加）')
ok(r.orderLeft === 5, '还剩 5 单')

// ③ 同一条不重复加（服务端会重推）
applyEventToStats(DAY, '好的，你接了一单外卖：A 的 B，送到 C', TMP)
ok(remaining(DAY, TMP).order === 1, '重复的同一条不加')

// ④ 真实回执写法：游戏从不发「上班了」，只有状态里的「在做：在 X 打零工（HH:MM 下班…）」
const ST1 = 'world_now 成功：12-09 周三 16:37 你在：海鲜排档 在做：在海鲜排档打零工（17:34 下班；处理了 1 件活，没顾上 0 件）'
applyEventToStats(DAY, ST1, TMP)
ok(remaining(DAY, TMP).work === 1, '状态里的「打零工（HH:MM 下班）」也算上班')
// 同一班反复拉状态（处理件数会变），只算一班
applyEventToStats(DAY, ST1.replace('处理了 1 件活', '处理了 2 件活'), TMP)
applyEventToStats(DAY, ST1.replace('处理了 1 件活', '处理了 3 件活'), TMP)
ok(remaining(DAY, TMP).work === 1, '同一班反复拉状态只算 1 班（件数变了也认同一班）')
// 换一家店 = 新的一班
applyEventToStats(DAY, 'world_now 成功：12-09 周三 18:00 你在：青禾超市 在做：在青禾超市打零工（19:00 下班；处理了 0 件活）', TMP)
ok(remaining(DAY, TMP).work === 2, '换一家店算新的一班')
ok(remaining(DAY, TMP).workLeft === 2, '还剩 2 班')

// ⑤ 下班不再重复加（上班记过）
applyEventToStats(DAY, '下班了：在海鲜排档打零工（16:00–17:00），处理了 4 件活，拿到 65 贝工钱', TMP)
ok(remaining(DAY, TMP).work === 2, '下班不重复加（上班已经记过）')

// ⑥ 跨天清零
r = remaining('2026-12-10', TMP)
ok(r.order === 0 && r.work === 0, '换一天从 0 开始')

// ⑦ 满额
reset()
for (let i = 0; i < 6; i++) applyEventToStats(DAY, `好的，你接了一单外卖：第${i}单`, TMP)
ok(remaining(DAY, TMP).orderLeft === 0, '满 6 单后剩 0')
for (let i = 0; i < 4; i++) applyEventToStats(DAY, `world_now：在做：在第${i}家打零工（19:00 下班；处理了 0 件活）`, TMP)
ok(remaining(DAY, TMP).workLeft === 0, '满 4 班后剩 0')

// ⑧ 真的落成了文件（不是塞在 wake.json 里被同拍覆盖）
ok(fs.existsSync(statsFile(TMP)), '计数落 day-stats.json')
const db = JSON.parse(fs.readFileSync(statsFile(TMP), 'utf8'))
ok(db.day === DAY && db.order === 6 && db.work === 4, '文件内容对得上')

// ⑨ 计数不再受 wake.json 覆盖影响：这一条就是 16:39 那次的回归——
// 状态里写着「在做：…打零工（17:34 下班）」，mcp-call 记进去了，可同一拍 wake-tick
// 拿旧 wake 存回去，wake.dayStats 又被抹回 0。现在计数单独一个文件，跟 wake 无关。
const w1 = loadStats(DAY, TMP).work
applyEventToStats(DAY, ST1, TMP) // 新的一班（换了店/换了点）
applyEventToStats(DAY, ST1, TMP) // 同一条再来一次
ok(loadStats(DAY, TMP).work === w1 + 1, '同一班连记两次只加 1（不因重复推送虚高）')
const savedDay = loadStats(DAY, TMP).day
ok(savedDay === DAY, '读回来的还是今天（没被谁清零）')

fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
