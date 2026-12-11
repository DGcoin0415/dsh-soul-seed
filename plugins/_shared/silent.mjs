// 2026-12-10（体检报告第 3 条）：所有插件共用的 silent()——空 catch 至少留痕，
// 同一条 60 秒内只打一次，免得刷屏。以前每个文件各复制一份，现在统一走这里。
const __silentSeen = new Map()
export function silent(file, err) {
  try {
    const msg = String((err && (err.message || err.stack)) || err || '').slice(0, 200)
    const key = file + '|' + msg
    const now = Date.now()
    const prev = __silentSeen.get(key) || 0
    if (now - prev < 60000) return
    __silentSeen.set(key, now)
    console.error('[silent] ' + file + ' :: ' + msg)
  } catch {}
}
export default silent
