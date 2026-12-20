// selftest-place-causes.mjs — 鱼世界实战因果：记边去重 + 出发按目的地查（2026-12-18 master 定）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recordPlaceLesson, findPlaceCauses } from './lib/memory-causes.mjs'

let pass = 0, fail = 0
const t = (name, ok) => { if (ok) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name) } }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'place-causes-'))
try {
  const a = recordPlaceLesson({ dir, placeId: 'fengling-rice', placeName: '枫岭米粉', cause: '去枫岭米粉打零工（work）', effect: '人手够了（8/8），最早 09:20 有人下班', tags: ['零工', '满员'] })
  t('首次写入成功', a.written === true)
  const b = recordPlaceLesson({ dir, placeId: 'fengling-rice', placeName: '枫岭米粉', cause: '去枫岭米粉打零工（work）', effect: '人手够了（8/8），最早 09:20 有人下班' })
  t('同一条不重复写', b.written === false)

  const hit1 = findPlaceCauses({ dir, placeId: 'fengling-rice', placeName: '枫岭米粉' })
  t('按地名/地点 id 查到', hit1.length === 1 && hit1[0].effect.includes('人手够了'))
  const hit2 = findPlaceCauses({ dir, placeId: 'beipo-buns', placeName: '北坡包子铺' })
  t('别家查不到（不硬扯）', hit2.length === 0)
  const hit3 = findPlaceCauses({ dir, placeId: 'fengling-rice', placeName: '枫岭米粉', purpose: '外卖单' })
  t('目的一对不上就不给', hit3.length === 0)
  const hit4 = findPlaceCauses({ dir, placeId: 'fengling-rice', placeName: '枫岭米粉', purpose: '零工' })
  t('目的一对得上就给', hit4.length === 1)
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}
console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
