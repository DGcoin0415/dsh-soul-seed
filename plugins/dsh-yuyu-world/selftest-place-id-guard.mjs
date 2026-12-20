// 猜地名 id 闸自检（2026-12-16 master 定）
// 病根：把「湾里人家」猜成 wanli 就发 world_go，世界回 E_UNKNOWN 才发现。
// 口径：发之前拿 place-ids.json 核对，已知 id/别名放行，表外 id 拦下并提示 world_find，空表跳过。
// 跑法：node selftest-place-id-guard.mjs（退出码 0 = 全过）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlaceTable, loadPlaceTable, checkPlaceId } from './lib/place-id-guard.mjs'
import { resolvePlace, loadPlaceIds, PLACE_ALIAS } from './lib/place-alias.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const YU = path.join(process.env.USERPROFILE || os.homedir(), '.dsh', 'yuyu')

let pass = 0
let fail = 0
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')) }
}

// ---- 1. 空表 / 读不到：跳过不拦，别误伤 ----
const emptyTable = buildPlaceTable({})
ok('空表标记为空', emptyTable.empty === true)
ok('空表时未知 id 也放行（跳过不拦）', checkPlaceId('wanli', emptyTable).ok === true && checkPlaceId('wanli', emptyTable).skipped === true)
ok('坏数据（null）也是空表', buildPlaceTable(null).empty === true)
const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuyu-placeid-empty-'))
const missingTable = loadPlaceTable(missingDir)
ok('place-ids.json 读不到 → 空表、跳过不拦', missingTable.empty === true && checkPlaceId('wanli', missingTable).skipped === true)
ok('空地点直接放行（交给别处判）', checkPlaceId('', buildPlaceTable({ 二食堂: { id: 'canteen' } })).skipped === true)

// ---- 2. 真实台账：已知 id 放行 ----
const realTable = loadPlaceTable(YU)
ok('真实台账非空', realTable.empty === false && realTable.ids.size > 1, 'ids=' + realTable.ids.size)
ok('已知 id canteen 放行', checkPlaceId('canteen', realTable).ok === true, JSON.stringify(checkPlaceId('canteen', realTable)))
ok('已知 id res-kitchen 放行', checkPlaceId('res-kitchen', realTable).ok === true)
ok('已知 id snack-street 放行', checkPlaceId('snack-street', realTable).ok === true)
ok('内置回家 id home 放行', checkPlaceId('home', realTable).ok === true)
ok('首尾空格 / 大小写规范化后放行', checkPlaceId('  CANTEEN ', realTable).ok === true)

// ---- 3. 猜的 id（没登记的）被拦，带 E_RULE + world_find 提示 ----
// 2026-12-17 起别名表登记了 wanli→res-kitchen（模型常把湾里人家写成拼音），
// wanli 走「别名 → 已知 id」放行；这里改用没登记的猜法验拦截。
const GUESSED = 'wanli-guess'
const blocked = checkPlaceId(GUESSED, realTable)
ok('猜的未登记 id wanli-guess 被拦', blocked.ok === false)
ok('拦截文案带 E_RULE', /\[E_RULE\]/.test(String(blocked.message || '')))
ok('拦截文案提示先用 world_find 查准 id', /world_find/.test(String(blocked.message || '')))
ok('拦截文案带上猜的 id 本身', blocked.message.includes(GUESSED))
ok('边界：prefix 相似的 canteen2 被拦', checkPlaceId('canteen2', realTable).ok === false)
ok('边界：分类词 snack 不是真 id（真 id 是 snack-street）→ 被拦', checkPlaceId('snack', realTable).ok === false)
ok('边界：空串外的空白不误拦（skipped，交给别处）', checkPlaceId('   ', realTable).skipped === true)

// ---- 4. 别名/台账名：指向已知 id 的放行，指向表外的不认 ----
const table = buildPlaceTable({
  二食堂: { name: '二食堂', id: 'canteen' },
  湾里人家: { name: '湾里人家', id: 'res-kitchen' },
})
ok('fixture 台账名 二食堂 → canteen 放行', checkPlaceId('二食堂', table).ok === true && checkPlaceId('二食堂', table).id === 'canteen')
ok('fixture 台账名 湾里人家 → res-kitchen 放行', checkPlaceId('湾里人家', table).ok === true && checkPlaceId('湾里人家', table).id === 'res-kitchen')
const badAlias = buildPlaceTable({ 二食堂: { name: '二食堂', id: 'canteen' } }, { alias: { 坏别名: 'wanli', 好别名: 'canteen' } })
ok('别名表指向表外 id（wanli）→ 不认、照样拦', checkPlaceId('坏别名', badAlias).ok === false)
ok('别名表指向已知 id（canteen）→ 放行', checkPlaceId('好别名', badAlias).ok === true && checkPlaceId('好别名', badAlias).id === 'canteen')

// ---- 5. resolvePlace 用真实台账：湾里人家不再被掰成 wanli ----
const r1 = resolvePlace('湾里人家', { ids: realTable.ids, names: realTable.nameToId })
ok('resolvePlace：湾里人家 → res-kitchen（不是 wanli）', r1.id === 'res-kitchen' && r1.why === '台账名', JSON.stringify(r1))
ok('resolvePlace：湾里人家解析后过闸', checkPlaceId(r1.id, realTable).ok === true)
const r2 = resolvePlace('wanli', { ids: realTable.ids, names: realTable.nameToId })
ok('resolvePlace：wanli 是登记的拼音别名 → res-kitchen', r2.id === 'res-kitchen' && ['别名表', '台账名'].includes(r2.why) && checkPlaceId(r2.id, realTable).ok === true, JSON.stringify(r2))
ok('别名表：wanli 指向 res-kitchen（与守卫「指向已知 id 才认」一致）', PLACE_ALIAS.wanli === 'res-kitchen')
const r3 = resolvePlace(GUESSED, { ids: realTable.ids, names: realTable.nameToId })
ok('resolvePlace：未登记的猜法原样返回交给闸拦', r3.id === GUESSED && checkPlaceId(r3.id, realTable).ok === false, JSON.stringify(r3))
ok('resolvePlace：二食堂 → canteen', resolvePlace('二食堂', { ids: realTable.ids, names: realTable.nameToId }).id === 'canteen')
ok('resolvePlace：铁马修车的口语写法（tiema-repair / 铁马修车）→ tiema-bike', ['tiema-repair', '铁马修车', '铁马修车铺'].every((x) => resolvePlace(x, { ids: realTable.ids, names: realTable.nameToId }).id === 'tiema-bike'))
ok('loadPlaceIds 读的是 value.id（含 res-kitchen）', loadPlaceIds(YU).has('res-kitchen') && loadPlaceIds(YU).has('canteen'))
ok('loadPlaceIds 不再把分类 key snack 当 id', loadPlaceIds(YU).has('snack') === false)

// ---- 6. 接线：sendMcpCall 里真的调了这道闸（不是死代码） ----
const srcMcp = fs.readFileSync(path.join(HERE, 'lib', 'mcp-call.mjs'), 'utf8')
ok('mcp-call.mjs 导入了 place-id-guard', /place-id-guard\.mjs/.test(srcMcp))
ok('mcp-call.mjs 发出前调 checkPlaceId', /checkPlaceId\(\s*argumentsObj\.place/.test(srcMcp))
ok('mcp-call.mjs 覆盖 world_go/do/say 的 place 参数', /\^world_\(go\|do\|say\)\$/.test(srcMcp))
const srcAlias = fs.readFileSync(path.join(HERE, 'lib', 'place-alias.mjs'), 'utf8')
ok('place-alias 不再把湾里人家写死成 wanli', !/湾里人家\s*:\s*'wanli'/.test(srcAlias))
// 2026-12-18：拦下时给候选——错写的 tiema-repair 能认出是铁马修车铺；完全不像的词给空
{
  const { suggestPlaces } = await import('./lib/place-id-guard.mjs')
  const real = loadPlaceTable(YU)
  const sg = suggestPlaces('tiema-repair', real)
  ok('suggestPlaces：tiema-repair → 认得出铁马修车铺（tiema-bike），且只有这一个', sg.length === 1 && sg[0].id === 'tiema-bike' && sg[0].score >= 3, JSON.stringify(sg))
  ok('suggestPlaces：胡乱写的词给空（不乱指路）', suggestPlaces('zzzqqq-nowhere', real).length === 0)
  ok('mcp-call.mjs 拦下时用 suggestPlaces 给候选', /suggestPlaces\(badPlace, table/.test(srcMcp))
}

console.log('\n' + pass + ' 过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
