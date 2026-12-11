import { parseWorkPlaces, pickBestWork, workWhy } from './lib/work-place.mjs'

// 已经走过 8 分钟到了二食堂（35 贝）。这时候往前 5 分钟内还有两家：
//   暖爪 35 贝（同价，不值得再走）
//   潮汐 55 贝（更高，值得再走 4 分钟）
const txt = [
  '· 青屿大学二食堂 canteen（大学城 · 打零工 35 贝一班）步行 8 分钟',
  '· 暖爪宠物收容所 nuanzhao-shelter（大学城 · 打零工 35 贝一班）步行 3 分钟',
  '· 潮汐生活超市 tide-mart（海滨区 · 打零工 55 贝一班）步行 4 分钟',
  '· 海鲜排档 seafood（海滨区 · 打零工 55 贝一班）步行 12 分钟',
].join('\n')
const ps = parseWorkPlaces(txt)

const first = pickBestWork(ps, { skip: [] })
console.log('首班（从起点，≤10 分钟）:', workWhy(first.best))

const second = pickBestWork(ps, { skip: ['canteen'], afterWork: true, minPay: 35 })
console.log('上过 35 贝一班后（≤5 分钟且更高）:', workWhy(second.best))
console.log('跳过:', second.skipped.join(' | '))

const none = pickBestWork(parseWorkPlaces(txt.split('\n').slice(0, 2).join('\n')), { skip: ['canteen'], afterWork: true, minPay: 35 })
console.log('没有更高的就不动:', none.best ? workWhy(none.best) : '不动（原地收工）')
