/**
 * 鱼世界 · 说话硬条件自测（2026-12-09 定）
 *
 * 17:43 实录：
 *   world_say {"fish":"和鱼鱼#8088"} → [E_RULE] 你们不在同一个地方，也不是好友
 * （好友申请 17:45 才通过，人当时在海鲜排档，鱼鱼不在）
 * 说明书：不在一起只有好友能收到；不在了、不是好友就回不了。
 */
import { canSay, isNearby, isApplying, nearFishOf } from './lib/say-gate.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const WITH_NEAR = `12-09 周三 17:10 · 晴
你在：海鲜排档
在做：在海鲜排档打零工（18:15 下班）
周围：
· 鱼鱼#8088（当面，今天 17:03，海鲜排档）
· 潮汐#1142
好友申请：小鱼丸#4175（12-10 18:00 失效）`

const NO_NEAR = `12-09 周三 17:43 · 晴
你在：海鲜排档
在做：在海鲜排档打零工（18:15 下班）
好友申请：鱼鱼#8088（12-10 17:29 失效）`

// ① 在身边 → 能当面说
ok(canSay({ nowText: WITH_NEAR, who: '鱼鱼#8088' }).mode === 'face', '在身边 → 当面说')
ok(canSay({ nowText: WITH_NEAR, who: '鱼鱼#8088' }).ok === true, '在身边 → 能发')

// ② 不在身边、也不是好友 → 别发（17:43 那次）
{
  const r = canSay({ nowText: NO_NEAR, who: '鱼鱼#8088', friends: [] })
  ok(r.ok === false, '不在身边+不是好友 → 不发')
  ok(/好友/.test(r.why), `说明写清原因（${r.why.slice(0, 30)}）`)
}

// ③ 不在身边但是好友 → 能发（是消息）
{
  const r = canSay({ nowText: NO_NEAR, who: '鱼鱼#8088', friends: ['鱼鱼#8088'] })
  ok(r.ok === true, '不在身边但已是好友 → 能发消息')
  ok(r.mode === 'message', '走消息那条')
}

// ④ 申请中（还不是好友、不在身边）→ 明确说等申请通过
{
  const r = canSay({ nowText: NO_NEAR, who: '鱼鱼#8088', friends: [] })
  ok(/申请/.test(r.why) || /好友/.test(r.why), '提到申请/好友')
}

// ⑤ 判在场不能把「好友申请」当成在场
ok(isNearby(NO_NEAR, '鱼鱼#8088') === false, '只在好友申请里出现 → 不算在场')
ok(isApplying(NO_NEAR, '鱼鱼#8088') === true, '认出是申请中')
ok(isNearby(WITH_NEAR, '鱼鱼#8088') === true, '在「周围」里出现 → 算在场')

// ⑥ 多个人在场
{
  const near = nearFishOf(WITH_NEAR)
  ok(near.has('鱼鱼#8088') && near.has('潮汐#1142'), '一次认出多个人')
  ok(near.has('小鱼丸#4175'), '申请里的也认（但 isNearby 会排除）')
}

// ⑦ 空输入不炸
ok(canSay({ nowText: '', who: '' }).ok === false, '没对象 → 不发')
ok(nearFishOf('').size === 0, '空串不出人')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
