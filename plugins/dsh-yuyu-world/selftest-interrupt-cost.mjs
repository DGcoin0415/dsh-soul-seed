/**
 * 鱼世界 · 什么该打断自测（2026-12-09 master 逐条定）
 *
 * master 原话：
 *   「书无所谓的，可以下次接着读」
 *   「洗澡洗衣服都晚上到家了其实无所谓，应该不会有什么急事」
 *   「看海确实要打断，没有收益」
 *   「发呆是你超过十分钟没有动作了吧」
 */
import { interruptCost, canInterrupt, isDozing, IDLE_MINUTES } from './lib/interrupt-cost.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const mk = (doing) => `12-09 周三 17:00 · 晴\n你在：海边·北堤\n在做：${doing}`

// ① 看海：没收益，必须能打断
{
  const r = canInterrupt({ nowText: mk('看海') })
  ok(r.cost === 'stop', '看海归「随时能停」')
  ok(r.ok === true, '看海可以打断（没有收益）')
}

// ② 发呆/晒太阳/坐着：同理
ok(canInterrupt({ nowText: mk('晒太阳') }).ok === true, '晒太阳能打断')
ok(canInterrupt({ nowText: mk('在楼下的长椅上坐一会儿') }).ok === true, '坐着能打断')

// ③ 读书：能打断（进度世界记着）
{
  const r = canInterrupt({ nowText: mk('正在读《潮间带手记》') })
  ok(r.cost === 'defer', '读书归「能改天接着做」')
  ok(r.ok === true, '读书可以打断')
}

// ④ 手作同理
ok(canInterrupt({ nowText: mk('织小围巾') }).ok === true, '手作能打断（做到哪儿世界记着）')

// ⑤ 洗澡洗衣服：master 原话「都是晚上到家了其实无所谓，应该不会有什么急事」→ 能停
{
  const r = canInterrupt({ nowText: mk('洗个热水澡') })
  ok(r.ok === true, '洗澡能打断（晚上在家，没急事）')
  ok(r.cost === 'stop', '洗澡归「随时能停」')
}
{
  const r = canInterrupt({ nowText: mk('洗衣服') })
  ok(r.ok === true, '洗衣服能打断（晚上在家，没急事）')
}
ok(canInterrupt({ nowText: mk('洗脸刷牙') }).ok === true, '洗漱能打断')

// ⑥ 上班/钓鱼/送外卖：做完才有收益，别中途走
{
  ok(canInterrupt({ nowText: mk('在海鲜排档打零工（17:34 下班；处理了 1 件活）') }).ok === false, '上班别中途走')
  ok(canInterrupt({ nowText: mk('钓鱼（在防波堤上）') }).ok === false, '钓鱼别中途走')
  ok(canInterrupt({ nowText: mk('送外卖') }).ok === false, '送外卖别中途走')
}

// ⑦ 没在做事
ok(canInterrupt({ nowText: '你在：海鲜排档\n身体：没感到饿' }).cost === 'free', '没在做事 → free')

// ⑧ 发呆是「10 分钟没动静」，不是能做的事
ok(IDLE_MINUTES === 10, '发呆阈值 10 分钟（说明书原文）')
{
  const now = Date.now()
  ok(isDozing({ lastActionAt: now - 3 * 60_000, now }).dozing === false, '3 分钟没动静 → 还没发呆')
  ok(isDozing({ lastActionAt: now - 12 * 60_000, now }).dozing === true, '12 分钟没动静 → 已发呆')
}

// ⑨ 认不出来的小事：按能停处理，别为了不知道的事把人钉住
ok(canInterrupt({ nowText: mk('整理东西') }).ok === true, '认不出的杂事 → 放行')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
