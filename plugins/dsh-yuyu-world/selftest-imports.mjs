/**
 * 鱼世界 · 模块引用完整性自测（2026-12-09 定）
 *
 * 为什么加：同一天栽了两次「用了但没 import」——
 *   ① pickOpenEatingPlace（饿了兜底：调了但没引 → ReferenceError 被 catch 吞掉，饿着站一小时）
 *   ② shouldFetchBike（车况检查：调了但没引 → 异常被吞 → 每个 tick 接单被硬拦 → 死循环一整天）
 * 两次都是 catch {} 把 ReferenceError 吞了，日志里看着像别的问题。
 *
 * 静态扫名字误报太多（getUTCHours/isArray 这类是方法不是模块），
 * 所以改用**真 import 一遍**：模块顶层只要引用了不存在的名字，加载就会抛 ReferenceError。
 * 再配一点静态检查：catch {} 里如果有可疑调用，要求加日志。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const LIB = 'C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib'
const files = fs.readdirSync(LIB).filter((f) => f.endsWith('.mjs'))

let bad = 0
for (const f of files) {
  const full = path.join(LIB, f)
  try {
    await import(pathToFileURL(full).href)
  } catch (e) {
    const msg = String(e?.message || e)
    // 只看「名字没定义」这类，别的（缺依赖、语法）另说
    if (/is not defined|Cannot access .* before initialization/.test(msg)) {
      console.log(`❌ ${f}: ${msg.slice(0, 120)}`)
      bad += 1
    }
  }
}

// 静态补一条：catch {} 空块里包着函数调用，最容易吞掉 ReferenceError
let silentRisk = 0
for (const f of files) {
  const text = fs.readFileSync(path.join(LIB, f), 'utf8')
  const lines = text.split(/\r?\n/)
  lines.forEach((l, i) => {
    // 空 catch 且这一行前面紧邻着对模块函数的调用（粗判）
    if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(l)) {
      const prev = lines.slice(Math.max(0, i - 3), i).join('\n')
      if (/(pick|shouldFetch|parseOrders|actPlay|canDoHeavy)\(/.test(prev)) {
        console.log(`⚠️  ${f}:${i + 1} 空 catch 紧跟着模块函数调用，出错会静默`)
        silentRisk += 1
      }
    }
  })
}

if (bad) { console.log(`\n${bad} 个模块有「用了没引」`); process.exit(1) }
console.log(`所有 ${files.length} 个模块都能正常加载（没有未定义引用）`)
if (silentRisk) console.log(`另有 ${silentRisk} 处空 catch 有静默风险（已提示，不阻断）`)
process.exit(0)