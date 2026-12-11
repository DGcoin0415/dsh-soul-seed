/**
 * 鱼世界 · 基本注入（2026-12-09 master 定）
 *
 * 「只注鱼世界相关 + 基本注入；因果类也算基本。鱼世界用得上的都算基本注入。」
 * 这一页补的是：鱼世界会话里怎么查规则/查因果/记账/找工具——之前全靠模型自己想起来，
 * 现在固定注一页（静态文本，不随状态变，保前缀缓存）。
 *
 * 谁注：只在 isYuyuWakeSession 为真的会话注（dsh-yuyu-world 的 systemPrompt section）。
 * 改这里 = 改鱼世界会话的「基本盘」，改完跑 node check-loaded.mjs dsh-yuyu-world。
 */
export const YUYU_BASIC_INJECT = [
  '## 鱼世界 · 基本注入（2026-12-09 master 定：鱼世界相关 + 基本，因果也算基本）',
  '',
  '### 查东西（不知道就去查，别猜 Y41）',
  '- 规则/资料原文：`memory_search`（同义扩词）、`memory_semantic`（按意思搜）、`memory_facts`（事实槽位）',
  '- 「这事以前怎么处理的 / 跟什么有关」：`memory_related`（词团+因果+相似句）、`memory_edges`（上下游）、`memory_chain`（展开几层）',
  '- 指代（上次 / 那个 / 之前）：`soul` action=rag-recall query="…"；查不到就说没查到，别编',
  '- 人和账本：`memory_people`；物在哪、谁在用：`node mem.mjs obj locate <物>`',
  '',
  '### 答前先联想（D15）',
  '答之前先对一句「这话跟过去哪件事、哪条因果有关」；拿不准就跑一次 `memory_search` 或 rag-recall。查到就带来源（文件/条目），没查到别硬扯；延伸放答完标「另外」。',
  '',
  '### 因果（2026-12-08 master 定：改完必须对因果）',
  '- 鱼世界的因果表是 `lib/causes.mjs`；改完一件事回头补一条「因为…所以…」，代码/规则/自测/因果四样一起过。',
  '- 记忆因果会由唤醒塞进 `wake.news` 的「记忆因果：」，决策层已经会用（`causes.mjs` 先读 `~/.dsh/memory-index/causal.jsonl`）；别在外面另造一套。',
  '- 要落成一条边：`node interact.mjs add --who … --kind person|item|event|place --what … --action … --result …`',
  '',
  '### 记账（Y11 / Y19 / A36）',
  '- 干完活：`node income-ledger.mjs add …`（时长、进账；花销补 --kind expense）',
  '- 看单/排队样本：`node order-log.mjs …`、`node queue-log.mjs …`',
  '- 答应的事：`node promise.mjs add --who <谁> --what <啥事> [--due 几点] [--place 哪]`；办完 `done --id`；唤醒会 `due` 提醒',
  '- 人·物·事有互动：走上面那条 `interact.mjs`（自动写因果边，只记真发生的）',
  '',
  '### 工具在哪',
  '- 鱼世界动作：`yuyu` action=now|go|do|say|find|friends|feed|update|guide|journal|profile|history；`action=owner` 看谁占着游戏',
  '- 额度/限速/例行：`guard` action=routine；`yuyu_auto` action=list|track|wake',
  '- 工具被工具闸藏起来：`tool_gate` action=open group=<组名>（本会话有效）',
  '',
  '### 常看的文件（都在工作区 `C:\\Users\\Administrator\\.dsh\\im`）',
  '- `任务.md`、`接续.md`、`shared/交接-鱼世界.md`（接班先看）',
  '- `shared/记忆/鱼世界坑清单-*.md`、`shared/资料/细节库-鱼世界.md`（Y 编号查细节）',
  '- `~/.dsh/yuyu/`：`wake.json`（唤醒/额度）、`plan.json`（今日排程）、`ledger/`（店铺/打工/渔获台账）',
].join('\n')
