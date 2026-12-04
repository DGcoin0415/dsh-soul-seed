#!/usr/bin/env node
// dsh-iterate 命令行版（不装插件也能试）
//   node cli.mjs status
//   node cli.mjs scan
//   node cli.mjs pack [top]
//   node cli.mjs list
//   node cli.mjs done <id>
//   node cli.mjs skip <id>
import { collect, existingPacks, mark, scanText, statusText } from './index.js'
import { writePacks } from './lib/pack.mjs'

const [action = 'status', arg] = process.argv.slice(2)

function out(s) {
  process.stdout.write(s + '\n')
}

if (action === 'status') out(statusText())
else if (action === 'scan') out(scanText(10))
else if (action === 'list') {
  const packs = existingPacks()
  out(packs.length ? packs.map((p) => p.name).join('\n') : '还没出过候选包')
} else if (action === 'pack') {
  const items = collect()
  if (!items.length) out('没有待改的新条目')
  else out(writePacks(items, Number(arg) || 1).join('\n'))
} else if (action === 'done' || action === 'skip') out(mark(action, arg))
else out('用法：node cli.mjs status|scan|pack [top]|list|done <id>|skip <id>')
