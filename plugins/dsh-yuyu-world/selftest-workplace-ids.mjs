// 招工点 / 充电点清单自检（2026-12-13 master 定：清单里的 id 必须真存在，不靠人肉核）
// 根因：WORK_PLACES 里写了 shili-res / shili-campus / nuanzhao-shelter / zaochun-baozi 四个假 id，
// 闸永远打不中，等于白写；而且充电点被当招工点拦过。以后每次改清单，跑这个就报。
import fs from 'node:fs'
import path from 'node:path'
const HOME = process.env.USERPROFILE || process.env.HOME
const YU = path.join(HOME, '.dsh', 'yuyu')
const SRC = path.join(HOME, '.dsh', 'plugins', 'dsh-yuyu-world', 'lib', 'mcp-call.mjs')

let pass = 0, fail = 0
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')) }
}

const src = fs.readFileSync(SRC, 'utf8')
const m = src.match(/const WORK_PLACES = new Set\(\[([\s\S]*?)\]\)/)
ok('mcp-call.mjs 里能找到 WORK_PLACES', Boolean(m))
const listed = m ? [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1]) : []
ok('WORK_PLACES 至少 1 个 id', listed.length > 0, '解析到 ' + listed.length + ' 个')

const placeIds = JSON.parse(fs.readFileSync(path.join(YU, 'place-ids.json'), 'utf8'))
const placeFlat = JSON.stringify(placeIds)
const charge = JSON.parse(fs.readFileSync(path.join(YU, 'charge-points.json'), 'utf8'))
const chargeIds = (Array.isArray(charge.points) ? charge.points : []).map((p) => String(p.id || p.place || ''))

for (const id of listed) {
  ok('招工点 id 在台账里存在：' + id, placeFlat.includes('"' + id + '"'))
  ok('招工点不是充电点（充电点要免闸）：' + id, !chargeIds.includes(id))
}

// 反向：真实存在的充电点不该被列进招工点
for (const c of chargeIds) {
  ok('充电点没被误列进招工点：' + c, !listed.includes(c))
}

console.log('\n' + pass + ' 过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
