#!/usr/bin/env node
// dsh-guards 命令行版（不装插件也能试）
//   node cli.mjs ref "上次说的那个插件"
//   node cli.mjs routine
//   node cli.mjs time "08:30"  |  node cli.mjs time "every 3"
import { refRecall, routineStatus, timeValidate } from './lib/guards.mjs'

const [action, ...rest] = process.argv.slice(2)
const arg = rest.join(' ')

if (action === 'ref') console.log(refRecall(arg).text)
else if (action === 'routine') console.log(routineStatus())
else if (action === 'time') {
  const r = timeValidate(arg)
  console.log(r.text)
  if (!r.ok) process.exit(1)
} else {
  console.log('用法：node cli.mjs ref "<原句>" | routine | time "<HH:MM 或 every N>"')
}
