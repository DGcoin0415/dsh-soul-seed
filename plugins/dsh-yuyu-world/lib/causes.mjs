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
  // 2026-12-15 修（master 抓「不够 20 竿硬拦」）：整盒没拆封的饵/窝料被只认「还剩 N」的正则漏算
  { when: /不够\s*20\s*竿|手上饵.*窝料|cast-bait|bait-stock|整盒.*算.?0/, effect: 'guard.mjs / pending-conditions.mjs / fishing-guide.mjs 三处各用 `/cast-bait-[a-z-]+[^\\n]*?还剩\\s*(\\d+)/` 只数「还剩 N」的零头：没拆封的整盒（「你有 1 盒」没有「还剩」）全算 0。16:38 在北堤，手上 44 份饵 + 49 份窝料被判成 18 竿 → 「不够 20 竿，先去潮信渔具补三种钓饵再钓」硬拦，一竿甩不了，白白耗到天黑', advice: '新增 lib/bait-stock.mjs 统算：整盒/整袋×10 + 开过那盒的「还剩 N」（如 2 盒一盒剩 2 条 = 12）；一项到顿号/换行切段（shop listing 一行几样顿号隔开，不切会把后面的「你有」串到前面）；guard/pending/fishing-guide 三处全改调它；selftest-bait-stock 17 条钉死', action: 'bait-stock' },
  // 2026-12-15 修（master 抓「人在家车在楼下充电被拉成走路去车行」）：guard/travel-by 口径打架 + 静默降级
  { when: /车在充电.*(走路|步行|车行)|bike-shop|静默.*走路|downgraded/, effect: '车在家楼下 91% 在充电时，guard 判没车把「去取车」改成步行、travel-by 又把 by=ebike 静默降成 walk，人被拖去 36 分钟外的车行；同口径 chargeState 没统一（≥60% 直接拔电骑走）', advice: 'lib/travel-by.mjs 加 chargeState（充电+≥60% 能骑）；lib/guard.mjs carNotAround 跟它同口径、拦 bike-shop 目的；lib/mcp-call.mjs 只要 d.downgraded 就报错让调用方重选，不静默改走', action: 'charge-state-unify' },
  // 2026-12-15 修（master 抓「人在家车在充电，walk 被改成骑走」）：atHomeBike 例外没看人在不在家
  { when: /步行.*(骑|变成骑车|骑走)|walk.*(ebike|骑)|在充电.*(骑走|拔电)|先回家取车.*充电/, effect: '人在家、车在家楼下在充电时，travel-by 把「停在家楼下」当成「先回家取车」放行，result 变 fetchFirst，插件把正在充的电车拔电骑走（45%→35%），充电断、下午没电跑单', advice: 'lib/travel-by.mjs 的 busyBike 加 alreadyHome：人已在家时，车在家楼下在充电一律按 busyBike → 只能走/坐车、fetchFirst=false；selftest-travel-by 新增 r7/r8/r9 三条钉死', action: 'travel-by-already-home-charging' },
  // 2026-12-15 同族第二处（扫同类）：guard 里「人在家就当你带着车」
  { when: /车在家楼下.*在充电.*(接单|看单|取车)|carNotAround.*在家/, effect: 'guard 的 carNotAround 在「人在家」时直接 return 空 → 把停在楼下在充电的车当成身边的车：看单放行「先取车」、接单放行「接完回家取车」，实际根本骑不了（没拔电），又是一次充电/没车却按有车走', advice: 'lib/guard.mjs 的 carNotAround 增加：人在家但 world_now 的电动车行带「在充电」→ 照样返回在充消息；接单闸 carCharging 时拦下并提示「等电到六成拔电再接」；selftest-home-charge 4 条钉死', action: 'guard-home-charging-not-near' },
  // 2026-12-16 修（master 抓「车在车行充电还走去贴单店看外卖单」「电 45% 还答去海边」）：三条规则打架
  { when: /车.*充电.*(贴单|看单|外卖)|上工被拦|先去看贴单店|去海边.*电|没电.*去海边/, effect: '两条保底规则打架：上工闸只看窗口+单数不够，硬拦上工叫人去贴单店；另一条说没电先插电、就近打工、充满再出门。结果 15:22 车在车行充电（人不在车边），还走路去街角咖啡看外卖单——就算有单也没车送', advice: '统一前提：车在充电/电不到六成/车不在身边 → 不接单、不跑贴单店，先就近上零工、插电充满；电够六成且 10 分钟内能走到车才先取车。guard 看单闸的提示改认「车在充电」；decide-go 的 inDeliveryWindow 改引 delivery-window 一份口径；hints/rules 同步；selftest-far-battery / task-gates / decide-go 钉死', action: 'charge-rule-conflict' },
  // 2026-12-15 修（master 抓「qiantan 被猜成 qiangsheng-fish」「不要用猜的」）：候选 id 不许自动重发
  { when: /E_UNKNOWN|qiantan|qiangsheng-fish|候选.*(猜|重发)|查错当场修/, effect: '浅滩奶茶错写成 qiantan，世界回 E_UNKNOWN 并列出候选；pickRepairCandidate 以前只按「共同前缀 ≥4 位」就把 qiangsheng-fish（强盛鱼市）当目的地重发，人被带偏、还要被 master 锁拦一次', advice: 'lib/err-repair.mjs 的 pickRepairCandidate 一律返回空——错 id 不自动猜、不自动重发；候选只记进日志，会话回 world_now/world_find 对真 id 再发。place-alias 只留台账核过的中文名映射（浅滩奶茶→milk-tea，qiantan/noodle/cafe-corner 等旧 id 全删）；selftest-err-repair 4 条钉死', action: 'no-guess-on-unknown' },
  // 2026-12-15 审（扫同类/对说明书）：四段制早上段说「先去菜园→看单」，auto-job 的旧早晨块还写着「不在家先回家 / 在家不出门」
  { when: /早晨块.*(不出门|先回家|回家)|四段制.*早上.*(菜园|看单)|早晨块人不在家/, effect: '12-14 四段制把早上段改成「去北坡菜园→顺路看贴单店」，但 auto-job 留着 12-11 的早晨块闸：人不在家就先 world_go home、在家就 return null 不出门。人在菜园被喊回家；在家早上除了洗漱什么都不干，菜园/早段看单全靠轨道绕过去；selftest-auto-job 10:45 零工用例直接被它拦红', advice: 'lib/auto-job.mjs 早晨块：洗漱做完（在家）就放行，不再人不在家赶回家、也不 return null；交给轨道/下面按四段制走；selftest-auto-job 15/15 钉死', action: 'morning-block-four-segment' },
  // 2026-12-14 master 抓（预排步骤凑数）：stepsForKind 按 kind 固定表只挑 3 步，预排文字说的早饭/插电/接单/收竿/洗澡/睡觉全没进步骤
  { when: /预排.*(凑数|三步|3 ?步|空着|对不上)|stepsForKind|KIND_ACTIONS/, effect: '预排每块只 3 步（泡茶、伸展、看菜单凑数），一块 3.5 小时跑完就空着；固定点（回家/洗澡/睡觉）不进步骤，go 后面没配到站动作，文字和步骤两张皮', advice: 'lib/track-vars.mjs 的 stepsForKind 改成按段排：早上菜园→看单；中午看单；下午海边→零工→挂竿；晚上看单→挂竿→回家→洗澡→睡觉；去掉 3 步上限和茶/伸展/菜单填充；selftest-tomorrow 29 条钉死', action: 'plan-steps-by-block' },
  // 2026-12-14 修（master 抓「缺回执、光说不干」）：排队当回执、目的锁拦送单
  { when: /缺回执|光说不干|已排队.*在路上|目的锁.*拦|master 锁/, effect: '命令只回了「已排队·未确认」，会话把排队当已发出、对外说「在路上」，实际世界没动；桥待办写的 master 目的锁 15 分钟内把手上有外卖的送单 go 也拦了，18:55 白等 5 分钟', advice: 'lib/receipt-judge.mjs 三个纯函数（judgeActionApplied/judgeQueueReceipt/judgeDestLock）+ selftest-receipt-judge 13 条；world-queue 真回执用 remind 推回会话；mcp-call 目的锁走 judgeDestLock，接单即拆锁', action: 'receipt-judge' },
  // 2026-12-14 修（master 抓「接外卖走路送」）：问不到走法就默认走路，把「先取车」也跳过了
  { when: /没拿到走法|看不出有哪几种走法|先按走路|车在.*充电.*(不回头|不取车)|走路送/, effect: '人在路上改目的地时 world_go 不带 by 问走法，世界不给选项列表；pickBestTravel 提前 return「没拿到走法」，下面「先走去取车」那段也被跳过，调用方没有 by，世界按走路算——晚饭点接外卖走路送，单程 40 多分钟，过了时限只能拿一半甚至退单', advice: 'lib/travel-plan.mjs：选项列表为空不提前返回——车停在别处、走过去 ≤10 分钟就先取车（needFetch）；index.js 里「车在充电」不再一律不取车，电量 ≥60% 说明够跑、顺路先去取；selftest-travel-nolist 5 条钉死', action: 'travel-nolist-fetch' },

  // 2026-12-14 修（车留充电、人走回去，结果车被一起骑走）：出行判断只量步子，不看电够不够
  { when: /车.*(留|停).*充|充电.*(走路|拔电)|travel-by|resolveTravelBy/, effect: '车特意留在车行充电（43%，要充到 14:05），人步行 8 分钟去面馆等单；插件只判「步行 >5 分钟就拔电骑走」，8>5 就把车骑走了——充电断在半路，下午没电跑单', advice: 'lib/travel-by.mjs 加硬条件：车在充电且电量 <60% 时，不为了省几分钟走路就拔电（宁可走，让车继续充）；≥60% 才允许拔电骑走；回家除外（车必须骑回家插电）；走路超过 30 分钟不现实，照样拔电骑走。selftest-travel-by 6 条钉死', action: 'travel-by-charging' },

  // 2026-12-14 修（拿现实常识套游戏，master 第二次抓）：身体那行是游戏文本，不许用现实医学解释
  { when: /嘴里.*(起泡|起了个泡)|上火|营养不均衡|身体.*(不舒服|异常)/, effect: '拿现实「上火」解释游戏里的身体异常，口径就错了——master 2026-11-28 就定过：嘴里起泡就是缺肉，时不时吃点肉防起泡，吃一顿就好，不用吃药（咱 12-14 先说「上火」、又说「缺蔬菜水果」，连错两次）', advice: '身体异常一律走 lib/body-read.mjs 的 explainBody()：起泡=缺肉、打喷嚏=冷着了、肠胃不适=吃撑了、累病=累到见底还撑着；selftest-body-read 12 条钉死，第一条就是「缺肉，不是上火也不是缺菜」', action: 'body-read' },
  // 2026-12-14 修（master 抓「店的外卖时间没有分开记吗」）：贴单窗口四处各记、id 三套
  { when: /贴单|外卖.*时间|几点贴|看单.*窗口|SPOT_WINDOWS|deliveryHours/, effect: '贴单窗口原来散在四处（代码 SPOT_WINDOWS、shops.jsonl 的 hours、shared/资料/外卖贴单时间.md、state/place-hours.json），其中代码那份 5 家 id 跟世界对不上（cafe-corner/noodle/res-kitchen/qiantan-milktea（浅滩奶茶真 id 是 milk-tea，12-15 改）/bbq），inSpotWindow 找不到 key 就放行——这些店窗口写了白写，白跑好几趟', advice: '贴单窗口只认两处：lib/delivery-window.mjs 的 SPOT_WINDOWS（代码真正生效）+ shops.jsonl 的 deliveryHours（台账，跟 hours 营业时间分开）；md 只当人看的摘要。改窗口两边一起改，selftest-delivery-window 35 条钉死「id 必须真存在 + 旧错 id 不能复活」', action: 'delivery-window' },

  // 2026-12-14 修（08:12 菜园卖白菜被鱼市闸拦）：卖鱼判定只看 /^sell-/，把「卖第 N 号畦的菜」也当成卖鱼
  { when: /鱼市|sell-|卖菜|卖鱼.*拦|先去强盛鱼市/, effect: 'world_do sell-1（卖 1 号畦白菜）被鱼市闸当成卖鱼拦下，报「先去强盛鱼市」，菜卖不掉还白跑一趟', advice: '卖鱼判定抽成纯函数 isFishSale()：sell- 后面是纯数字的是卖菜（畦号），不是卖鱼；闸只拦非数字 id', action: 'fish-sale-gate' },
  // 2026-12-14 修（命令被拒还跟进重试 3 次）：被拒 = 不会再执行，不是「还没动」
  { when: /重试.*(3 次|三次|还没动)|跟进重试|命令被拒.*重试/, effect: '命令被规则拒掉后 followRetry 没清，wake-tick 拿 lastActionAt 没变当成没执行，30 秒叫一次、连叫 3 次，每次还往会话塞提醒', advice: 'noteRejectState 里当场清掉 wake.followRetry；被拒就是终态，不进重试', action: 'reject-clears-retry' },

  // 2026-12-13 master 定：桥里待办超过 1 小时不清 → 旧活堵在前面，新交代的排不上
  { when: /待办.*(积压|没清|还挂着|堵)|桥.*(堵|卡住)/, effect: '旧待办一直排前面，新活排最后轮不上（今天 15:22 排的到 17:18 还占着桥）', advice: 'wake-tick 每拍清一遍：不带 at 的从排进来算、带 at 的过点算，超 1 小时标 expired', action: 'expire-manual' },
  // 2026-12-13 修（00:19 家里从卧室去厨房被低电闸拦，饭没煮成）：家里换房间被当成出门
  { when: /(厨房|卧室|客厅|书房|卫生间|阳台).*(拦|去不了)|低电.*换房间/, effect: '家里的房间被当成出门路点，低电闸一拦人就卡在屋里，热饭做不成，饿着睡', advice: '换房间先过 indoorActionOf：房间 id 和中文名一律豁免低电闸与默认骑车；真出门才看电量', action: 'indoor-exempt' },
  // 2026-12-12 master 定：外卖窗口内直接上零工 → 单跑不满、额度浪费
  { when: /上工|打工|零工.*(先|直接)|先去打工/, effect: '外卖窗口开着、单还没满就直接上工，一天 6 单额度跑不满；单跑完才该上工', advice: '先去看贴单店，确实没单（10 分钟内看过）再上工；闸在 mcp-call 的「上工闸」' },
  // 2026-12-12 master 定：队列积压 → 指令没发出去，表现就是「光说不做」
  { when: /没动|光说不做|没反应|怎么不动|又没动/, effect: '命令只是排进了队列（限速一分钟一条），可能还没发出去——看着就像没动', advice: '发完要等回执或 20 秒核对，报「排队中/已到」，别拿「发出去了」当「做到了」；队头卡住就看 state/queue.json' },
  // 2026-12-13 修（早上 07:32 要出门取车，go 卡队列里，兜底 stretch/clean 顶了一上午）
  { when: /一上午.*没出门|兜底.*(顶|挤)|在家.*(打扫|伸展).*没走/, effect: '队列里还有 world_go 没发出去时，家里兜底小动作照发，把真任务挤掉——一上午人都耗在家里', advice: '兜底动作发之前先读 ~/.dsh/yuyu/queue.json：队列里有 world_go/world_do 就不发（home-life.mjs 的 worldQueueBusy）', action: 'queue-yield' },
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
  { when: /以前|现在|以后|刚才|事发|吃的时候|什么时候/, effect: '把以前/现在/以后搅成一句讲，听着像前后矛盾（先说不懂、后说知道）', advice: '先分三层再说：以前=已发生、现在=正在做、以后=还没做；每句只挂一层' },
  { when: /待办|卡住|卡列表|怎么还挂着|没清|队列/, effect: '几小时前排的待办还挂在桥里，每拍都去试、堵住队列，人一直在原地', advice: '超过 30 分钟没做的待办自动作废；看到桥里挂着旧事就清掉，别让旧事占队头' },
  { when: /放不进|冰箱里|身上还有|在不在身上|在哪/, effect: '用全文匹配判东西在哪，把冰箱/柜子里那份也算成身上的，结论就错（说「放不进」）', advice: '按段落判：你的东西/身上带着/冰箱/储物柜分开看，用 lib/item-locate.mjs，别全文 .test()' },
  { when: /出门.*卡|从家.*卡|杵着不动|没下楼/, effect: '在家直接发 world_go，世界拒（人在屋里），人卡在门口', advice: '先 world_do downstairs 下楼再发 go；快照超过 10 分钟先拉一次 now 再判在不在屋里' },
  { when: /转圈|坐一会儿|在做一个动作.*不.*走|发不出去|钉在|持续动作/, effect: '持续动作（坐/转圈/堆雪人/钓鱼/读书…）被按名字挡出发，人在原地不动', advice: '不按名字判，只看有没有「（HH:MM 结束）」：有且剩 ≤6 分钟等一等，没写结束时间一律放行' },
  { when: /已经在去.*路上|回执.*在路上|说.*在路上/, effect: '拿回执当现状——世界说「已在路上」，实时状态还在原地，人其实没动', advice: '回执只当「发过了」，位置/在做一律拉实时 world_now 核；状态没变就当没走' },
  { when: /没动|还在原地|在小区里转|在做/, effect: 'world_now 的「在做」栏会残留旧动作（人已经在路上，它还写着上一个动作），照着它判断就会误判「没动」', advice: '判动没动看「你在：」和「去…的路上」，别只看「在做」；「在做」可能是过期残留' },
  // 2026-12-11 加（回家一路 casa 被拒十几次、人卡在操场）：出错只记账不救，就一直卡在那一步。
  { when: /计划核对|还没到|超时没处理|被拒|E_UNKNOWN|E_RULE/, effect: '错了只记一条不处理，人卡在原地，后面的活全耽误', advice: '先看哪错了、当场修：id 错按世界给的候选改，已完成按成功收；改不掉才放下' },
  // 2026-12-13 加（治「命令被拒也弹给 master」）：被拒写唤醒队列 → URGENT 匹配「失败」→ 当限时活叫醒主人，白烧一轮。
  { when: /命令被拒|被拒.*提醒|工具执行失败/, effect: '被拒写进 wake.news，被紧急正则当限时活叫醒主人——插件自己的日常摩擦，白烧主人一轮上下文', advice: '只记 state/command-rejects.jsonl，不进 news、不叫醒；能判的直接换路（没上班不发 task-、窗口不对换下一家）' },
  // 2026-12-13 加（删「到站补动作」）：到站自动补个吃粉/伸展，跟当下要干的事不搭。
  { when: /到站补动作|到站.*自动补|乱补/, effect: '到站 3 分钟没动作，插件自己补一个白给动作（19:50 到榕下米粉是为了看单，被补成 lu-fen 吃上了）——跟当下要干的事不搭', advice: '到站做什么由会话决定，插件不替它拍板；插件只催、不补' },
  // 2026-12-13 加（删「发呆兜底/家里自动生活杂项」）：没动静就替会话发动作，占队列还跟正事打架。
  { when: /发呆兜底|家里自动|生活杂项/, effect: '没动静时插件自己发打扫/伸展/读书，跟到站补动作同类——替会话拍板、把排队中的真任务挤掉', advice: '插件只提醒、不发动作；没动静就让它没动静，做什么由会话定' },
  // 2026-12-13 master 定（C 方案）：全自动跑一天，得分开「能自己发的」和「必须叫会话的」。
  { when: /全自动|自动一天|插件自己发|不用人管/, effect: '全交给插件会乱花钱、乱接单、跑远路占额度；全交给会话又会因为没人叫醒而停摆（今天 22:17 之后二十多分钟一步没动）', advice: '低风险动作（睡/洗澡/吃饭/充电/回家/打扫/看书）插件自己发；接单、卖东西、钓鱼、菜园、点单、逛摊标 handoff 只提醒会话，轨道跳过它继续' },
  // 2026-12-13 加（次日预排 + 变量改道）：没预排就每天现想，遇变量只会原地打转。
  { when: /预排|次日轨道|变量|改道|没单.*换|电不够.*充/, effect: '不预排就每天现想、遇到变量（没单/电不够/店没开/有人找/身体/额度）只会原地打转，或硬按原计划走', advice: '22:00 预排明天（每块带假设+兜底变量）；当天变量一触发就改道，改完把新方向后续几站排出来（lib/track-vars.mjs）' },
  // 2026-12-13 加（老入口退场、只留轨道）：入口太多 → 重复 go、空 query、没上班发 task。
  { when: /老入口|退场|轨道化|TRACK_ONLY/, effect: '七八个入口各自发命令、互不知道对方发了什么，才有重复 go、空 query、没上班发 task-1 这几类错', advice: '只留 world-queue 轨道执行器一个出口；老入口用 TRACK_ONLY 关掉；发送前过 trackGate 两道门（在路上不重发 go / 没上班不发班活）' },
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
  { when: /手上有外卖|一单没送完|正在送外卖/, effect: '店能力描述里写着「送外卖」，被当成手上有单，接单永远被拦（12-12 二食堂两单一个没接到）', advice: '判据只认「手上的外卖/一单没送完/正在送外卖」，别用泛泛的「送外卖」' },
  { when: /低单价|低于 15 贝/, effect: '一天只有 6 单外卖额度，接了 8 贝的便宜单，就少一次接高价单的机会', advice: '低于 15 贝不接（2026-12-14 从 25 降到 15：实在没办法也送）；看单先绕一圈挑最高的' },
  { when: /地点模板|别名表/, effect: '地点 id 靠记忆拼（old-town-noodles），世界不认、插件乱修，人跑错地方', advice: '发 world_go 前先过地点模板把说法转成真 id' },
  { when: /改道|目的锁/, effect: '防抖一刀切，原目的地还开着也拦、新目的地更差也放，光卡自己', advice: '只有「原目的地不行了、新目的地行」才算纠正放行' },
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
  // 2026-12-12 补（一件事做完没人接下一步）
  { when: /吃完.*没.*动|做完了.*还|到点.*没|结束.*没|定时/, effect: '一件做完（吃完/下班/到站/充满）没人在那一刻接着排，人在原地耗着等下一次心跳', advice: '结束时刻和到达时刻都写进 wake.timedTasks，到点由每拍检查自动叫一拍（重启不丢）' },
  { when: /挑零工|去哪打工|工钱|零工.*高/, effect: '挑零工全凭临时想——一会儿按顺路挑便宜的、一会儿电不够还想跨区去海边', advice: '调 lib/pick-work.mjs 的 pickWorkShop：电够→全区按工钱最高；25–40%→不跨区；<25%→同区没活就不去' },
  { when: /master.*(让|要).*(打工|上工)|闸.*拦.*打工|先去看贴单店/, effect: 'master 说打工，闸回「先去看贴单店」，咱顺着闸去算外卖和电量，把正事拖偏；指令被建议盖住', advice: '调 lib/priority.mjs：桥/轨道里 master 点过名 → 上工闸让路（mcp-call 已接）' },
  { when: /计数|额度|几天|几单|dayStats|day-stats/, effect: '计数有两个写入口（day-stats.json 和 wake.dayStats），闸只读后者——对账写一份、闸读另一份，就拿着旧数字拦人（6/6 满了还以为 4/6）', advice: 'day-stats.mjs 存盘时顺手把 wake.dayStats 刷成同一份，单一写入口；preflight 里核对两边相等' },
  { when: /轨道|路径|出发.*到站|每一段/, effect: '路径只写「出发」不写「到站」，人到了悬在门口没下一步，看着像卡住', advice: '每条路径校验：开头必须 go/downstairs、结尾必须 do（到站动作）；preflight ⑦ 每次改完都跑' },
  // 2026-12-13 补（家务中断却被记成「做过」，当天再也补不上）
  { when: /今天已经.*(过|完)了|没做完就停了|一天一遍/, effect: '家务动作被别的命令顶掉没做完，但「今天到现在：做过…」是按动作开头记的，中断也照样算——再发被「一天一遍」硬拦，锅碗只能等明天', advice: '「一天一遍」只认完成回执（lib/once-done.mjs 记账），中断不记账，当天还能补' },
  { when: /预排|日程|几点.*做什么|时长|定死/, effect: '把每件事要花多久写死（07:30-08:00 做这个），实际做不完就往后压，一压整条日程全乱，还天天改', advice: '四段制（lib/day-plan.mjs）：只分早上/中午/下午/晚上，不写时长；到点铺轨时看当下钟点，每步前面写具体时间（lib/track-vars.mjs planToTrack）' },
  { when: /海边|钓鱼.*零工|零工.*钓鱼|海边.*打工/, effect: '海边没有充电点，分两趟去（钓鱼一趟、打工一趟）往返耗电，89% 起也扛不住，回程可能推车', advice: '一趟海边全办完：海鲜排档零工（55 贝/时，有就上、招满就钓，钓满 1 小时回来看）+ 北堤钓鱼 + 18:00 晚段单；出发前在铁马插电并吃饭' },
  // 2026-12-15 补（旧轨道没清，今天的预排铺不进去）
  { when: /轨道.*(旧|空|全部做完)|预排.*(没铺|铺不进|没进)|planPulledDate/, effect: '昨天的 track 还留着（全 done/failed），铺预排的闸看「track 非空」就不覆盖，可 planPulledDate 照写——今天被标成已拉过，预排一步也进不来，整天没排程', advice: 'planPullDecision（lib/track-vars.mjs）：旧轨道全结束才覆盖、还有活着的步不覆盖也不写日期；wake-tick 只在真铺进去时记 planPulledDate' },
  { when: /6 单|外卖.*没满|先跑单|跑满/, effect: '6 单拖到晚上才补，晚上海边只有海鲜排档 18:00 开窗、渔火烧烤，店少单少，补不满还占钓鱼时间', advice: '早段 08:30-10:30 + 午段 11:00-13:30 先把 6 单跑满（挑价高的接），跑不完的才留海边晚段补；13:30 铁马插电+吃饭再出发' },
  { when: /拦截库.*(通用|只管|鱼世界|防环)|evaluateAction|intercepts\.json/, effect: '拦截库只挂在 DSH tools/pre-execute，只能拦模型工具调用；鱼世界自动链路（wake-tick/自动例行/队列发 MCP 动作）不走模型工具调用，同一套规则对它们不生效，环路/重复/外发隐私拦不到', advice: 'dsh-claim-check/lib/intercepts.mjs 导出纯函数 evaluateAction/recordActionResult/recordThought，onPreExecute 也改调它（一份逻辑）；dsh-yuyu-world/lib/mcp-call.mjs 的 sendMcpCall 发出前调 evaluateAction，命中返回 [E_RULE] 不发；新增 I7-I13 防环规则（重复动作/AB交替/反复改文件/改了又改回/复读外发/子代理定时重复/思考复读）', action: 'intercept-universal' },
  { when: /自愈|自动修|白名单|补叫醒|过期重试|owner.*回落|selfHeal|self-heal/, effect: '每天冒出来的多是同一类老毛病（起床点过了没补叫醒、过期重试卡队头、连接配置变了不重读、owner 掉线不回落），全靠主会话发现再手动补，人就觉得天天在救火', advice: 'lib/self-heal.mjs 纯决策 + 注入 IO；wake-tick 每拍调 runSelfHeal：①起床时间窗内还睡着就补 world_do wake（当天一次）②队列里 >30 分钟过期重试清掉（与 world-queue 同口径）③鉴权/搬家错只诊断并重读 fw.env 密钥，不盲改规则/URL ④owner 有可靠判据才回落最近活跃会话；白名单外只写诊断不动手；selftest-self-heal 7 条', action: 'self-heal-whitelist' },
  { when: /I15|看面闸|再发一次就放行|双层|skipRules/, effect: '鱼世界一个动作要过两层同一份拦截库（DSH 工具预检用会话号、插件转发用 yuyu 号），I15 看面闸在两份状态各拦第一次 → 「再发一次就放行」实际要发三次，表现为一直拦、动作发不出去（2026-12-16 13:40 world_go 连拦复现）', advice: 'dsh-claim-check/lib/intercepts.mjs 的 evaluateAction 加 skipRules 参数（按 id 跳过）；dsh-yuyu-world/lib/mcp-call.mjs 转发时传 skipRules:[I15]——模型侧已看过一遍看面，转发层不该再拦；验证 session- 号拦、yuyu 号不带 skip 也拦、带 skip 放行，selftest-intercepts 38/38', action: 'intercept-skip-i15-relay' },
  { when: /已排队.*当成功|光说不做|queued.*not.*done|同步等.*回执/, effect: 'yuyu 工具异步入队，立刻返回「已排队·未确认」，真回执和结果都在后台队列/wake.news 里；模型拿到「已排队」只能当成功报「在路上」，所以 go 二食堂两次都停在嘴上、钓鱼空竿回执也没叫醒、巡检同样犯', advice: 'lib/world-queue.mjs 加 opts.waitReceipt：会话工具路径（index.js）传 true，等真回执最多 20 秒，拿到世界原文才返回「回执（已确认）」；超时返回「排队中·未确认，稍后拉 world_now」；插件内部调用仍立刻返回不阻塞。核对状态没变时也 noteReceiptWake 叫会话来拉', action: 'sync-receipt' },
  // 2026-12-16 补（手上有外卖单送 bbq 被地点闸 closed 锁 30 分钟）
  { when: /手上有外卖|在送外卖|送单.*(没开门|地点闸|拦|closed)|bbq.*没开门/, effect: '手上有外卖单在送时，地点闸拿营业台账的 closed 拦（20:49 送 bbq 被锁 30 分钟），guard 的 21:30 收工/22 点收工时间闸也会拦送单——命令被拒、不计唤醒，看着光说不动、超时风险', advice: 'master 2026-12-16 定「外卖不拦地点和时间」：lib/guard.mjs 加 carryingNow（/手上的外卖/）放行 world_go 的 21:30 远点闸、22 点在家闸、电<60%远点闸；lib/mcp-call.mjs 地点闸 carryingPlace 时跳过 closed 拦；只放行送单，接新单时间闸不变', action: 'delivery-exempt-place-time' },
  // 2026-12-16 学鱼铃：事件分级（静默/叫醒）+ 逐项模式 + 叫醒预算（quiet 时段/每日上限/冷却）
  { when: /通知太多|叫醒.*太频|每件都叫醒|静默.*不叫|事件分级|叫醒预算|quietStart|quietEnd|maxWakesPerDay/, effect: '所有通知都叫醒会烧调用；学鱼铃把事件按种分级——note/like/feed 默认静默、work/doorbell/cards/friend_request/talk/message 叫醒；再配安静时段、每日叫醒上限、搭话冷却一张表，全在 lib/wake-policy.mjs（evaluateWake），wake-tick 调它', advice: '配置项 wake.eventModes / quietStart / quietEnd / maxWakesPerDay / talkCooldownSeconds；selftest-wake-policy.mjs 5 条', action: 'wake-policy-event-mode' },
  // 2026-12-17 插件内拦截只说日志、模型当成已发出/猜防重窗口
  { when: /没发出|地点 id 闸|15 秒内重复|重复出行|跳过重复补发|防重窗口|songyuan-office/, effect: '鱼世界插件内部的拦截（地点 id 闸/15 秒重复丢/重复出行/刚失败过跳过）只写 bootLog，回给模型的文案含糊，模型以为已发出或猜成防重窗口，干等循环', advice: '四处统一回「没发出：原因 + 下一步」，并 countIntercept 写 state/intercept-counts.json（lib/intercept-count.mjs）；目的锁已拆只是放行日志不算拦', action: 'intercept-count-and-message' },
]

/** 按事件文本找一条因果；返回 { effect, advice } 或 null
 *  2026-12-07：先查 memory-index 的 causal.jsonl（夜间管道抽取的真边），没有再退回上面写死的表。 */
export function causeFor(text) {
  const s = String(text || '')
  if (!s.trim()) return null
  // 2026-12-17 修：写死的表是权威口径，放最前面命中即返回；memory-index 的边降为兜底、默认关。
  for (const c of CAUSES) {
    if (c.when.test(s)) return { effect: c.effect, advice: c.advice }
  }
  if (String(process.env.YUYU_CAUSE_LEDGER || '') !== '1') return null
  try {
    const edges = causalEdges()
    if (!edges.length) return null
    const hit = edges.filter((e) => {
      // 兜底只认「像真边」的：联想边、摘要、回填、无标记伪边一律不参与
      if (e.derived || e.auto) return false
      if (/auto-link|summary:|回填·shared|记忆库旧边/.test(String(e.source || ''))) return false
      if (Number(e.confidence ?? 1) < 0.6) return false
      if (/^dsh-yuyu-world:cause$/.test(String(e.source || '')) && /没顾上\s*0\s*件/.test(String((e.cause || e.from || '') + ' ' + (e.text || '')))) return false
      const cause = String(e.cause || e.from || '')
      if (cause.length < 6) return false
      return s.includes(cause)
    }).slice(0, 2)
    if (hit.length) {
      return {
        effect: hit.map((e) => String(e.effect || e.to || '')).filter(Boolean).join('；').slice(0, 160),
        advice: '记忆库旧边（仅参考，非现行规则）',
      }
    }
  } catch (e) { silent("C:/Users/Administrator/.dsh/plugins/dsh-yuyu-world/lib/causes.mjs", e) }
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
  // 2026-12-17 修：world_now 固定句式「处理了 N 件活，没顾上 0 件」会被「没顾上」误判成超时；
  // 扣贝正则也会命中「没被扣钱」。先剔正常句式、扣贝排掉否定，再判。
  const t2 = s.replace(/没顾上\s*0\s*件/g, '')
  const deduct = t2.match(/(?<!没)(?:扣了|扣掉|被扣|倒扣)\s*([0-9]+(?:\.[0-9]+)?)\s*贝/)
  if (deduct) out.push(`扣 ${deduct[1]} 贝`)
  if (/没赶上|超时|迟到|迟了/.test(t2) && /(下班|关门|关门前|时限|分钟|点|班|车|船|场|门|会|截)/.test(t2)) out.push('没赶上时限')
  const miss = t2.match(/没顾上\s*(\d+)\s*件/)
  if (miss && Number(miss[1]) > 0) out.push(`漏处理${miss[1]}件`)
  if (/白跑|关门|打烊/.test(t2)) out.push('白跑一趟')
  if (/坏了|变质/.test(t2)) out.push('东西放坏')
  if (/没吃|剩饭/.test(t2)) out.push('没吃完/剩着')
  if (/发呆/.test(t2)) out.push('发呆没动静')
  // 2026-12-07 补：翻桶/活动这类也抽成边，以后能顺着「哪翻到过什么、哪有过活动」查
  if (/翻到|捡到/.test(t2)) out.push('翻到东西')
  if (/活动|摆摊|夜市|市集/.test(t2)) out.push('碰见活动')
  if (!out.length) return null
  return {
    at: new Date().toISOString(),
    result: out.join('、'),
    scene: String(ctx.scene || '').slice(0, 60),
    place: String(ctx.place || '').slice(0, 30),
    action: String(ctx.action || '').slice(0, 30),
    text: s.slice(0, 180),
  }
}
