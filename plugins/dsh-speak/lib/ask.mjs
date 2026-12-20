// 问点拆分：把 master 一条消息里的问题拆成清单。
// 规则：
// 1. 先把消息按行切开；系统/渠道标记行（【…】[Image…] 之类）跳过。
// 2. 每行按句末标点（。！？）切句；每句再按空格切子句。
// 3. 子句里带问号，或带疑问词（吗/呢/咋/怎么/什么/哪/多少/几…/要不要/是不是/能不能/有没有…），算一个问点。
// 4. 去重，最多 8 条；太长的截到 60 字，省 token。

const QUESTION_MARK = /[？?]/
const QUESTION_WORDS =
  /(吗|呢|咋|怎么|怎样|什么|哪个|哪些|哪家|哪只|哪位|哪里|哪儿|多少|几(点|个|次|条|号|天|块|贝|手)|要不要|是不是|能不能|有没有|会不会|行不行|好不好|可不可以|对不对|对吧|是么|了没|没|呢|吧[？?]|吗[？?]|？|请确认|确认一下)/

const SKIP_LINE = /^(【|\[|>|——|#|\||[-*] )/

/** 判断一句话是否算「问点」 */
export function isAsk(sentence) {
  const s = String(sentence || '').trim()
  if (!s || s.length < 3) return false
  // 纯情绪/客套，不算问点
  if (/^(好|行|嗯|哦|啊|哈哈|收到|谢谢|晚安|拜拜|OK|ok)[。！!.]*$/.test(s)) return false
  return QUESTION_MARK.test(s) || QUESTION_WORDS.test(s)
}

/** 把一条消息拆成问点清单 */
export function extractAsks(text, { max = 8, maxLen = 60 } = {}) {
  const out = []
  const seen = new Set()
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || SKIP_LINE.test(line)) continue
    // 句末标点切句
    const sentences = line.split(/(?<=[。！？!?])\s*|\s{2,}/)
    for (const sentence of sentences) {
      // 子句再按单个空格切（master 常用空格隔开两句）
      for (const piece of sentence.split(/\s+/)) {
        const s = piece.trim()
        if (!s || !isAsk(s)) continue
        const key = s.replace(/[。！？!?\s]/g, '')
        if (!key || seen.has(key)) continue
        seen.add(key)
        out.push(s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s)
        if (out.length >= max) return out
      }
    }
  }
  return out
}

const TODO_RULES = [
  // 约束优先：先别动、别删、别发这类
  { re: /(别动|不要动|先别|别碰|别删|别改|别推|别发|别碰|先缓)/, hint: '约束：先确认再动' },
  // 动手活
  { re: /(修一下|修好|修掉|修复|跑一下|跑一遍|测一下|试一下|验证|部署|推上去|提交|发布|打包|上线)/, hint: '动手活：改完/跑完回报结果' },
  // 进度词先判（2026-12-03 master 定，要跟「弄=做」分开）：接近完成 / 已完成 / 没进展，都算进度
  { re: /(弄的差不多|弄差不多|做得差不多|差不多好了|差不多了|快好了|快完成|快弄完|差不多做完|差不多搞定|就快了|马上好|还差一点|还差点|差不离|差差差不多|快收尾|进入收尾|收尾阶段|进度过半|主体完成|齐活|完事儿|搞掂|得喇|进度条拉满|八字还没一撇|八字没一撇|还没眉目|弄好了吗|弄完没|弄好了没|搞定了吗|做好了没|做好了没有|完事了吗|成了|妥了|搞定了|办妥了|弄妥了)/, hint: '进度：他在说或问进度，接进度、别当新任务' },
  // 「弄」就是做（2026-12-03 master 定）：直接动手办，全弄=全部做完
  { re: /(全弄|全搞|弄一下|弄了|弄好|搞一下)/, hint: '执行：直接动手办；「全弄」=把刚说的全部做完，不许做一半、不许先问' },
  // 变更
  { re: /(更新|升级|同步|改成|换成|改一下|调一下|设置成|调整成|换成)/, hint: '变更：改完回报改了什么' },
  // 查
  { re: /(看看|看一下|查一下|确认|核对|检查|盘点|过一遍|翻一下|拉一下|看下)/, hint: '查：查完给结论和依据' },
  // 记录
  { re: /(记一下|记下来|记进|写进|写到|存一下|存进|加到|补一条|录一下)/, hint: '记录：落成文件/账本' },
  // 沟通
  { re: /(回一下|回一句|问问|告诉|通知|发一下|发过去|转告|叫一下|联系)/, hint: '沟通：该回的回、该问的问' },
  // 安排
  { re: /(安排|排一下|定下来|约好|约一下|计划|列个|整理|归整)/, hint: '安排：列出顺序或定时间' },
  // 整理/清理
  { re: /(删掉|删了|清一下|清理|收拾|归档|挪走|移走|备份)/, hint: '整理：动文件前先备份/确认' },
  // 约定/时间
  { re: /(记得|别忘了|回头|明天|后天|下周|下午|到时候|晚点)/, hint: '约定/待办：记时间点' },
  // 鱼世界身体类
  { re: /(我饿了|我有点饿|好饿|饿得)/, hint: '身体：先吃' },
  { re: /(我累了|有点累|好累|困了|想睡)/, hint: '身体：先歇' },
  { re: /(冷了|好冷|热了|好热)/, hint: '穿着：加减衣' },
  { re: /(没电|快没电|电量不)/, hint: '电动车：看电/充' },
  // 通用求助放最后，免得盖过上面更具体的
  { re: /(帮我|替我|给我|去帮我|帮我看看|帮我看|帮忙|你去|麻烦|劳驾)/, hint: '任务：照做或回一句怎么做' },
]

/** 陈述句里「要办/要留意」的点（不是问句也要办） */
export function extractTodos(text, { max = 6, maxLen = 50 } = {}) {
  const out = []
  const seen = new Set()
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || SKIP_LINE.test(line)) continue
    for (const sentence of line.split(/(?<=[。！？!?，、；])\s*|\s{2,}/)) {
      for (const piece of sentence.split(/\s+/)) {
        const s = piece.trim()
        if (!s || s.length < 2) continue
        const rule = TODO_RULES.find((r) => r.re.test(s))
        if (!rule) continue
        const key = s.replace(/[。！？!?\s]/g, '')
        if (!key || seen.has(key)) continue
        seen.add(key)
        out.push({ text: s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s, hint: rule.hint })
        if (out.length >= max) return out
      }
    }
  }
  return out
}

/** 把要办的点渲染成注入文本；没有返回空串 */
export function renderTodos(todos) {
  if (!Array.isArray(todos) || !todos.length) return ''
  const lines = ['【要办的点】master 这条消息里还有这些要办/要留意的：']
  todos.forEach((t, i) => lines.push(`${i + 1}. ${t.text}（${t.hint}）`))
  lines.push('不是问句也要办：该做就做，办不了就说为什么。')
  return lines.join('\n')
}

const STOP_RE = /(打住|别再改|够了|丢细节|不划算|先停|到此为止|别继续|别再压|不要再改|不要再动)/
const GO_RE = /(继续|接着弄|全弄|再压|改改|弄完|再来|接着|搞完|弄好|继续弄)/

/**
 * 改口检测（2026-12-03 加）：上一轮自己说了「打住/丢细节/够了」，
 * 这一轮对方让「继续/全弄」——先确认再改口，别默默推翻自己刚下的结论。
 * 返回提示串；没命中返回空串。
 */
export function detectReversal(prevText, userText) {
  const p = String(prevText || '')
  const u = String(userText || '')
  const m = p.match(STOP_RE)
  if (!m || !GO_RE.test(u)) return ''
  return (
    `【改口确认】你上一轮刚说过「${m[1]}」这类结论，这一轮对方让继续。` +
    '先确认一句「你确定要改刚才那个判断吗」，别默默推翻自己刚说的话；确认要改再动手。'
  )
}

/** 生成注入用的提示文本；没有问点返回空串。memories 是预取的相关旧事 */
export function renderAsks(asks, { memories = [] } = {}) {
  if (!Array.isArray(asks) || !asks.length) return ''
  const lines = ['【问点清单】master 这条消息里在问：']
  asks.forEach((a, i) => lines.push(`${i + 1}. ${a}`))
  if (Array.isArray(memories) && memories.length) {
    lines.push('相关旧事（插件已经替你查过记忆，直接用；对不上的别硬套）：')
    for (const m of memories) lines.push(`- ${m}`)
  } else {
    lines.push('（这轮没预取到相关旧事；需要就自己调 memory_related 再查一遍。）')
  }
  lines.push('把整条消息读完再答（问句常在末尾，引用的内容也读到最后一个字）。')
  lines.push('【看·硬卡】先判这句话的作用再动：是提问、下指令、反问质疑，还是陈述？抓关键词套规则最容易答非所问。')
  lines.push('· 反问质疑：先答观点，不许当成修改指令去改东西；对方没让改就不改。')
  lines.push('每一条都按下面【说之前自检】过一遍再发：答的时候标一下这条是从哪查的（哪个工具/哪条记忆），查不到就写查不到；答完数一遍，别漏。')
  lines.push('发出去前回读一遍：同音、近义、专名、数字、路径逐字核。')
  return lines.join('\n')
}

/** 用注入的检索函数把每个问点查一遍，取去重后的前几条记忆原文 */
export function pickMemories(searchFn, asks, { limit = 2, max = 4 } = {}) {
  if (typeof searchFn !== 'function' || !Array.isArray(asks)) return []
  const out = []
  const seen = new Set()
  for (const ask of asks) {
    try {
      const res = searchFn({ query: ask, limit })
      for (const r of res?.results || []) {
        const t = String(r.text || '').replace(/\s+/g, ' ').trim()
        if (!t || seen.has(t)) continue
        seen.add(t)
        out.push(t.length > 90 ? t.slice(0, 89) + '…' : t)
        if (out.length >= max) return out
      }
    } catch {
      // 单个问点查失败不影响其他问点
    }
  }
  return out
}

const TRUNC_MARK = /已裁\s*\d+\s*条|已兜底压缩|被裁剪|原文在归档|裁剪占位|【已折叠/

/** 找会话里被裁剪/压缩过的消息 seq（这些位置的内容是残缺的） */
export function findTruncated(events, { max = 12 } = {}) {
  if (!Array.isArray(events)) return []
  const out = []
  for (const ev of events) {
    let raw = ''
    try {
      raw = JSON.stringify(ev?.message ?? ev ?? '')
    } catch {
      raw = ''
    }
    if (TRUNC_MARK.test(raw)) {
      out.push(ev?.seq ?? '?')
      if (out.length >= max) break
    }
  }
  return out
}

/** 输入完整性警告：有裁剪/压缩占位时提醒别把摘要当原话 */
export function renderIntegrity(truncated) {
  if (!Array.isArray(truncated) || !truncated.length) return ''
  return [
    `【输入完整性】本会话有 ${truncated.length} 处内容被裁剪/压缩过（seq：${truncated.join('、')}），那里现在是占位摘要，不是原文。`,
    '引用这些位置之前先用 slim_retrieve 取回原文；取不回就明说「那段被裁了，看不到原文」，别拿摘要当原话、别基于残缺内容编。',
  ].join('\n')
}

/**
 * 「说之前自检」卡：把编造/猜/臆想/圆场/假记忆这些口子收在一处。
 * 2026-12-03 master 定：不写进规则，由插件常驻注入。
 */
export function renderManner() {
  return [
    '【说之前自检】',
    '总纲（2026-12-10 master 定，2026-12-20 改）：省事、猜、编造、答非所问，这四类都按错处理；**不能为了省事、省钱、省时间而少做事情**——该查的证据、该读全的话、该走的步骤一样不少；在这个前提下尽量省钱省时间。图省事跳步骤（跳过正规入口、跳过确认、拿命令顶回话、事情没做完就收尾）一律算错。',
    '1. **不许编**（总条，2026-12-06 合并）：编分七种，一种都不行——①时间/动作/数字/谁说过什么：只认回执、日志、当场查到的证据，没记录的就说「没做/没查到」；②猜的估的：只能放「推断：」开头并跟依据，常识也算（方言归属、习俗出典、谁先提的、词哪儿来的），没查过就说不知道；③旧事：记忆里没有的不编，查不到就说不知道；④查没查：说「查了/看了/读过」之前先确认这轮真调过工具或读过文件，没查就改说没查；⑤数字：先查数据源，查不到说查不到，转述先找原话、找不到就问「你是指哪句」；⑥看图：先看这轮有没有图片附件，没有就说「没收到图」，不许脑补、不许编号码版本号；⑦生词：比喻/方言/梗要么有出处，要么用大白话，自己攒「听着像有来路」的说法算编；⑧**否定结论**：「没有这个选项/游戏里没这功能/查不到就是没有」——要么说明书明写没有、或问过人，否则只能说「咱查到的范围里没见到，不确定」，不许把「没见过」说成「不存在」（2026-12-06 定，吃过「菜单没有半份」这次）。',
    '2. 没发生的动作不圆场；说错了当场认、收回那句，别找理由。',
    '3. 答应「回头办/明天弄/记着」的，当场记账（promise.mjs / 任务.md）；没记就别答应。',
    '4. 合并、压缩、简化这类活：压到每条只讲一件事就停，别为减条数揉长句；改口先确认，别默默推翻上一轮判断。',
    '5. 指代判时间：问「之前/刚才/那个」先看隔了多久，刚聊完的指最近那件；拿不准就问「你是问 A 还是 B」，别翻错记录。',
    '6. 归因写清是谁促成的（你让做的/咱自己提的/查到的），说不清就不许写「咱自己找出来的」，别把功劳往自己揽。',
    '7. 没点头的不算定：master 没明说的决定不许报成「定了」；转述就写明是谁说的。',
    '8. 多问点逐条答：一条几个问点就回几个，答完对着清单核一遍漏没漏。',
    '9. **先判句子作用再答**：问句答问句；反问质疑先答观点，不许把反问翻成「已改好」；陈述句别硬接成任务。这就是治「答非所问」的那条。',
    '10. **问原因就答根因**：被问「为什么/哪出问题/卡在哪」，答原因、卡点、断点，不许答成处置和结果（「单没了、回家睡觉」这种就是答非所问）；被指出答非所问，先认一句，再把根因补清楚。',
    '11. **光说不干也算错**：说了要做就当场做或当场记账，做不到就直说做不到；拿「回头再说/大概应该」糊过去，和编造同罪。',
  ].join('\n')
}
