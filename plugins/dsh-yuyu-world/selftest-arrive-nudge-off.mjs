// 自测：到站补动作已删（2026-12-13 master 定）
// 根因：到站 3 分钟没动作，插件自己补一个白给动作——19:50 到榕下米粉是为了看外卖单，
// 被补成 lu-fen 吃上了，跟当下要干的事完全不搭。
import fs from 'node:fs'
import path from 'node:path'
import './lib/wake-tick.mjs'

let pass = 0, fail = 0
function ok(c, n) {
  if (c) { pass++; console.log('  ✓ ' + n) }
  else { fail++; console.log('  ✗ ' + n) }
}

const src = fs.readFileSync(path.resolve('lib/wake-tick.mjs'), 'utf8')
ok(!/到站补动作：发了/.test(src), '没有「到站补动作」自动发命令')
ok(!/arrive-nudge/.test(src), '没有 arrive-nudge 分支')
ok(!/发呆兜底：发了/.test(src), '没有「发呆兜底」自动发命令')
ok(/2026-12-13 master 定（删/.test(src), '留了删除说明')

// 家里自动生活杂项也不再自己发动作
const homeSrc = fs.readFileSync(path.resolve('lib/home-life.mjs'), 'utf8')
ok(!/生活杂项失败/.test(homeSrc), '家里生活杂项自动轮做已删')

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
