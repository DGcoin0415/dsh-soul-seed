// 本地 CLI：不开会话也能查
// 用法：node intent.mjs "翻个身"
//       node intent.mjs 压缩
// 退出码：0 命中（或查到）｜1 表里没有
import { lookup } from './index.js'

const query = process.argv.slice(2).join(' ').trim()
if (!query) {
  console.error('用法：node intent.mjs "master 的说法"')
  process.exit(2)
}

let r
try {
  r = lookup(query)
} catch (e) {
  console.error(`查不了：${e?.message || e}`)
  process.exit(2)
}

console.log(r.message)
process.exit(r.ok ? 0 : 1)
