// 自测：次日预排填 steps（A1）→ 当天铺轨（A2）→ 现排优先看当前块（C1）
// 跑法：node selftest-tomorrow.mjs（全假数据 + 临时目录，不碰 ~/.dsh/yuyu 真文件）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stepsForKind, buildNextDayPlan, readTomorrowPlan, planToTrack, planPullDecision, validStep } from './lib/track-vars.mjs'
import { CATALOG } from './lib/track-catalog.mjs'
import { buildTrack } from './lib/track-gen.mjs'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }

// 北京时间 2026-12-13 12:00（分钟数 720）
const NOW = Date.parse('2026-12-13T12:00:00+08:00')
const TODAY = '2026-12-13'
const TOMORROW = '2026-12-14'
const blk = (from, to, kind, steps = [], text = '') => ({ from, to, kind, text, steps })
const st = (o) => ({ i: 1, text: o.text || '测试步骤', ...o })

// 一、planToTrack：当前段没排出命令就不铺（下一段到点再说）
{
  const plan = {
    date: TODAY,
    blocks: [
      blk(720, 780, 'order', []), // 当前段，但没排出命令
      blk(780, 840, 'work', [st({ action: 'do', id: 'work' })]), // 下一段，还没到
    ],
  }
  const steps = planToTrack(plan, NOW)
  ok(steps.length === 0, '当前段没排出命令 → 不铺（下一段到点再排）')
}

// 二、planToTrack：只铺「现在所在的那一段」（过去的跳过，后面的不提前铺）
{
  const plan = {
    date: TODAY,
    blocks: [
      blk(480, 600, 'morning', [st({ action: 'do', id: 'tea' })]), // 10:00 已过
      blk(700, 780, 'order', [st({ action: 'go', place: 'order-near' })]), // 11:40–13:00，现在 12:00 正在这块
      blk(840, 900, 'garden', [st({ action: 'go', place: 'garden' })]), // 14:00 以后
    ],
  }
  const steps = planToTrack(plan, NOW)
  const places = steps.map((s) => s.place || s.id)
  ok(!places.includes('tea'), '已经过去的段不铺')
  ok(places.includes('order-near'), '现在所在的这一段铺出来')
  ok(!places.includes('garden'), '后面的段不提前铺（到点看当时的钟点再排）')
  ok(steps.every((s, i) => s.i === i + 1), '步骤序号从 1 连续')
  ok(steps.every((s) => s.blockKind), '每步都带 blockKind')
  ok(steps.every((s) => /^\d\d:\d\d /.test(s.text)), '每步文字前面都写了具体时间')
}

// 三、planToTrack：没 id/place 的步骤丢掉（执行器发不出去）
{
  const plan = {
    date: TODAY,
    blocks: [blk(720, 780, 'order', [
      st({ action: 'do', text: '只有文字没有 id' }),
      st({ action: 'go', text: '只有文字没有 place' }),
      st({ action: 'do', id: 'work' }),
    ])],
  }
  const steps = planToTrack(plan, NOW)
  ok(steps.length === 1 && steps[0].id === 'work', '缺 id/place 的步骤被丢掉')
  ok(steps.every((s) => (s.action === 'go' ? !!s.place : !!s.id)), '产出的每步都有 id 或 place')
}

// 四、readTomorrowPlan：文件不在 / JSON 坏 / 日期不对都返回 null，不抛
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-tomorrow-'))
  ok(readTomorrowPlan(NOW, tmp) === null, '文件不存在 → null 不抛')

  const f = path.join(tmp, 'plan-tomorrow.json')
  fs.writeFileSync(f, '{ 这不是 JSON', 'utf8')
  ok(readTomorrowPlan(NOW, tmp) === null, 'JSON 坏掉 → null 不抛')

  fs.writeFileSync(f, JSON.stringify({ date: '2026-12-11', blocks: [] }), 'utf8')
  ok(readTomorrowPlan(NOW, tmp) === null, '日期不对 → null')

  fs.writeFileSync(f, JSON.stringify({ date: TODAY, blocks: [] }), 'utf8')
  ok(readTomorrowPlan(NOW, tmp)?.date === TODAY, '认今天那份')

  fs.writeFileSync(f, JSON.stringify({ date: TOMORROW, blocks: [] }), 'utf8')
  ok(readTomorrowPlan(NOW, tmp)?.date === TOMORROW, '认明天那份')
}

// 五、A1：按 kind 从目录挑动作；挑不出就空数组，不编 id
{
  ok(stepsForKind('不存在的块').length === 0, '目录里没有对应动作的块 → steps 留空数组（不编 id）')

  const plan = buildNextDayPlan(NOW)
  const all = plan.blocks.flatMap((b) => b.steps)
  ok(plan.blocks.every((b) => Array.isArray(b.steps)), '写预排时每块都有 steps 数组')
  // 2026-12-14 改：不再按 kind 只挑 3 步凑数（泡茶/伸展/看菜单），按每段该干的事排；收尾固定点（回家/洗澡/睡觉）要进步骤
  ok(plan.blocks.every((b) => b.steps.length >= 1 && b.steps.length <= 8), '每块 1–8 步（按段排，不封死 3 步）')
  ok(!all.some((s) => s.id === 'tea' || s.id === 'stretch' || s.id === 'menu'), '不再拿泡茶/伸展/看菜单凑数')
  const morningB = plan.blocks.find((b) => b.kind === 'morning')
  ok(morningB && morningB.steps[0] && morningB.steps[0].place === 'garden', '早上段第一步先去菜地')
  const eveningB = plan.blocks.find((b) => b.kind === 'evening')
  ok(eveningB && eveningB.steps.some((s) => s.action === 'go' && s.place === 'home'), '晚上段带收工回家')
  ok(eveningB && eveningB.steps.some((s) => s.id === 'sleep'), '晚上段带睡觉（固定点进步骤）')
  ok(all.every((s) => validStep(s)), '每步都过 validStep（go 有 place / do 有 id）')
  const allRealIds = CATALOG.filter((c) => c.realId).map((c) => c.realId)
  ok(all.filter((s) => s.action === 'do').every((s) => allRealIds.some((r) => s.id === r || String(s.id).startsWith(r))), 'do 的 id 都来自 catalog 的 realId（没编）')
  ok(all.every((s) => typeof s.text === 'string' && s.text.length > 0), '每步都有给人看的文字')
  const noon = plan.blocks.find((b) => b.kind === 'noon')
  ok(noon && noon.steps[0] && noon.steps[0].place === 'order-near', '中午段第一步是去贴单店看单（catalog order-check）')
  const aft = plan.blocks.find((b) => b.kind === 'afternoon')
  ok(aft && aft.steps.length > 0 && aft.steps.some((s) => s.place === 'work-near' || s.id === 'work' || /^task-/.test(s.id)), '下午段排了零工类动作')
}

// 六、C1：当前块 kind=order 时，buildTrack 优先排看单/跑单类动作
{
  const plan = {
    date: TODAY,
    blocks: [
      blk(700, 780, 'order', [st({ action: 'go', place: 'order-near', text: '去最近的贴单店看单' })], '跑外卖'),
      blk(780, 840, 'sleep', [st({ action: 'do', id: 'sleep' })], '睡'),
    ],
  }
  const t = buildTrack({ nowMs: NOW, nowText: '', stats: { orderLeft: 3, workLeft: 2 }, plan })
  ok(t.steps[0] && t.steps[0].place === 'order-near', '当前块是外卖块 → 第一步先去看单')
  ok(/日程块/.test(t.why), '说明里写清是按日程块排的')

  // 非干活块（sleep）不抢排：仍走原来的判断（空状态挑不出就空着）
  const t2 = buildTrack({ nowMs: NOW, nowText: '', stats: { orderLeft: 3, workLeft: 2 }, plan: { date: TODAY, blocks: [blk(700, 780, 'sleep', [st({ action: 'do', id: 'sleep' })])] } })
  ok(!/日程块/.test(t2.why), '当前块不是外卖/零工/钓鱼/菜园 → 不按块抢排')
}

// 七、2026-12-15：旧轨道已全结束（done/failed）时，今天第一次铺预排要能覆盖它；还有活着的步就不覆盖
{
  const fresh = [st({ action: 'go', place: 'garden', text: '去菜地看看' })]
  const dead = [{ i: 1, text: '打零工', state: 'failed' }, { i: 2, text: '睡觉', state: 'done' }]
  const live = [{ i: 1, text: '去海边', state: 'sent' }]
  const r1 = planPullDecision(dead, fresh)
  ok(r1.pull === true && r1.track.length === 1 && r1.track[0].place === 'garden', '旧轨道全结束 → 铺今天的预排（覆盖）')
  const r2 = planPullDecision(live, fresh)
  ok(r2.pull === false && r2.track === live, '旧轨道还有没结束的步 → 不覆盖、也不标记已拉')
  const r3 = planPullDecision(dead, [])
  ok(r3.pull === false, '今天这段没排出命令 → 不铺')
  const r4 = planPullDecision([], fresh)
  ok(r4.pull === true, '空轨道 → 正常铺')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
