/**
 * 回话闸（reply-gate）— 2026-12-16 v1（告警模式，不改/不拦生成）
 *
 * 灵感：
 *  - EXAM++ / Answerability 评测：先抽出问题在问什么，再核对回答有没有对上；
 *  - LLM self-verification：回答前先给结论、再自检；本文件只做可机判的部分；
 *  - CRAG：相关性判断（问题-回答是否相关），不相关就标记。
 *
 * 只做确定性检查（纯函数、零依赖、零成本）：
 *  1) 引用解包：dsh_im_reply_to 的引用内容里有问句 → 当作主问题；
 *  2) 问句类型：是不是/要不要/能不能/有没有 → 判「判断类」，回答应在前 60 字内出现明确判断词；
 *  3) 多问点：按问号/换行拆问点，回答要能覆盖其中至少一半的关键词（CJK 双字 + 数字）；
 *  4) 空话检测：回答只有「已处理/好了/收到」等，没接问题关键词 → 标疑似答非所问。
 * 输出 issues: [{id, level:'P1', title, reason}]，空数组 = 通过。
 */

const VERDICT_RE = /^(嗯|啊|哦|咱|那|所以|这)?[\s，,、:：。.!！~～"'“”]*?(不是|不对|不行|不可以|不能|不会|不要|没有|不用|不算|没问题|有问题|不好|好的|可以|要|是|对|行|能|会|别|没)/
const JUDGE_Q_RE = /(是不是|要不要|能不能|有没有|行不行|对不对|要不要|该不该|可不可以|好不好|算不算)/
const FILLER_RE = /^(好的?|好了|收到|明白|知道了|已处理|搞定了?|完成(了)?|嗯+|哦+|行)[。！!~～\s]*$/
const STOP = new Set(['这个', '那个', '什么', '怎么', '为什么', '怎么办', '是不是', '要不要', '能不能', '有没有', '如果', '但是', '然后', '就是', '可以', '一下', '已经', '时候', '这样', '那样', '就是', '不是', '还是', '或者', '所以', '因为', '如果', '你们的', '咱们', '我们', '你们'])

/** 解出用户真正的问题（引用里的问句算主问题）。 */
import { checkContinuity } from './continuity-gate.mjs'

export function extractQuestion(userText) {
  const raw = String(userText || '')
  let quoted = ''
  let rest = raw
  const m = raw.match(/<dsh_im_reply_to>([\s\S]*?)<\/dsh_im_reply_to>/)
  if (m) {
    rest = raw.replace(m[0], '').trim()
    try {
      const j = JSON.parse(m[1].trim())
      quoted = String(j.content || '')
    } catch {
      quoted = m[1]
    }
  }
  const quotedHasQ = /[？?]/.test(quoted)
  const main = quotedHasQ && quoted.trim().length > 0 ? quoted : rest
  return { main: main.trim(), rest, quoted }
}

/** 拆问点（按问号、换行分句，去空）。 */
export function splitQuestions(text) {
  return String(text || '')
    .split(/[？?\n]|(?:还有|另外|以及)[，,]?/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
}

/** 提取可比较的关键词（CJK 双字词 + 数字 + 英文词）。 */
export function keywords(text) {
  const s = String(text || '')
  const out = new Set()
  for (const w of s.match(/[A-Za-z0-9_.-]{2,}/g) || []) out.add(w.toLowerCase())
  for (const w of s.match(/\d+/g) || []) out.add(w)
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, ' ')
  for (const seg of cjk.split(/\s+/)) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      const bi = seg.slice(i, i + 2)
      if (!STOP.has(bi)) out.add(bi)
    }
  }
  return [...out]
}

/** 回答是否覆盖问题关键词（≥40% 或至少命中 2 个）。 */
export function covers(answer, question) {
  const ks = keywords(question)
  if (!ks.length) return true
  const a = String(answer || '').toLowerCase()
  let hit = 0
  for (const k of ks) if (a.includes(k.toLowerCase())) hit++
  return hit >= 2 || hit / ks.length >= 0.4
}

// R6：根因/排查类回答只列一处依据或没列查过哪些地方（2026-12-17 master 定：回答质量闸）
const DIAG_Q_RE = /(什么问题|为什么|咋回事|怎么回事|哪出问题|卡在哪|没反应|光说不动|啥问题|什么原因)/
const EVIDENCE_RE = [
  /日志|bootLog|boot\.log|\.log\b/i,
  /代码|源码|\b.js\b|\.mjs|函数|行号/i,
  /文件|路径|state|wake\.json|queue\.json|receipt|回执/i,
  /台账|place-hours|place-ids|配置/i,
  /说明书|guide|文档|规则/i,
  /历史|因果|cause|记录|截图/i,
]

/** 回答里提到了哪些类别的依据（去重计数）。 */
export function evidenceKinds(answer) {
  const s = String(answer || '')
  const out = []
  for (let i = 0; i < EVIDENCE_RE.length; i++) if (EVIDENCE_RE[i].test(s)) out.push(i)
  return out
}

// R5：回复里承诺了「等会儿/到点/回头/之后」要做的事，但本轮没调记账工具（光说不练）
// 2026-12-20 概念化（master 定）：将来承诺 = 时间锚点 + 意向/打算，不再枚举具体动作词。
// 只要说「等会儿/回头/下班后/有空… + 我/咱会/要/就/再/去/把/得/接着…」就算将来承诺，换动作词照样认。
const PROMISE_TIME_RE = /(到点|回头|待会儿?|等会儿?|一会儿|稍[后刻]|之后|以后|过后|[今明后]天|[今明后]晚|[今明后]早|[早晚]点[儿些]?|[早晚]一点|过会?儿?|下[回次]|改天|抽空|有空|下班|回来|吃完|睡醒|醒来|马上)/
const PROMISE_INTENT_RE = /(?:咱|我)[^。！？\n]{0,12}(?:会|要|就|再|去|把|得|该|接着|准备|打算|先|再)/
export function isFuturePromise(text = '') {
  const s = String(text || '')
  return PROMISE_TIME_RE.test(s) && PROMISE_INTENT_RE.test(s)
}
const RECORD_TOOL_RE = /(promise|track|schedule|yuyu_auto|task_claim|todo|remember|notify)/i

/** 本轮有没有调过「记账类」工具（承诺有没有落账）。followup_done 不算——那是标已做的。 */
export function hasRecordToolCall(toolCalls = []) {
  const tools = Array.isArray(toolCalls) ? toolCalls.map((c) => String((c && c.name) || '')).filter(Boolean) : []
  return tools.some((n) => RECORD_TOOL_RE.test(n))
}

// R7（2026-12-19 master 定，治「说完不照着做」）：回复里说了「现在就去/动身/这就去上零工/去看单」
// 这类马上就做的动作，但本轮没调任何世界动作工具（yuyu / world_go / world_do / …）、也没落 promise/track。
const NOW_ACTION_RE = /(现在(就)?去|现在(就)?动身|这就去|这就动身|马上(去|走|动身)|立刻(去|动身)|动身去|动身|出发去|下班就|等下(就)?|待会(就)?|回头(就)?|接着(弄|干|做|改))[^。！？\\n]{0,18}(去|上|看单|看一?眼|接单|动身|骑|走|干活|打工|零工|挂竿|买|吃|出发|弄|改)/
const DONE_RE = /(已经|早已|刚到|刚到这儿|刚去)/
const WORLD_ACTION_TOOL_RE = /(yuyu|world_go|world_do|world_say|world_update|promise|followup|track|schedule|yuyu_auto|task_claim|todo)/i

/** 本轮有没有调过「真会动世界/落账」的工具。 */
export function hasWorldActionToolCall(toolCalls = []) {
  const tools = Array.isArray(toolCalls) ? toolCalls.map((c) => String((c && c.name) || '')).filter(Boolean) : []
  return tools.some((n) => WORLD_ACTION_TOOL_RE.test(n))
}

/** 主检查：返回 issues（空数组=通过）。toolCalls 传本轮工具调用 [{name}]，用来查「答应了有没有落账」。 */
export function checkReply(userText, answer, toolCalls = [], facts = null) {
  const issues = []
  const { main } = extractQuestion(userText)
  const ans = String(answer || '').trim()
  const q = String(main || '').trim()
  if (!q || !ans) return issues
  if (FILLER_RE.test(ans)) {
    issues.push({ id: 'R1', level: 'P1', title: '空话没接问题', reason: '回答只有「好了/收到」这类，没有回答问题的内容' })
    return issues
  }
  // 判断类：开头有没有明确判断
  let judgeHit = false
  if (JUDGE_Q_RE.test(q)) {
    const head = ans.slice(0, 60)
    judgeHit = VERDICT_RE.test(head)
    if (!judgeHit) {
      issues.push({ id: 'R2', level: 'P1', title: '判断类没先给结论', reason: `问的是判断（${(q.match(JUDGE_Q_RE) || [''])[0]}），前 60 字里没有明确的是/不是/能不能结论` })
    }
  }
  // 多问点：回答有没有覆盖
  const parts = splitQuestions(q)
  if (parts.length >= 2) {
    const covered = parts.filter((p) => covers(ans, p)).length
    if (covered < Math.ceil(parts.length / 2)) {
      issues.push({ id: 'R3', level: 'P1', title: '多问点没答到', reason: `问题有 ${parts.length} 个问点，回答只覆盖约 ${covered} 个` })
    }
  }
  // 单问句：整体相关度
  if (parts.length <= 1 && !covers(ans, q) && !judgeHit) {
    issues.push({ id: 'R4', level: 'P1', title: '疑似答非所问', reason: '回答里几乎找不到问题里的关键词，可能答偏了' })
  }
  // R6：根因/排查类回答要摆出至少两处查过的依据，别只看一个点（2026-12-17 master 定）
  if (DIAG_Q_RE.test(q)) {
    const kinds = evidenceKinds(ans)
    const saidNoCheck = /没查|没核|只查了|只看了|没看别的/.test(ans)
    if (!saidNoCheck && kinds.length < 2) {
      issues.push({ id: 'R6', level: 'P1', title: '根因/看面类回答只看了一处', reason: `排查类回答只引了 ${kinds.length} 类依据（日志/代码/回执/台账/说明书/历史），至少要摆出两处，或明说「只查了…没核别的」` })
    }
  }
  // R5：承诺了后续动作却没落账（光说不练）——本轮没调 promise/track/schedule/yuyu_auto/todo 这类记账工具
    // 2026-12-20 master 定：说「接着弄 / 回头弄 / 明天再弄」也算后续承诺，必须当场落账（promise/track/schedule/goal/任务.md）。
    const LATER_WORK_RE = /(接着(弄|干|做|改|写)|回头(再)?(弄|干|做|改|补)|明天(再)?(弄|干|做|改|补)|明早(再)?(弄|干|做|改)|等会儿?(弄|干|做|改)|待会儿?(弄|干|做|改))/
    if (isFuturePromise(ans) || LATER_WORK_RE.test(ans)) {
    if (!hasRecordToolCall(toolCalls)) {
      issues.push({ id: 'R5', level: 'P1', title: '说了后续动作没落账（光说不练）', reason: '回复里说了「到点/回头/等会儿/之后」要做什么，但本轮没调 promise/track/schedule/yuyu_auto 这类记账工具——到点没人会记得干' })
    }
  }
  // R7：说了「现在就去/动身」却没真发动作（本轮没 world_go/world_do 等回执，也没落账）
  if (NOW_ACTION_RE.test(ans) && !DONE_RE.test(ans.slice(0, 40))) {
    if (!hasWorldActionToolCall(toolCalls)) {
      issues.push({ id: 'R7', level: 'P1', title: '说了去做却没有回执（说完不照做）', reason: '回复里说了「现在去/动身/这就去」要做一件事，但本轮没调 yuyu（world_go/world_do）也没落 promise/track——话说完就没了，世界不会动' })
    }
  }
  // C：连续性（自相矛盾 / 时空对不上 / 因果对不上），facts 由调用方给（now/place）；不给只查自相矛盾与因果
  try {
    for (const it of checkContinuity(ans, facts || {}).issues) {
      issues.push({ id: 'C1', level: it.level || 'P1', title: '连续性：' + it.kind, reason: it.reason })
    }
  } catch {}
  return issues
}
