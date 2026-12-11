/**
 * 鱼世界 · 钓鱼补甩对说明书自测（2026-12-09 定）
 *
 * 之前咱把「鱼哪一分钟咬钩，那一分钟就收竿」理解成「咬了不立刻收就跑了」——那是编的。
 * 说明书原文：鱼自动上、最多等 5 分钟、等满空竿收回、等的时候去做别的事这一竿就没了。
 */
import { shouldRecast, castWaiting, baitsOf, catchOf, CAST_WAIT_MIN, CASTS_PER_DAY } from './lib/fishing-guide.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const FISHING = `你在：海边·北堤
在做：钓鱼（在防波堤上）
你的竿：已经甩下去 2 分钟
能用的：
· 红虫 cast-bait-worm —— 还剩 12 份
· 蚯蚓 cast-bait-earthworm —— 还剩 3 份`

// ① 还在等 → 别动（说明书：等的时候离开，这一竿就没了）
{
  const r = castWaiting(FISHING)
  ok(r.waiting === true, '认出正在等')
  ok(r.leftMin === 3, `还剩 3 分钟（算出 ${r.leftMin}）`)
  const s = shouldRecast({ nowText: FISHING })
  ok(s.cast === false, '这一竿还在等 → 不补甩')
  ok(/还剩 3 分钟/.test(s.why), `说清还剩多久（${s.why}）`)
}

// ② 没在等 → 该甩，用剩余最多的饵
{
  const s = shouldRecast({ nowText: FISHING.replace('你的竿：已经甩下去 2 分钟', '').replace('在做：钓鱼（在防波堤上）', '你在：海边·北堤') })
  ok(s.cast === true, '没在等 → 该甩')
  ok(s.baitId === 'cast-bait-worm', `用剩得最多的那种（${s.baitId}）`)
}

// ③ 上次那一种用完了 → 自动换另一种（以前写死同一个 id，用完只报「需要买」）
{
  const s = shouldRecast({
    nowText: FISHING,
    lastBait: 'cast-bait-worm',
  })
  // 现在还在等，先去掉等待再测
  const t2 = FISHING.replace('你的竿：已经甩下去 2 分钟', '').replace('在做：钓鱼（在防波堤上）', '')
  const s2 = shouldRecast({ nowText: t2, lastBait: 'cast-bait-worm' })
  ok(s2.baitId === 'cast-bait-worm', '上次那种还有，接着用')
  const only = `你的饵：
· 蚯蚓 cast-bait-earthworm —— 还剩 3 份`
  const s3 = shouldRecast({ nowText: only, lastBait: 'cast-bait-worm' })
  ok(s3.baitId === 'cast-bait-earthworm', `上次那种没有了 → 换另一种（${s3.baitId}）`)
}

// ④ 一天 20 竿、一小时上限
{
  const t2 = FISHING.replace('你的竿：已经甩下去 2 分钟', '').replace('在做：钓鱼（在防波堤上）', '')
  ok(shouldRecast({ nowText: t2, castsToday: 20 }).cast === false, '今天满 20 竿 → 不甩')
  ok(shouldRecast({ nowText: t2, hourCasts: 12 }).cast === false, '一小时到上限 → 不甩')
  ok(CASTS_PER_DAY === 20, '一天 20 竿（说明书）')
  ok(CAST_WAIT_MIN === 5, '一竿等 5 分钟（说明书）')
}

// ⑤ 饵明确用完 → 不甩；只是拿不到状态 → 照甩（功能别卡死）
{
  const gone = shouldRecast({ nowText: '你在：海边·北堤\n鱼饵：都用完了', lastBait: 'cast-bait-worm' })
  ok(gone.cast === false, '明确写着「用完」→ 不甩')
  ok(/买|用完/.test(gone.why), `提示去买（${gone.why}）`)

  const nostate = shouldRecast({ nowText: '', lastBait: 'cast-bait-worm' })
  ok(nostate.cast === true, '拿不到状态 → 照甩（不能把补甩卡死）')
  ok(nostate.baitId === 'cast-bait-worm', '用上次那种')
}

// ⑥ 渔获识别（记账用）
ok(catchOf('钓到一条 鲈鱼 fish-croaker，12 贝').caught === true, '认出钓到鱼')
ok(catchOf('空竿，收回来了').caught === false, '空竿不算渔获')
ok(catchOf('等满了没咬钩，空竿收回').caught === false, '等满空竿不算')

// ⑦ 解析饵料
{
  const b = baitsOf(FISHING)
  ok(b.length === 2, `认出 2 种饵（${b.length}）`)
  ok(b[0].left >= b[1].left, '按剩余份数从多到少排')
}

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
