// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

/**
 * 鱼世界状态 → 通用物表 / 事实槽位 的桥（2026-12-09 master 定）
 *
 * 为什么：world_now 里的「车停哪、电量多少、钱包多少贝、书读到第几段、菜地几号」
 * 以前只在 yuyu 工具回包里活着，通用检索（memory_objects / memory_facts）查不到。
 * 这里每次拿到新的 world_now 原文，就把「物 → 当前状态」落到
 *   ~/.dsh/memory-index/objects.jsonl   （vehicle/farm/book/place）
 *   ~/.dsh/memory-index/facts.jsonl     （贝余额 / 所在）
 * 只写「当前状态」和变更事件，不写推理；写失败只记日志，不影响主循环。
 *
 * 数据格式跟 dsh-memory-index/lib/objects.mjs 完全一致，可以直接互认。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { objectId } from '../../dsh-memory-index/lib/objects.mjs'
import { upsertFact } from '../../dsh-memory-index/lib/fact-slots.mjs'

const DIR = process.env.DSH_MEMORY_INDEX || path.join(os.homedir(), '.dsh', 'memory-index')
const FILE = path.join(DIR, 'objects.jsonl')

function readAll() {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l) } catch { return null }
    }).filter(Boolean)
  } catch { return [] }
}
function writeAll(rows) {
  fs.mkdirSync(DIR, { recursive: true })
  const tmp = FILE + '.tmp-bridge'
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, FILE)
}
function bjDay(ts) {
  return new Date(ts + 8 * 3600e3).toISOString().slice(0, 10)
}

/**
 * 找到或新建一个物；state 里同前缀的旧属性会被替换（位置=/电量=/车筐=/读到=/租期=）。
 * 返回 { row, added, changed }。
 */
function put(rows, name, { aliases = [], owner = '', usedFor = [], state = {}, event = '' } = {}) {
  const id = objectId(name, aliases)
  let row = rows.find((r) => r && r.id === id)
  let added = false
  if (!row) {
    row = { id, name, aliases: [...new Set(aliases)], owner, since: '', usedFor: [...new Set(usedFor)], props: [], neverWith: [], at: [], note: '', src: 'yuyu-world' }
    rows.push(row)
    added = true
  } else {
    row.aliases = [...new Set([...(row.aliases || []), ...aliases])]
    row.usedFor = [...new Set([...(row.usedFor || []), ...usedFor])]
    if (owner && !row.owner) row.owner = owner
  }
  const prefixes = Object.keys(state)
  const before = (row.props || []).join('|')
  const kept = (row.props || []).filter((p) => !prefixes.some((k) => String(p).startsWith(k + '=')))
  row.props = [...kept, ...prefixes.map((k) => `${k}=${state[k]}`)]
  const changed = before !== row.props.join('|')
  if (event && changed) {
    row.at = Array.isArray(row.at) ? row.at : []
    if (!row.at.some((e) => e && e.what === event)) row.at.push({ t: bjDay(Date.now()), what: event })
    if (row.at.length > 60) row.at = row.at.slice(-60)
  }
  return { row, added, changed }
}

/** 主入口：喂 world_now 原文，同步物表 + 事实槽位。返回摘要（给日志用）。 */
export function syncWorldObjects(text, { now = Date.now() } = {}) {
  const t = String(text || '')
  if (!t) return { ok: false, error: 'empty' }
  const rows = readAll()
  const hits = []
  const day = bjDay(now)

  const loc = (t.match(/你在：([^\n]+)/) || [])[1]
  if (loc) {
    hits.push(put(rows, '鱼世界角色所在', {
      aliases: ['所在', '现在在哪'],
      owner: '',
      state: { 位置: loc.trim() },
      event: `在${loc.trim()}`,
    }))
    try { upsertFact({ slot: '所在', value: loc.trim(), source: 'yuyu-world', at: new Date(now).toISOString() }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/obj-sync.mjs", e) }
  }

  const wallet = (t.match(/钱包：\s*([\d,]+)\s*贝/) || [])[1]
  if (wallet) {
    try { upsertFact({ slot: '贝余额', value: `${wallet.replace(/,/g, '')} 贝`, source: 'yuyu-world', at: new Date(now).toISOString() }) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/obj-sync.mjs", e) }
  }

  const bike = t.match(/电动车：停在([^（(\n]+)[（(]([^)）\n]+)[)）]/)
  if (bike) {
    const place = bike[1].trim()
    const detail = bike[2]
    const pct = (detail.match(/电还有\s*(\d+)%/) || [])[1]
    const basket = /车筐坏了/.test(detail)
    const state = { 位置: place }
    if (pct) state.电量 = `${pct}%`
    if (basket) state.车筐 = '坏了'
    hits.push(put(rows, '电动车', {
      aliases: ['车', '小电驴', 'ebike'],
      owner: 'master',
      usedFor: ['送外卖', '买菜', '远路'],
      state,
      event: `停在${place}${pct ? `，电${pct}%` : ''}${basket ? '，车筐坏了' : ''}`,
    }))
  }

  const farm = t.match(/菜地：([^（(\n]+)[（(]([^)）\n]+)[)）]/)
  if (farm) {
    hits.push(put(rows, '菜地', {
      aliases: ['北坡菜园', '北坡的地'],
      owner: '',
      usedFor: ['种菜', '收菜'],
      state: { 位置: farm[1].trim(), 租期: farm[2].trim() },
    }))
  }

  // 读的书：· 《书名》 id —— 作者，N 段，…读到第 x/N 段
  for (const m of t.matchAll(/·\s*《([^》]+)》[^\n]*?读到第\s*(\d+)\/(\d+)\s*段/g)) {
    const [, title, cur, total] = m
    hits.push(put(rows, `《${title}》`, {
      aliases: [title],
      owner: '',
      usedFor: ['读书'],
      state: { 读到: `第 ${cur}/${total} 段` },
      event: `读到第 ${cur}/${total} 段`,
    }))
  }

  // 今天到过的地点：只建名、记一次「到过」，不去猜用途
  const visited = (t.match(/今天到现在：到过([^；\n]+)/) || [])[1]
  if (visited) {
    for (const p of visited.split(/[、,，]/).map((x) => x.trim()).filter((x) => x.length >= 2 && x.length <= 12).slice(0, 12)) {
      hits.push(put(rows, p, { usedFor: ['去过的地点'], event: `${day} 到过` }))
    }
  }

  writeAll(rows)
  return {
    ok: true,
    objects: hits.length,
    added: hits.filter((h) => h.added).length,
    changed: hits.filter((h) => h.changed).length,
  }
}

// 命令行自测：node lib/obj-sync.mjs --from-wake
if (path.resolve(process.argv[1] || '') === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  try {
    const wakeFile = path.join(os.homedir(), '.dsh', 'yuyu', 'wake.json')
    const wake = JSON.parse(fs.readFileSync(wakeFile, 'utf8'))
    const r = syncWorldObjects(wake.lastNowText || '')
    console.log(JSON.stringify(r))
  } catch (e) {
    console.log('ERR ' + (e && e.message))
    process.exit(1)
  }
}
