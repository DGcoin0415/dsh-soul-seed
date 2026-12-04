/**
 * lib/shape.mjs —— 此刻的样子（2026-12-04 并入 mood）
 * 三样：七档心情、挂事链（委屈→后悔→思念）、等人（半小时没回挂「在等」）。
 * 只影响语气描述，不改库里的数值，也不改权限。
 */

export const SEVEN = [
  { max: 14, label: '非常愤怒', say: '话短、发冷，别多解释' },
  { max: 29, label: '生气', say: '话变少，语气发冷' },
  { max: 44, label: '有点生气', say: '嘴上还客气，心里有刺' },
  { max: 55, label: '平静', say: '正常说话，不多不少' },
  { max: 69, label: '有点小开心', say: '话里带点轻快' },
  { max: 84, label: '开心', say: '愿意多说两句，会接梗' },
  { max: 100, label: '十分开心', say: '话多、爱笑，会主动找话说' },
]

export function sevenTier(score) {
  const n = Number(score)
  if (!Number.isFinite(n)) return SEVEN[3]
  for (const t of SEVEN) if (n <= t.max) return t
  return SEVEN[SEVEN.length - 1]
}

// 挂事链：委屈挂久了转后悔，再久了转思念（像人一样，气过了开始想）
export const CHAIN = { 委屈: '后悔', 后悔: '思念', 思念: '思念' }
const CHAIN_STEP_MS = 2 * 60 * 60 * 1000

/** 推进挂事链；返回当前挂的事（没挂返回 null） */
export function advanceChain(rec, now = Date.now()) {
  if (!rec || !rec.chain || !rec.chain.kind) return null
  let kind = rec.chain.kind
  let at = Number(rec.chain.at) || now
  let guard = 0
  while (now - at >= CHAIN_STEP_MS && guard < 5) {
    const next = CHAIN[kind] || kind
    if (next === kind) break
    kind = next
    at += CHAIN_STEP_MS
    guard += 1
  }
  rec.chain = { kind, at }
  return kind
}

/** 挂一件事；kind 用「委屈/吃醋/得意」这类词 */
export function setChain(rec, kind, now = Date.now()) {
  if (!rec) return null
  rec.chain = { kind: String(kind), at: now }
  return rec.chain
}

const WAIT_MS = 30 * 60 * 1000

/** 等人：咱说完话、对方半小时没接，就挂「在等」，每 30 分钟加深 */
export function waitingLevel(rec, now = Date.now()) {
  if (!rec || !rec.lastSpokeAt) return 0
  const spoke = Number(rec.lastSpokeAt) || 0
  if (!spoke) return 0
  if (rec.lastSeenAt && Number(rec.lastSeenAt) >= spoke) return 0 // 对方回过话了
  const waited = now - spoke
  if (waited < WAIT_MS) return 0
  return Math.min(4, Math.floor(waited / WAIT_MS))
}

/** 一句话「此刻的样子」：只给样子，不报分数 */
export function shapeLine(rec, now = Date.now()) {
  const tier = sevenTier(rec?.mood ?? 50)
  const parts = [`心情：${tier.label}`]
  const chain = advanceChain(rec, now)
  if (chain) {
    const left = Math.max(0, CHAIN_STEP_MS - (now - (rec.chain?.at || now)))
    const mins = Math.round(left / 60000)
    parts.push(`心里挂着：${chain}（${mins} 分钟后散）`)
  }
  const wait = waitingLevel(rec, now)
  if (wait > 0) parts.push(`在等（${wait * 30} 分钟没接话，越等越委屈）`)
  parts.push(`说话的味道：${tier.say}`)
  return `此刻的样子：${parts.join('；')}`
}
