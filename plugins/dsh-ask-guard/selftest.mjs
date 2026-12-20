// ask-guard 自测：只测纯函数，不依赖 DSH 运行时
import { classifyAsk, hintFor } from './lib/classify.mjs'

let pass = 0, fail = 0
const ck = (name, got, want) => {
  const ok = got === want
  ok ? pass++ : fail++
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok ? '' : `  得 ${JSON.stringify(got)} 应 ${JSON.stringify(want)}`))
}

// 方案
ck('怎么改 → plan', classifyAsk('这几个问题怎么改？'), 'plan')
ck('怎么弄 → plan', classifyAsk('那你看着怎么弄'), 'plan')
// 根因
ck('什么问题 → root', classifyAsk('这都是什么问题啊'), 'root')
ck('为什么不想 → root', classifyAsk('为什么不想？'), 'root')
// 事实
ck('改了吗 → fact', classifyAsk('那你改了吗？'), 'fact')
ck('有没有 → fact', classifyAsk('有没有同类问题'), 'fact')
// 不匹配
ck('闲聊 → null', classifyAsk('今天天气不错'), null)
ck('空 → null', classifyAsk(''), null)

// 提示句非空且带前缀要求
ck('plan 有提示', typeof hintFor('怎么改') === 'string' && hintFor('怎么改').includes('≥3'), true)
ck('root 有提示', hintFor('为什么').includes('查证'), true)
ck('fact 有提示', hintFor('改了吗').includes('证据'), true)

console.log(`\n${pass} 过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
