/**
 * 鱼世界 · 低单价闸自测（2026-12-14 加）
 *
 * master 说「实在没办法也送」——25 贝的线降到 15 贝（18/20 能送，8 贝那种还是别浪费额度）。
 * 测法：直接读 mcp-call.mjs 源码，断言阈值是 15、文案也是 15、没有残留的 25。
 * 为什么这么测：闸是内联在 mcp-call 里的，没导出纯函数；读源码是最直接的硬检查。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(__dirname, 'lib', 'mcp-call.mjs'), 'utf8')

let pass = 0
let fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.log('FAIL ' + m) } }

// ① 阈值是 15（不是 25）
ok(/Number\(_m\[1\]\) < 15/.test(src), '低单价闸阈值是 15 贝')

// ② 文案也是 15
ok(src.includes('低于 15 贝不接'), '报错文案写的是低于 15 贝')

// ③ 没有残留的 25 贝闸
ok(!/Number\(_m\[1\]\) < 25/.test(src), '没有残留的 25 贝闸')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
