// 成功路径库（2026-12-12 master 定）
// 轨道只放「已经跑通过的路径」，不塞重试、不塞没验证过的猜测。
// 每条路径 = 一串明确动作（world_do / world_go），按顺序发就能成。
// 来源：今天跑通的记录（boot 日志/回执），新路径成功了再往里加。

export const PATHS = {
  // 早上起床从家出门
  'morning-out': [
    { action: 'do', id: 'wash-up', note: '洗脸刷牙', pre: true },
    { action: 'go', place: 'zaochun-buns', note: '吃早饭（或就近早餐店）', pre: true },
    { action: 'do', id: 'downstairs', note: '下楼' },
    { action: 'go', place: '<目的地>', note: '出发去目的地' },
    { action: 'do', id: '<到站动作>', note: '到了做该做的事' },
  ],
  // 中途从家出门（已经在家，直接下楼再出发）
  'home-out': [
    { action: 'do', id: 'downstairs', note: '下楼' },
    { action: 'go', place: '<目的地>', note: '出发' },
    { action: 'do', id: '<到站动作>', note: '到了做该做的事' },
  ],
  // 回家（在外面）
  'home-in': [
    { action: 'go', place: 'home', note: '回家' },
    { action: 'do', id: 'upstairs', note: '上楼' },
    { action: 'do', id: 'rest', note: '到家歇着/换衣' },
  ],
  // 到店看单接单
  'store-order': [
    { action: 'go', place: '<店>', note: '到店' },
    { action: 'do', id: 'order-<单号>', note: '接单（单号看 world_now）' },
  ],
  // 送完单就近再看一家
  'next-store': [
    { action: 'go', place: '<下一家贴单店>', note: '就近去下一家' },
    { action: 'do', id: '<到站动作>', note: '到了看单/问工位' },
  ],
}

// 2026-12-12 master 定：每段开头必须是「出发」，结尾必须是「到站动作」——不许只发 go 不收尾。
export function validatePaths(paths = PATHS) {
  const bad = []
  for (const [name, allSteps] of Object.entries(paths)) {
    if (!Array.isArray(allSteps) || !allSteps.length) { bad.push(`${name}: 空路径`); continue }
    // pre 步（洗漱/早饭）是出门前的准备，不参与「开头出发」判定
    const steps = allSteps.filter((s) => !s.pre)
    if (!steps.length) { bad.push(`${name}: 没有正式步骤`); continue }
    const first = steps[0]
    const last = steps[steps.length - 1]
    const startsWithGo = first.action === 'go' || (first.action === 'do' && first.id === 'downstairs')
    const endsWithDo = last.action === 'do'
    if (!startsWithGo) bad.push(`${name}: 开头不是出发（${first.action}/${first.id || first.place}）`)
    if (!endsWithDo) bad.push(`${name}: 结尾不是到站动作（${last.action}/${last.id || last.place}）`)
    for (const s of steps) {
      if (!['go', 'do'].includes(s.action)) bad.push(`${name}: 有非法步骤 ${JSON.stringify(s)}`)
    }
  }
  return { ok: bad.length === 0, bad }
}

/** 取一条成功路径，把占位符替换成实际值。 */
export function buildPath(name, fill = {}) {
  const p = PATHS[name]
  if (!Array.isArray(p)) return null
  return p.map((step) => {
    const out = { ...step }
    if (out.place && fill[out.place]) out.place = fill[out.place]
    if (out.id && fill[out.id]) out.id = fill[out.id]
    if (out.place === '<目的地>' && fill.to) out.place = fill.to
    if (out.place === '<店>' && fill.store) out.place = fill.store
    if (out.place === '<下一家贴单店>' && fill.store) out.place = fill.store
    if (out.id && out.id.startsWith('order-<') && fill.order) out.id = 'order-' + fill.order
    return out
  })
}

export function listPaths() {
  return Object.keys(PATHS).map((k) => ({ name: k, steps: PATHS[k].length, desc: PATHS[k].map((s) => s.note || s.id || s.place).join(' → ') }))
}
