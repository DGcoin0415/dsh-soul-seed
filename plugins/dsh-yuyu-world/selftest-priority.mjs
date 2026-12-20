// 自测：master 指令压过插件闸（2026-12-12 master 定）
import { masterWantsWork, workGateYields } from './lib/priority.mjs'

let pass = 0, fail = 0
const ck = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++; else { fail++; console.log(`✗ ${name}: ${JSON.stringify(got)} 应为 ${JSON.stringify(want)}`) }
}

// ① 桥里有「去打工」→ 让路
ck('桥里点名打工 → 闸让路',
  workGateYields({ manualTasks: [{ text: '海鲜排档下工后去海边', done: false }, { text: '先去打工', done: false }] }).yield,
  true)

// ② 桥里没有打工 → 不让路（闸照常拦）
ck('桥里没点名 → 不让路', workGateYields({ manualTasks: [{ text: '去海边钓鱼', done: false }] }).yield, false)

// ③ 已完成的待办不算
ck('已完成的待办不算', workGateYields({ manualTasks: [{ text: '去打工', done: true }] }).yield, false)

// ④ 过期的待办不算
ck('过期待办不算', workGateYields({ manualTasks: [{ text: '去打工', expired: true }] }).yield, false)

// ⑤ 2026-12-19 收窄：轨道里有打工步只是预排，不算 master 当场点名 → 不让路（贴单窗开着先看单）
ck('轨道里有打工 → 不让路', workGateYields({ track: [{ i: 1, text: '在海鲜排档打零工', state: 'pending' }] }).yield, false)

// ⑥ 什么都不传 → 不让路（不误放行）
ck('空参数 → 不让路', workGateYields({}).yield, false)

// ⑦ masterWantsWork 直接判
ck('masterWantsWork 认「上工」', masterWantsWork([{ text: '上工去' }]), true)
ck('masterWantsWork 认「work」', masterWantsWork([{ id: 'work' }]), true)

console.log(`${pass}/${pass + fail} 通过`)
process.exit(fail ? 1 : 0)
