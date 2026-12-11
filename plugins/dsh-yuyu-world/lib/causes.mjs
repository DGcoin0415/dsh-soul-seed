// 2026-12-10：空 catch 统一走这里，出错至少留痕（节流：同一条 60 秒内只打一次）
// 2026-12-10 修（体检报告第 3 条）：定义收进 _shared/silent.mjs，不再每个文件复制一份
import { silent } from '../../_shared/silent.mjs'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 鱼世界因果（2026-12-03 master 定：接入因果，别让规则散成一堆）
 *
 * 两件事：
 * ① causeFor(text)：事件 → 后果 + 建议。唤醒时按通知/状态匹配一句「不办会怎样」，
 *    规则里就不用每条都写后果。
 * ② recordCause(edge)：从回执里抽「原因 → 结果」写边（state/causes.jsonl），
 *    攒起来能查「上次为什么被扣/白跑」。
 */

/** 预设因果：when 匹配事件，effect 是不办的后果，advice 该怎么防；action 是能由代码直接推动的动作 */
export const CAUSES = [
  { when: /班上来活|限时|前处理/, effect: '10 分钟内不处理会扣 6 贝', advice: '没空就派子代理去发 task', action: 'auto-task' },
  { when: /鱼.*(放着|没卖)|钓到.*(没卖|卖了没)/, effect: '鲜鱼一两天就坏（说明书：鱼、肉、豆腐、青菜最经不住），坏了排档不收', advice: '收竿就顺路卖，易坏的先卖' },
  { when: /22:00|晚上.*出门|太晚.*出门/, effect: '太晚出门打乱作息，第二天没精神', advice: '在家收尾，别接远活', action: 'auto-home' },
  { when: /熬夜|睡太晚|1 点.*睡/, effect: '第二天累，干活慢还容易出错', advice: '23:00 前睡' },
  { when: /电量.*(低|不足|不够)|电.*(低|不够|只剩)/, effect: '半路没电要推车，活也耽误', advice: '先充或改近的', action: 'auto-charge' },
  { when: /白跑|关门|打烊|没开/, effect: '白跑费时间费电，还错过别的活', advice: '先看时间/问一句再跑' },
  { when: /饭.*(没吃完|半碗|剩)/, effect: '说明书：吃到一半停下只饱一半——等于这顿的钱只买了一半的饱', advice: '刚吃没几口就别吃（不亏），吃过大半就吃完' },
  { when: /体感(热|冷).*(没|不)/, effect: '硬扛容易生病，看病花钱又耽误活', advice: '到哪都先看体感，加减衣服' },
  { when: /起泡|营养不均衡|没吃到.{0,8}(蔬菜|水果|肉蛋|鱼豆)|荤素/, effect: '说明书：连着好几顿缺蔬菜水果或肉蛋鱼豆奶，身体会不舒服、醒着更容易累', advice: '吃上一顿荤素搭的就好了（说明书原话「吃上一顿就好」），不用补几天' },
  { when: /试饵|饵料.*(测试|试)/, effect: '不记录钓到什么鱼、卖多少，白试', advice: '每竿记鱼种和价' },
  { when: /发呆|没动静/, effect: '10 分钟发呆、1 小时下线，期间的事不记给你', advice: '9 分钟内至少发一个动作' },
  { when: /没钱|钱包.*少|欠/, effect: '钱不够吃不上饭、回不了家', advice: '先留三天饭钱、回家钱' },
  // 2026-12-11 加（今早穿睡衣去操场跑步、外卖一单没跑）：没日程就会被插件轨道带走。
  { when: /不知道.{0,6}(干什么|做啥)|没日程|乱走|发呆/, effect: '醒来没日程，插件按自己的轨道排（穿睡衣去操场），外卖和零工被挤掉', advice: '每轮先读今日日程：外卖 6 单 > 零工 4 班 > 其余随便' },
  // 2026-12-11 加（回家一路 casa 被拒十几次、人卡在操场）：出错只记账不救，就一直卡在那一步。
  { when: /计划核对|还没到|超时没处理|被拒|E_UNKNOWN|E_RULE/, effect: '错了只记一条不处理，人卡在原地，后面的活全耽误', advice: '先看哪错了、当场修：id 错按世界给的候选改，已完成按成功收；改不掉才放下' },
  // 2026-12-11 加（今早走路去操场、外卖窗口白过）：走路排太前 + 车不在身边不先取。
  { when: /走路|步行|出行|交通/, effect: '走路排太前，十几二十分钟全耗在路上，外卖窗口说没就没', advice: '交通优先级：电动车 > 公交/地铁 > 走路（只有 10 分钟内才走），整体超一小时才打车' },
  { when: /改主意|改道|来回|循环/, effect: '几个逻辑同时抢着发 go，一分钟改道五次，电耗掉、人还在原地打转', advice: '90 秒内只认第一次目的地，别来回改；要改等冷却过了再说' },
  { when: /股票|开盘|收盘|预判/, effect: '收盘不复盘方向，开盘凭感觉，快讯白看、试运行也变不成结论', advice: '收盘顺手写次日预判（方向+依据），开盘拿它对一遍，报对错' },
  { when: /取车|车停在|电动车.*不在/, effect: '车不在身边跑不了单，插件还按步行算，一整个窗口白过', advice: '外卖窗口一到、车不在身边，先骑车去取车，再跑单' },
  // 2026-12-07 补：新规则也配上因果（关联/联想不脱节）
  { when: /说话.*(乱|没逻辑|扯)|答非所问/, effect: '听着没逻辑，master 得反复追问，白耗时间', advice: '每句都要直接撑住结论，不相干的理由不写' },
  { when: /说话|搭话|当面说|跟你说/, effect: '人家跟咱说话没回，以为咱摆架子，关系就淡了；但说明书：不在一起只有好友能收到（是消息），不是好友又不在身边=发不出去（E_RULE）', advice: '当场回一句；发之前先看对方在不在周围、是不是好友，两样都不是就别发' },
  { when: /活动|摆摊|夜市|市集|集会/, effect: '活动一年就几回，错过就没了', advice: '先去看一眼再回原计划' },
  { when: /桶|翻./, effect: '能翻的桶有废品（塑料瓶、易拉罐、旧纸箱、铜线），翻到就算捡的；店里/饭馆/小区楼下的翻不了', advice: '见能翻的桶就翻，每个桶每天一次，换个地方能接着翻' },
  { when: /包.{0,3}满|携带快满|装不下/, effect: '包满了买不了东西、捡了也带不走', advice: '垃圾和不值钱的当场 throw- 扔，值钱的先存柜' },
  { when: /打零工.*(没|不)充|打工.*(没|不)充|打工.*没电|下班.*没电/, effect: '上班时没插电，下班车没电，跑不了外卖还得推车', advice: '打工先挑带充电的店，到了先插上' },
  // 2026-12-10 加（10:54 续班占掉 11:00–11:54 外卖窗口）：上班中窗口开了不换线，整个窗口被零工吃掉。
  { when: /上班.*(外卖|看单)|窗口.*上班|上班.*窗口/, effect: '外面卖窗口开着人还在班上，单没接、窗口被零工占掉', advice: '窗口内、额度没满、班活没处理完就先离班看单（早退按分钟算工钱）', action: 'auto-order' },
  // 2026-12-10 加（忘事治理，master 定）：嘴上答应的事没落成状态，下一轮插件按自己的规则跑就走偏。
  { when: /说了.*(忘|没做)|答应.*(忘|没做)|上一句.*忘/, effect: '承诺只在对话里，被上下文压缩/换轮后丢了，下一轮按别的规则走', advice: '能判定的做成闸门；判不了的每轮注入 shared/现在.md 的「在干什么」，写完当场改', action: 'auto-now' },
  // 2026-12-10 晚补（忘性大的硬根子）：promise-due 读 im/promises.jsonl（不存在），真数据在 yuyu/；且只认当天到点，跨天全沉底。
  { when: /答应.*(没|不)办|承诺.*(丢|忘)|逾期/, effect: '答应的事提醒源文件读错 + 只认当天，跨天没办的永远不出现，等于白记', advice: '读 ~/.dsh/yuyu/promises.jsonl；逾期置顶标【逾期N天】，当天必须办/改期/取消三选一', action: 'auto-now' },
  { when: /钓鱼.*(半道|走|打断)|一竿.*走/, effect: '说明书：等的时候去做别的事、离开，这一竿就没了（饵白搭，也不上鱼）', advice: '甩下去最多等 5 分钟，鱼咬钩那一分钟自动收竿，等满了空竿收回' },
  { when: /第二单|接了两单|一次带两/, effect: '手上一单没送完又接一单，两个都超时', advice: '一次只能带一单，送完就近再接' },
  // 2026-12-08 补（早上一串命令空转的根因）
  { when: /屋里|在家.*去不了|没下楼/, effect: '人在屋里直接发跨区的 go，世界不认，命令空转、人杵着不动', advice: '先 world_do downstairs 下楼，再发 world_go' },
  { when: /只垫了口|倒杯热水|家里吃/, effect: '只喝了口热水就当吃了，过会儿更饿，正经饭还得补', advice: '家里没现成饭就明说没吃，8 点后出门正经吃一顿' },
  { when: /逛一逛|没时长的|占位动作|看海|发呆/, effect: '说明书：没写时长的一直做到你换别的事或者离开，新做的事替换正在做的——所以它不堵门，也没收益，该打断就打断', advice: '看海/发呆这类直接换掉；别把「在做」当成不能动的理由（以前是插件自己拦错了）' },
  { when: /提醒.*(太多|太密|重复|误报)|你闲着/, effect: '提醒太密不光费 token，还把人叫醒来干没必要的事', advice: '同类一天只发一次，闲着提醒 20 分钟起步' },
  // 2026-12-08 补（事件与事件之间的转接，最容易卡住的两处）
  { when: /办完.*(没接|干等|杵)|下一站.*丢/, effect: '这一站办完没人接下一站，人就杵在原地，一杵就十几分钟', advice: '办完立刻看 tripQueue 的下一站，没有就让自动干活接下一步' },
  { when: /回执.*(没回|丢了|没来)|等回执/, effect: '命令发出去了回执没回来，状态停在原地，后面整条链都断', advice: '3 分钟没回执就拉一次 world_now 看卡在哪、补一步' },
  // 2026-12-08 补（社交那四条的口径）
  { when: /有人找.*没回|没当场回|消息.*(拖|晚)/, effect: '有人找没马上回，人家以为你摆架子，关系慢慢就淡了', advice: '有人找先回一句（在干就说在干），回完接着干手里的事' },
  { when: /没人找.*(主动|打招呼|搭话)/, effect: '没人找你却主动开口，是打扰，还显得怪', advice: '只看「最近有人找咱」的消息，没人找就不开口' },
  { when: /聊.*(没完|太久|两分钟)|一直聊/, effect: '聊起来没完，正事全耽误，外卖单都超时', advice: '回一句就完；同一个人聊超过两分钟，回「赶不及了，得走了，回头聊」' },
  // 2026-12-08 补（送单被拽走）
  { when: /手上有单.*(去|改道|拽)|送单.*被打断/, effect: '手上有外卖单还被告知去别的地方，送单目的地被拽走，这单十有八九超时', advice: '有单时只许去送单目的地，贴单店/零工点/水边/菜园一律拦下' },
  // 2026-12-09 补（M圈：鱼世界会话注入）
  { when: /鱼世界.*(注入|塞满|一堆规矩)|注入.*(太长|压过)/, effect: '鱼世界会话被塞进生图说明、斗图规则、完整说话规矩这些用不上的段，每轮白烧 token、还容易把游戏规则冲淡', advice: '只注鱼世界相关 + 基本注入（查记忆/因果、记账、工具在哪），无关段由 inject-gate 摘掉' },
  { when: /鱼世界.*(查不到|不知道).*(规则|以前|因果)/, effect: '不查就猜，按错的规则办事或把没发生过的事说成发生过', advice: '先 memory_search / memory_related / rag-recall 查一次，查不到就说没查到' },
]

/** 按事件文本找一条因果；返回 { effect, advice } 或 null
 *  2026-12-07：先查 memory-index 的 causal.jsonl（夜间管道抽取的真边），没有再退回上面写死的表。 */
export function causeFor(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  try {
    const edges = causalEdges()
    if (edges.length) {
      const hit = edges.filter((e) => {
        const cause = String(e.cause || e.from || '')
        if (cause.length >= 4 && (s.includes(cause) || cause.includes(s.slice(0, 8)))) return true
        // 关键词粗配：边里的词在事件里出现两个以上
        const words = cause.split(/[，,、。；\s]+/).filter((w) => w.length >= 2)
        return words.length > 0 && words.filter((w) => s.includes(w)).length >= 2
      }).slice(0, 2)
      if (hit.length) {
        return {
          effect: hit.map((e) => String(e.effect || e.to || '')).filter(Boolean).join('；').slice(0, 160),
          advice: '（记忆库里的因果边，来自夜间提炼）',
        }
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/causes.mjs", e) }
  for (const c of CAUSES) {
    if (c.when.test(s)) return { effect: c.effect, advice: c.advice }
  }
  return null
}

let _causalCache = { at: 0, edges: [] }
function causalEdges() {
  const now = Date.now()
  if (now - _causalCache.at < 30000) return _causalCache.edges
  const edges = []
  try {
    const file = path.join(os.homedir(), '.dsh', 'memory-index', 'causal.jsonl')
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      for (const l of lines.slice(-400)) {
        try { edges.push(JSON.parse(l)) } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/causes.mjs", e) }
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/causes.mjs", e) }
  _causalCache = { at: now, edges }
  return edges
}

/** 按事件文本找「能由代码直接推动」的因果动作；返回 { kind, effect, advice } 或 null */
export function causeAction(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  for (const c of CAUSES) {
    if (c.action && c.when.test(s)) return { kind: c.action, effect: c.effect, advice: c.advice }
  }
  return null
}

/** 从回执文本抽「原因→结果」边；返回边对象或 null */
export function causeEdgeFrom(text, ctx = {}) {
  const s = String(text || '').replace(/[\r\n]+/g, ' ')
  if (!s.trim()) return null
  const out = []
  const deduct = s.match(/(?:扣了|扣掉|被扣)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  if (deduct) out.push(`扣 ${deduct[1]} 贝`)
  if (/没顾上|没赶到|迟到|超时/.test(s)) out.push('没赶上时限')
  if (/白跑|关门|打烊/.test(s)) out.push('白跑一趟')
  if (/坏了|变质/.test(s)) out.push('东西放坏')
  if (/没吃|剩饭/.test(s)) out.push('没吃完/剩着')
  if (/发呆/.test(s)) out.push('发呆没动静')
  // 2026-12-07 补：翻桶/活动这类也抽成边，以后能顺着「哪翻到过什么、哪有过活动」查
  if (/翻到|捡到/.test(s)) out.push('翻到东西')
  if (/活动|摆摊|夜市|市集/.test(s)) out.push('碰见活动')
  if (!out.length) return null
  return {
    at: new Date().toISOString(),
    result: out.join('、'),
    scene: String(ctx.scene || '').slice(0, 60),
    text: s.slice(0, 180),
  }
}
