/**
 * 框架闸（2026-12-15 master 定）：把 master 定的「思考方向 / 方法」里能机器判的
 * 做成检查，违规记入下轮事实表（跟 claim-check 的反查共用一张表）。
 *
 * 三档：硬拦（工具入口，别的插件管）/ 事后查（本文件）/ 仅提醒。
 * 只收机器判得准的：宁可漏报，不误杀。
 */

export const FRAME_RULES = [
  { id: 'F1', say: '问方案/怎么改 → 先列 ≥3 个候选，说清淘汰谁、为什么', level: '事后查' },
  { id: 'F2', say: '问根因/什么问题 → 先跑一条查证命令再开口', level: '事后查' },
  { id: 'F3', say: '说「改了/完成/有/没有」→ 先查文件或日志再下结论', level: '事后查' },
  { id: 'F4', say: '光说不干也算错：说了要做就当场做或当场记账', level: '事后查' },
  { id: 'F5', say: '同一动作失败两次就停手换路，不许第三次原样硬试', level: '事后查' },
  { id: 'F6', say: '先叠因果、预演、防患；说事分三层时态', level: '仅提醒' },
  { id: 'F7', say: '不因麻烦省事；规矩没用，约束不了就写代码', level: '仅提醒' },
]

const PLAN_Q = /(怎么优化|怎么改|方案|选哪|哪个好|怎么办|可以吗|行不行|有没有.*办法)/
const ROOT_Q = /(为什么|为啥|怎么导致|什么原因|卡在哪|啥问题|哪出问题|根因)/
const NO_TOOL_WORDS = /(没法|不能|不用|没调|没有工具|不需要)/
// 2026-12-20 概念化：不再枚举「改好了/记下了/补上了」整句，按「动作动词 + 完成/结果补语」的结构认：
//   完成声明 =（已/刚/都/全）+ 任意动作动词 +（好/完/成/妥/毕/上/进/入/到/下/了/盘）
//   或 动词 + 结果补语（改好/写完/记进/补上/接上/落盘…）
// 换词（弄妥了/写罢/接妥/归了档）只要还是“动作+结果”就认；否定/未做（还没改、待补、要写）不算。
const DONE_VERBS = '改|修|写|记|补|接|加|存|落|弄|做|办|处理|完成|搞|归|填|录|导|装|设|清|删|换|搬|传|发|接回|接上|搞定'
const DONE_RESULT = '好|完|成|妥|毕|上|进|入|到|下|了|盘|档|齐|清'
const CLAIM_RE = new RegExp(
  `(?:(?:已经?|刚|都|全)[^，。！？；\\n]{0,6}(?:${DONE_VERBS})[^，。！？；\\n]{0,4}(?:${DONE_RESULT}))|(?:(?:${DONE_VERBS})(?:好|完|妥|毕|成|上|进|盘|齐)(?:了|啦)?)`
)
// 引用/转述/系统消息里的“已完成”不是这轮在报完成
const QUOTE_RE = /[「『“"][^」』”"]{2,80}[」』”"]|(?:原话|引用|>|Quoted|Master \(system\)|Process restarted|醒一下来看 wake 通知)[^\n]*/g
const NEG_RE = /(还没|尚未|没有|没|未|待|需要|不必|不用|要不要|准备|打算)[^，。！？；\n]{0,6}(?:改|修|写|记|补|接|加|存|落|弄|做|办|处理)/
export function isCompletionClaim(text) {
  const raw = String(text || '')
  if (/(没法|不能|不用|没调|没有工具|不需要)/.test(raw)) return false
  const t = raw.replace(QUOTE_RE, '').replace(/(框架闸|规则|原文|举例|口径|比如|这句话)/g, '')
  if (!t.trim()) return false
  if (!CLAIM_RE.test(t)) return false
  if (NEG_RE.test(t)) return false
  return true
}

/** 数一下回复里有没有 ≥3 条并列候选（编号/圈号/「候选」后面的编号）。 */
export function countCandidates(text) {
  const s = String(text || '')
  const nums = s.match(/(?:[1-9][.、)）]|[①②③④⑤⑥⑦⑧⑨])/g) || []
  const uniq = new Set()
  for (const n of nums) {
    const m = n.match(/([1-9]|[①②③④⑤⑥⑦⑧⑨])/)
    uniq.add(m ? m[1] : n)
  }
  return uniq.size
}

/**
 * 事后查框架。只看「用户最后一句 + 回复文本 + 本轮工具调用记录」。
 * toolCalls: [{name}] 本轮工具调用（含失败的）
 * toolFails: {toolName: count} 本轮同工具失败次数
 */
// 只是「收到/接着…」这类口头话；带动作词（改/写/查/跑/发/调）的不算
const ACK_HEAD = /^(收到|好的|好|行|嗯|哦|明白|知道了|马上|这就|这就去|接着|继续|好嘞|ok|OK)/
const ACTION_WORD = /(改|写|查|跑|发|调|建|删|装|推|读|看下|打开)/
function isAckOnly(s) {
  const t = String(s || '').replace(/[\s。.!！~～，,]/g, '')
  if (!t || t.length > 14) return false
  if (ACTION_WORD.test(t)) return false
  return ACK_HEAD.test(t)
}

export function checkFrame({ userText = '', text = '', toolCalls = [], toolFails = {}, hasTool = false, dueAction = 0 } = {}) {
  const out = []
  const u = String(userText || '')
  const t = String(text || '')
  const meta = /(框架闸|规则|原文|举例|口径|比如|这句话|举例说)/.test(t)
  // F1：问方案 → 回复该有 ≥3 个候选
  if (PLAN_Q.test(u) && !meta && countCandidates(t) < 3) {
    // 回复很短（只是在问澄清）不算
    if (t.replace(/\s/g, '').length > 30) {
      out.push({ kind: 'frame', id: 'F1', claim: '问方案列了 ≥3 个候选', fact: '回复里没数出 3 个候选（框架闸 F1）', claim_short: 'F1' })
    }
  }
  // F4：说「改好了/已完成/记下了」但本轮一个工具都没调
  if (isCompletionClaim(t) && !hasTool && !NO_TOOL_WORDS.test(t) && !meta) {
    out.push({ kind: 'frame', id: 'F4', claim: '报了完成/记录', fact: '本轮没调任何工具（光说不干，框架闸 F4）', claim_short: 'F4' })
  }
  // F6：到点的「动手类」承诺还挂着，本轮只回一句「收到/接着」、没真调工具
  if (Number(dueAction) > 0 && !hasTool && isAckOnly(t) && !meta) {
    out.push({ kind: 'frame', id: 'F6', claim: '到点动手承诺只回了句收到', fact: `有 ${dueAction} 条到点的动手承诺没做，本轮只回了口头话、没调工具（框架闸 F6）`, claim_short: 'F6' })
  }
  // F5：同一工具失败 ≥2 次后又调了它
  for (const c of toolCalls) {
    if (c && c.name && Number(toolFails[c.name]) >= 2) {
      out.push({ kind: 'frame', id: 'F5', claim: `同一动作失败两次还试第三次（${c.name}）`, fact: `本轮 ${c.name} 已失败 ${toolFails[c.name]} 次还在原样重试（框架闸 F5）`, claim_short: 'F5' })
      break
    }
  }
  return out
}
