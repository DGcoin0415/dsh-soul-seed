import { parseWorkPlaces, pickBestWork, workWhy } from './lib/work-place.mjs'

const txt = [
  '· 青禾超市 campus-mart（大学城 · 吃的、日用品、菜、打零工 30 贝一班）步行 3 分钟；打车 6 分钟 11 贝',
  '· 青屿大学二食堂 canteen（大学城 · 便宜饭菜、麻辣烫、送外卖、打零工 35 贝一班）步行 8 分钟；打车 7 分钟 12 贝，营业到 20:30',
  '· 潮汐生活超市 tide-mart（海滨区 · 日用品、打零工 55 贝一班）步行 12 分钟',
  '· 海鲜排档 seafood（海滨区 · 打零工 55 贝一班）步行 40 分钟',
  '· 铜炉记 tonglu（海滨区 · 打零工 55 贝一班）步行 6 分钟，现在关着',
  '· 暖爪宠物收容所 nuanzhao-shelter（大学城 · 领养猫狗、打零工 35 贝一班）步行 9 分钟',
].join('\n')

const ps = parseWorkPlaces(txt)
console.log('解析', ps.length, '家：', ps.map((p) => `${p.name}${p.pay}贝/${p.walkMin}分${p.closed ? '(关)' : ''}`).join(' '))
const { best, skipped } = pickBestWork(ps)
console.log('选中:', workWhy(best))
console.log('跳过:', skipped.join(' | '))
const r2 = pickBestWork(ps, { maxWalk: 20, skip: ['tide-mart'] })
console.log('跳过 tide-mart 后选中:', workWhy(r2.best))
