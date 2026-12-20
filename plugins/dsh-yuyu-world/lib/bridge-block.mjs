/**
 * P0-4（12-18 清单）：桥（wake.manualTasks）里被拦截库拦下的同一条命令，必须当场标失效。
 * 原来只记 blocked 冷却，桥条目还是「待做」，wake-tick 下一拍又原样拼进注入、再被拦，挂到过期。
 *
 * 纯函数：只改传入的 wake 对象里的 manualTasks，不读写磁盘，方便自测。
 * 返回被标记的条数。
 */
export function markBridgeBlocked(wake, toolName, args, verdict) {
  if (!wake || !Array.isArray(wake.manualTasks)) return 0
  const sig = `${toolName}|${JSON.stringify(args || {})}`
  let marked = 0
  for (const t of wake.manualTasks) {
    if (!t || t.done || t.expired || t.status === 'blocked') continue
    const tx = String(t.text || t.do || t.cmd || '')
    if (!tx) continue
    const hitSig = tx.includes(sig)
    const hitTool = tx.indexOf(String(toolName)) >= 0 && tx.indexOf('{') >= 0
    if (!hitSig && !hitTool) continue
    t.status = 'blocked'
    t.ruleId = (verdict && verdict.ruleId) || 'I1'
    t.blockedAt = Date.now()
    marked += 1
  }
  return marked
}
