import { putFlow, renderFlow, listFlows } from './lib/cookbook.mjs'

// 只放「回执证实过」的；没跑通的标 todo（A12 不许编）
const seed = [
  ['work-shift', {
    trigger: '想上班：看到店写着「打零工 X 贝一班」',
    steps: [
      { tool: 'world_go', args: { place: '<店 id>', by: 'walk' }, note: '出门一定带 by' },
      { tool: 'world_do', args: { id: 'work' }, note: '到店再上工；带充电的店先插电' },
      { tool: 'world_do', args: { id: 'task-1' }, note: '班活来了立刻发，10 分钟内，4 件都要处理' },
    ],
    verify: '回执「下班了：在 X 打零工（a–b），处理了 4 件活、没顾上 0 件，拿到 N 贝」',
    status: 'verified',
    why: '12-09 20:29–21:29 海鲜排档实跑：4 件全清，拿到 65 贝',
  }],
  ['eat-bbq', {
    trigger: '晚上在家/在店，饿了想点一份烧烤',
    steps: [{ tool: 'world_do', args: { id: 'bbq' }, note: '单价 40 贝左右，20 分钟' }],
    verify: '回执「点一份烧烤」，随后出现吃的两条记录',
    status: 'verified',
    why: '12-09 21:58 实跑：1399→1359，只扣一次 40 贝',
  }],
  ['go-home-taxi', {
    trigger: '22 点后人在外面、走回家要一分钟以上',
    steps: [{ tool: 'world_go', args: { place: 'home', by: 'taxi' }, note: '别让 by 落下，世界会按骑车默认' }],
    verify: '回执「到达：家」，时间明显短于步行',
    status: 'verified',
    why: '12-09 22:47 实跑：打车 23 贝，比走 79 分钟快',
  }],
  ['wake-up', {
    trigger: 'world_now 显示「在做：睡觉」',
    steps: [{ tool: 'world_do', args: { id: 'wake' }, note: '睡觉闸和去重闸都已放行，之前卡住是括号提示被当成内容' }],
    verify: '回执里「在做」不再是睡觉 / 历史出现起床',
    status: 'todo',
    why: '卡了一上午，等重启后跑通一次再标 verified',
  }],
  ['eat-out', {
    trigger: '饿了，家里没吃的，外面有早点/饭馆',
    steps: [
      { tool: 'world_update', args: { outfit: '<厚衣服 id>' }, note: '外面冷才换；睡衣不能出门' },
      { tool: 'world_go', args: { place: '<店 id>', by: 'walk' } },
      { tool: 'world_do', args: { id: '<店里的吃 id>' } },
    ],
    verify: '回执「到店」「开始吃」',
    status: 'todo',
    why: '今天 08:23 那条被世界拒（by 没带全），修好后待验证',
  }],
]

for (const [id, entry] of seed) {
  const r = putFlow(id, entry)
  console.log(r.ok ? `存好 ${id}` : `${id} 失败：${r.why}`)
}
console.log('\n--- 现在库里有 ---')
for (const f of listFlows()) console.log(`${f.status === 'verified' ? '✅' : '⬜'} ${f.id}　${f.trigger}`)
console.log('\n--- 示例 ---')
console.log(renderFlow('work-shift'))
