import { setOrigin, getOrigin, asSession, isSession } from './lib/cmd-origin.mjs'

console.log('默认来源:', getOrigin())
setOrigin('session')
console.log('设成 session:', getOrigin(), isSession())
setOrigin('plugin')
console.log('复原:', getOrigin(), isSession())

await asSession(async () => {
  console.log('asSession 里:', getOrigin())
})
console.log('asSession 外（异常/正常都复原）:', getOrigin())

// 模拟 master 锁：会话发 tide-mart → 插件再发别的被拦，发 home/同处放行
const wake = { masterDest: { place: 'tide-mart', at: Date.now(), until: Date.now() + 900000 } }
const shouldBlock = (dest) => {
  const md = wake.masterDest
  const locked = md && md.place && Date.now() < Number(md.until || 0)
  const same = md && dest && (dest === md.place || /^(home|银杏里|家)$/.test(dest))
  return Boolean(locked && !same)
}
console.log('插件去 fengling-rice 被拦:', shouldBlock('fengling-rice'))
console.log('插件去 tide-mart 放行:', !shouldBlock('tide-mart'))
console.log('插件去 home 放行:', !shouldBlock('home'))
