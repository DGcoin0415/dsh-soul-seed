/**
 * 鱼世界 · 「吃到一半能不能走」全链自测（2026-12-09 master 定）
 *
 * master 提醒：**以前遇到过——吃着饭动都动不了，插件把人钉在饭桌上**。
 * 查过了，钉人的有两处，都写死「在做：就不许动」：
 *   ① `inprogress.mjs` 的 busyBlock（命令层）——原来吃饭只要剩 >6 分钟就落进「不拦名单」，
 *      可 ≤6 分钟反而硬拦；刚开始吃（还剩 39/40）居然是放行的，快吃完（剩 3 分钟）才被拦，反了。
 *   ② `act.mjs` 的「在做：」闸——**无条件** return null，连「刚吃没几口、该走」也走不了。
 *
 * 现在两处共用 meal-urgent 的三档口径，这里连起来验一遍。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { busyBlock } from './lib/inprogress.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-meal-'))
const SRC = fs.readFileSync('./lib/act.mjs', 'utf8')

// 40 分钟的海鲜：15:47 开始、16:27 结束
const mk = (hhmm) => `12-09 周三 ${hhmm} · 晴 4°C\n你在：海鲜排档\n在做：吃一顿海鲜（16:27 结束）\n在这里能做：\n· 吃一顿海鲜 seafood-meal —— 80 贝，40 分钟`
const NOW = Date.parse('2026-12-09T07:47:00Z') // 北京 15:47 起算，测哪一条就传对应 lastNowAt
const at = (h) => NOW + h * 3600_000

// ① 命令层：刚吃没几口（15:48，吃了 1/40）→ world_go 放行
{
  const r = busyBlock({ nowText: mk('15:48'), toolName: 'world_go', freshMs: 10 * 60_000, lastNowAt: NOW + 60_000, now: NOW + 60_000 })
  ok(r.blocked === false, '命令层：刚吃 1/40 → 放行（能走）')
}

// ② 命令层：吃了一半（16:07，吃了 20/40）→ 不算急 → 拦
{
  const r = busyBlock({ nowText: mk('16:07'), toolName: 'world_go', freshMs: 10 * 60_000, lastNowAt: NOW + 20 * 60_000, now: NOW + 20 * 60_000 })
  ok(r.blocked === true, '命令层：吃一半、没写急 → 拦（吃完再走）')
}

// ③ 命令层：吃了一半 + 写了急 → 放行
{
  const urgentText = mk('16:07') + '\n有急事：马上要送货，超时扣钱'
  const r = busyBlock({ nowText: urgentText, toolName: 'world_go', freshMs: 10 * 60_000, lastNowAt: NOW + 20 * 60_000, now: NOW + 20 * 60_000 })
  ok(r.blocked === false, '命令层：吃一半、事急 → 放行')
}

// ④ 命令层：快吃完（16:24，只剩 3 分钟）→ 拦
{
  const r = busyBlock({ nowText: mk('16:24'), toolName: 'world_go', freshMs: 10 * 60_000, lastNowAt: NOW + 37 * 60_000, now: NOW + 37 * 60_000 })
  ok(r.blocked === true, '命令层：只剩 3 分钟 → 拦（吃完再走）')
}

// ⑤ 决策层：act.mjs 里那个「在做：」闸不能再无条件 return null
ok(!/const doingM = nowText\.match\(\/在做：\(\[\^\\n（\(\]\+\)\/\)\n\s+if \(doingM && !\/\^\(发呆\|待着\|闲着\|等\)\/\.test\(doingM\[1\]\.trim\(\)\)\) return null/.test(SRC),
  '决策层：吃饭不再无条件「在做就不动」')
ok(/eatOrGo\(\{ nowText, totalMin: menuMin/.test(SRC), '决策层：吃饭改走 eatOrGo 判')

// ⑥ 两处口径一致：都用同一套「吃到哪一步」
ok(/const isMeal = \/吃\|喝\|点一份\|点一桌\|尝\|夹一碗\//.test(fs.readFileSync('./lib/inprogress.mjs', 'utf8')), '两处都按吃饭判')
ok(/const isMealDoing = \/吃\|喝\|点一份\|点一桌\|尝\|夹一碗\//.test(SRC), '两处判据一致')

// ⑦ 命令层：上班期间 world_go 放行（2026-12-10 master 定：上班时离开=早退，合法选择，不硬拦）；
//    决策层（act.mjs）：上班/钓鱼/读书这类非吃饭正事仍然不自动打断。
{
  const work = '12-09 周三 16:37 · 晴\n你在：海鲜排档\n在做：在海鲜排档打零工（17:34 下班；处理了 1 件活）'
  const r = busyBlock({ nowText: work, toolName: 'world_go', freshMs: 10 * 60_000, lastNowAt: NOW + 60_000, now: NOW + 60_000 })
  ok(r.blocked === false, '命令层：上班期间 world_go 放行（离班=早退，合法选择）')
  ok(/if \(doingM && !\/\^\(发呆\|待着\|闲着\|等\)\/\.test\(doingM\[1\]\.trim\(\)\)\) \{/.test(SRC), '决策层：非吃饭正事不会走到吃饭判断')
  ok(/if \(isMealDoing\) \{[\s\S]*?\} else \{\s*return null\s*\}/.test(SRC), '决策层：上班/钓鱼/读书不打断（非吃饭一律不动）')
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
