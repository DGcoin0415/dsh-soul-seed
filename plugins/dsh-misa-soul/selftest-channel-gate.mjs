// 自测：渠道隔离（2026-12-13 master 定「微信那边说什么，只记着，不接话」）
import { renderCrossChannel, SHOW_CROSS_CONTENT, appendCrossChannel } from './lib/channel-gate.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
function ok(c, n) { if (c) { pass++; console.log('  ✓ ' + n) } else { fail++; console.log('  ✗ ' + n) } }

// 一、默认：内容不进正文
const out = renderCrossChannel(['[微信] master：那弄吧', '[QQ] master：随便说点'])
ok(out.length === 1, '默认只回一行，不逐条列内容')
ok(!/那弄吧/.test(out.join('\n')), '默认不注入原文（不会看到「master：那弄吧」）')
ok(/不是问话/.test(out[0]) && /别接/.test(out[0]), '明说「不是问话、别接」')
ok(/cross-channel\.jsonl/.test(out[0]), '告诉去哪查记录')
ok(SHOW_CROSS_CONTENT === false, '默认关闭内容展示')

// 二、空输入
ok(renderCrossChannel([]).length === 0, '没有动静就不注入')
ok(renderCrossChannel(null).length === 0, 'null 也不注入')

// 三、落盘（只记着）
const tmp = path.join(os.tmpdir(), `cross-channel-test-${Date.now()}.jsonl`)
appendCrossChannel(tmp, ['[微信] 一条记录'])
appendCrossChannel(tmp, ['[微信] 第二条'])
const rows = fs.readFileSync(tmp, 'utf8').split('\n').filter(Boolean)
ok(rows.length === 2, '落盘按条追加')
ok(rows.every((r) => { try { return typeof JSON.parse(r).text === 'string' } catch { return false } }), '每行是合法 JSON 且有 text')
fs.unlinkSync(tmp)

console.log(`\n${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
