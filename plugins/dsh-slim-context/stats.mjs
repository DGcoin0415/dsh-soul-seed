// 统计 slim-context 压掉了多少（读落盘账本 stats.json，重启不丢）
// 用法：node stats.mjs
import { summary } from './lib/stats-store.mjs'

const { rows, total, updatedAt } = summary()
if (!rows.length) {
  console.log('账本还空着（stats.json 里没有记录）')
  process.exit(0)
}
console.log(`累计：压缩 ${total.trims} 次，扔 ${total.dropped} 条工具输出，腾出约 ${total.chars.toLocaleString()} 字\n`)
console.log('会话(后 8 位)     次数   扔条数      腾出字数')
for (const r of rows) {
  const sid = String(r.sid).slice(-8)
  console.log(`${sid.padEnd(12)} ${String(r.trims).padStart(5)} ${String(r.dropped).padStart(8)} ${String(r.chars.toLocaleString()).padStart(12)}`)
}
console.log(`\n≈ ${Math.round(total.chars / 4).toLocaleString()} token 量级（4 字 1 token 粗算，中文实际更高）`)
if (updatedAt) console.log('最近一次记账：' + new Date(updatedAt).toLocaleString('zh-CN', { hour12: false }))
