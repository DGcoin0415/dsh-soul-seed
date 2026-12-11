/**
 * 鱼世界 · 精力实测记录自测（2026-12-09 master 定：明天跑一天再说）
 *
 * 起因：日志里一条精力数据都没有——插件从来没存过。所以「外卖耗不耗精力」纯靠猜。
 * 这个模块负责「先记下来」，明天跑完就能拿真数据校准，不用再猜。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recordEnergy, readEnergyLog, measureDrain, doingKindOf, energyLogFile } from './lib/energy-log.mjs'

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-elog-'))
const DAY = '2026-12-09'
const T0 = Date.parse('2026-12-09T09:00:00+08:00')

const mk = (doing, lv) => `12-09 周三 09:00\n你在：海鲜排档\n在做：${doing}\n身体：没感到饿 · ${lv}`

// ① 认在做的事（用来算「做这件事掉了多少」）
ok(doingKindOf(mk('打零工', '精神不错')) === 'work', '认打零工')
ok(doingKindOf(mk('送外卖', '精神不错')) === 'order', '认送外卖')
ok(doingKindOf('你在：去海边·北堤的路上\n在做：走路') === 'walk', '认走路')
ok(doingKindOf('你在：家\n身体：累了') === 'idle', '没在做事 → idle')

// ② 记一笔
{
  const r = recordEnergy(mk('送外卖', '精神不错'), '精神不错', TMP, T0)
  ok(r && r.level === '精神不错', '记下了精力档位')
  ok(r && r.doing === 'order', '记下了在做的事')
  ok(r && r.day === DAY, '记了日期')
}

// ③ 同一分钟同一条不重复记
{
  const before = readEnergyLog(TMP, DAY).length
  recordEnergy(mk('送外卖', '精神不错'), '精神不错', TMP, T0 + 5000)
  ok(readEnergyLog(TMP, DAY).length === before, '同一分钟不重复记')
}

// ④ 掉了档要能算出来（这才是明天要的数据）
{
  recordEnergy(mk('送外卖', '精神不错'), '精神不错', TMP, T0)
  recordEnergy(mk('送外卖', '有点累'), '有点累', TMP, T0 + 30 * 60_000) // 30 分钟后掉一档
  const rows = readEnergyLog(TMP, DAY)
  ok(rows.length >= 2, '两条都记上了')
  const drain = measureDrain(TMP, DAY)
  const orderDrain = drain.filter((d) => d.doing === 'order')
  ok(orderDrain.length >= 1, '能算出「送外卖」的掉率')
  ok(orderDrain.some((d) => d.minutes === 30 && d.dropIdx === 1), `算出 30 分钟掉 1 档（${JSON.stringify(orderDrain[0])}）`)
}

// ⑤ 中间断太久（>2 小时）不算，免得把睡觉算成干活掉的
{
  const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-elog2-'))
  recordEnergy(mk('打零工', '精力充沛'), '精力充沛', TMP2, T0)
  recordEnergy(mk('打零工', '累了'), '累了', TMP2, T0 + 5 * 3600_000)
  const d = measureDrain(TMP2, DAY)
  ok(d.length === 0, '隔 5 小时的两条不算（中间多半睡了）')
  fs.rmSync(TMP2, { recursive: true, force: true })
}

// ⑥ 认不出的档位不记（别塞垃圾进去）
ok(recordEnergy('随便', '不知道啥', TMP, T0) === null, '认不出的档位不记')

// ⑦ 文件真的落在 yuyu 目录
ok(energyLogFile(TMP).endsWith('energy-log.jsonl'), '日志文件是 energy-log.jsonl')

// ⑧ 读不到文件不炸
{
  const TMP3 = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-elog3-'))
  ok(readEnergyLog(TMP3, DAY).length === 0, '没有文件 → 空数组')
  ok(measureDrain(TMP3, DAY).length === 0, '没有数据 → 空')
  fs.rmSync(TMP3, { recursive: true, force: true })
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
