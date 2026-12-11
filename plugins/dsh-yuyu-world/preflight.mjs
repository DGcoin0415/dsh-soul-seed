/**
 * fish world · 动手前查一遍（2026-12-10 master 定）
 *
 * master 的原话：「以后像这种可以用老功能能实现的做到更好的，要提醒我，
 * 写到相关插件和代码里，不然等我想起来钱就白花了。」
 *
 * 为什么要它：今天好几次是**已经有现成的**还去新写——
 *   - 起床闸明明有 doing-gate，又去另写一层；
 *   - 出门的走法 world_find 早列好了，却去猜 by 的英文名；
 *   - 轨道系统本来就有 track，又另造了一份。
 * 新写一份的代价是：重复维护、互相打架、还得再花一轮 token 去调。
 *
 * 用法：node preflight.mjs <关键词>
 *   例：node preflight.mjs 出门
 *
 * 输出三段：
 *   ① 现有的模块/函数里有没有相关的（文件名 + 命中的函数名）
 *   ② 成功流程库里有没有（cookbook）
 *   ③ 轨道里有没有（地点/时段）
 * 结论按「已经有了 / 可能要扩 / 查不到，可以新写」给。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listFlows } from './lib/cookbook.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const q = String(process.argv[2] || '').trim()
if (!q) {
  console.log('用法：node preflight.mjs <关键词>')
  process.exit(2)
}

// 关键词扩几个同义，命中率高一点
const kws = [...new Set([q, ...q.split(/[\s,，、]+/).filter(Boolean)])]

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      walk(p, out)
    } else if (/\.(mjs|js)$/.test(e.name)) out.push(p)
  }
  return out
}

const files = walk(HERE).filter((f) => !/^_|sim-|selftest-/.test(path.basename(f)))
const hits = []
for (const f of files) {
  let text = ''
  try { text = fs.readFileSync(f, 'utf8') } catch { continue }
  for (const k of kws) {
    if (!text.includes(k)) continue
    // 抽出命中的 export function / export const
    const fns = [...text.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
    const names = fns.filter((n) => n.toLowerCase().includes(k.toLowerCase())) 
    const allExport = fns.length ? fns.slice(0, 8) : []
    hits.push({
      file: path.relative(HERE, f),
      kw: k,
      matchedNames: names,
      exports: allExport,
    })
    break
  }
}

console.log(`\n=== ① 代码里跟「${q}」有关的 ===`)
if (!hits.length) {
  console.log('（没找到）')
} else {
  for (const h of hits) {
    const nm = h.matchedNames.length ? `　函数名也对得上：${h.matchedNames.join(', ')}` : ''
    console.log(`- ${h.file}${nm}`)
    if (!h.matchedNames.length && h.exports.length) console.log(`    它导出：${h.exports.join(', ')}`)
  }
}

console.log(`\n=== ② 成功流程库里有吗 ===`)
const flows = listFlows().filter((f) => kws.some((k) => (f.id + f.trigger).includes(k)))
if (!flows.length) console.log('（没有）')
else for (const f of flows) console.log(`- ${f.id}（${f.status}）${f.trigger}`)

console.log(`\n=== ③ 轨道里有吗 ===`)
try {
  const tr = path.join(process.env.USERPROFILE || '', '.dsh', 'yuyu', 'tracks.json')
  if (fs.existsSync(tr)) {
    const j = JSON.parse(fs.readFileSync(tr, 'utf8'))
    const list = Array.isArray(j) ? j : Object.values(j)
    const m = list.filter((x) => kws.some((k) => JSON.stringify(x).includes(k)))
    if (!m.length) console.log('（没有）')
    else for (const x of m.slice(0, 6)) console.log(`- ${x.id || x.name || '?'}：${(x.note || x.why || '').slice(0, 40)}`)
  } else {
    console.log('（没有 tracks.json，用 yuyu_auto action=track list 看）')
  }
} catch (e) {
  console.log(`（轨道读不动：${e.message}）`)
}

console.log(`\n=== 结论 ===`)
if (hits.length || flows.length) {
  console.log('⚠ 已经有相关的东西了：**先扩现成的，别新写一份**。')
  console.log('  写之前跟 master 说一句「这个 xx.mjs 里已经有了，我扩它还是另起？」')
} else {
  console.log('查不到现成的，可以新写；但仍建议先看一眼 lib/ 目录名有没有近似的。')
}
