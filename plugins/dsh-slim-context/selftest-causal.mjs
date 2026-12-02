/**
 * causal-tags 自测：node selftest-causal.mjs
 * 只测纯函数，不碰会话、不连网、不调模型。
 */
import { extractCausalPairs, messageText, CAUSAL_RULE_COUNT } from './lib/causal-tags.mjs'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass += 1
    console.log(`PASS  ${name}`)
  } else {
    fail += 1
    console.log(`FAIL  ${name}${extra ? `（${extra}）` : ''}`)
  }
}

// 1. 因为…所以…
{
  const p = extractCausalPairs([{ seq: 7, text: '因为子代理把字符串塞进会话，所以整个会话打不开。' }])
  ok('因为…所以… 抽出一条', p.length === 1, JSON.stringify(p))
  ok('因是对的前半句', p[0]?.cause.includes('字符串'), p[0]?.cause)
  ok('果是对的后半句', p[0]?.effect.includes('打不开'), p[0]?.effect)
  ok('seq 带上了', p[0]?.seq === 7)
  ok('tags 标了 because', Array.isArray(p[0]?.tags) && p[0].tags.includes('because'))
}

// 2. 导致
{
  const p = extractCausalPairs('缓存没命中导致单次调用一块多。')
  ok('导致 抽出因果', p.length === 1 && p[0].cause.includes('缓存') && p[0].effect.includes('一块多'), JSON.stringify(p))
}

// 3. 于是/因此
{
  const p = extractCausalPairs([{ seq: 1, text: '日志里一直腾出 0 字，于是归档没生效。' }])
  ok('于是 抽出因果', p.length === 1 && p[0].tags.includes('cause-effect'), JSON.stringify(p))
}

// 4. 定了…然后
{
  const p = extractCausalPairs([{ seq: 2, text: '定了先重启，然后就按顺序办。' }])
  ok('定了…然后 抽出一条', p.length >= 1, JSON.stringify(p))
}

// 5. 没有因果词 → 不编
{
  const p = extractCausalPairs([{ seq: 3, text: '今天天气不错，咱吃了白米饭。' }])
  ok('没因果词就不抽', p.length === 0, JSON.stringify(p))
}

// 6. 去重
{
  const p = extractCausalPairs([
    { seq: 4, text: '因为 A，所以 B。' },
    { seq: 5, text: '因为 A，所以 B。' },
  ])
  ok('同一对只记一次', p.length === 1, JSON.stringify(p))
}

// 7. 消息对象形态（content 数组）
{
  const msg = { seq: 9, content: [{ type: 'text', text: '因为超时，所以被掐了。' }] }
  ok('content 数组能取文本', messageText(msg).includes('超时'))
  const p = extractCausalPairs([msg])
  ok('消息对象能抽出因果', p.length === 1 && p[0].seq === 9, JSON.stringify(p))
}

// 8. 空输入不炸
{
  ok('空输入返回空数组', extractCausalPairs([]).length === 0)
  ok('undefined 不炸', extractCausalPairs(undefined).length === 0)
}

// 9. 上限
{
  const many = []
  for (let i = 0; i < 30; i += 1) many.push({ seq: i, text: `因为原因${i}，所以结果${i}。` })
  const p = extractCausalPairs(many, { maxPairs: 5 })
  ok('maxPairs 生效', p.length === 5, String(p.length))
}

ok('规则条数 > 0', CAUSAL_RULE_COUNT > 0)

console.log(`\n结果：${pass} 通过，${fail} 失败`)
process.exitCode = fail === 0 ? 0 : 1
