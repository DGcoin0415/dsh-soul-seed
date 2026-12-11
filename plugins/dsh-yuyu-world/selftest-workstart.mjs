import { makePlaces } from './lib/places.mjs'

const h = makePlaces()
const calls = []
const now = Date.now()
const wake = { workGoal: { place: 'canteen', name: '青屿大学二食堂', pay: 35, at: now } }
const txt = [
  '你在：青屿大学二食堂',
  '打零工（world_do 填 work 上一班）：食堂帮工，打饭、收餐盘、擦桌子。一班 60 分钟，工钱 35 贝',
].join('\n')
await h({
  busy: false,
  decideText: txt,
  wake,
  now,
  callMcpTool: async (t, a) => { calls.push(`${t}:${a && a.id}`); return 'ok' },
  log: () => {},
  saveWake: () => {},
  markDoing: () => {},
})
console.log('到零工点发的命令:', calls.join(',') || '（没发）')
console.log('workGoal 清掉了:', !wake.workGoal)
console.log('今天上过的班:', JSON.stringify(wake.workDone))
