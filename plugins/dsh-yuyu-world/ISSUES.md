# 鱼世界插件 · 问题与修法（2026-12-04 读码整理）

> 来源：把 `index.js`、`lib/act.mjs`、`lib/decide.mjs`、`lib/wake-tick.mjs`、`lib/wake-config.mjs`、`lib/wake-policy.mjs`、`lib/wake-api.mjs` 和 `lib/` 下 30 个模块逐个读完，按「同一病灶」归类。
> 行号以 2026-12-04 09:xx 的代码为准；改完记得同步行号或删掉旧行号。
> 判定依据：A=亲自读代码确认；B=子代理读码报告（未逐行复核），修前先复核。

---

## 2026-12-04 修了什么（此节按时间追加，行号已变）

**已修（自测全过：主 21/21、模块 36/0、唤醒 33/0、天数 15/0、地点 28/28、计划 47/47、接线 3/3）**
- ✅ P0-1 `wake-config.mjs`：`normalizeWakeFile` 先 `...src` 透传，字段不再被读丢；news 截断 20→30 跟 wake-tick 对齐。
- ✅ P0-2 `wake-tick.mjs`：`const busy = doingBusy(...)` 提到 homeChores 之前，决策执行段不再被 TDZ 整段吞掉。
- ✅ P0-3 `index.js`：新增 `rateLimitedUntil` + `noteRateLimit()`；撞 E_RATE 记「限速到几点」，到期前所有调用快速失败，不再 45 秒硬重试。
- ✅ P1-1 `wake-policy.mjs`：指纹 = kind + 日期 + 说话者 + 正文（数字归一化），同一句重复推只算一条；对应自测用例已改成新语义。
- ✅ P1-2 `index.js` 穿衣巡检：同一条建议 2 小时内不重推（`lastClothesNewsAt`/`lastClothesAdvice`），不再靠「news 里有没有旧条目」。
- ✅ P1-3 闹钟：只删命中的那个 `at`，不再按日期全删。
- ✅ P1-4 autojob：去掉 `lastAutoChargeAt` 计时，只看 `lastAutoJobAt`。
- ✅ P1-5 `wake.news` 进函数就保证是数组。
- ✅ P1-6 紧急唤醒：只删真念出去的 3 条（`urgentSent`）。
- ✅ P1-9 衣柜同步：改用 `readWake()` 的局部变量，不再用 tick 里不存在的 `wake`。
- ✅ P1-10 health 读 `wake.config.enabled`。
- ✅ P1-11 每日自检：`YUYU_DIR` 改成本地算的 `yuyuDir`。
- ✅ P1-15 摆摊判重：`st.stallDate === date`。
- ✅ P1-17 斗地主找桌用解析出的 `acts.queue.id`。
- ✅ P1-18 复盘收入加 `scrap`。
- ✅ P1-19 天气预报：两边统一换算北京日再比。
- ✅ P1-20 轨道：过滤 `enabled === false`，`place:''` 的 work/delivery/fish 能进轨道。
- ✅ P1-21/22 「在家」正则加边界，`湾里人家` 不再算家。
- ✅ P1-23 `home-life.mjs` 去重改按 `done` 正文，不再「含自主执行就吞」。
- ✅ P1-25 自动卖鱼加 in-flight 锁。
- ✅ P2-1 穿衣巡检：在家直接换（`pickOutfit` + `world_update`），外面只提醒。

**没修（留着，需要定方案或等样本）**
- ✅ P1-7 游标：这批事件超过队列上限（30）时先不推游标，下一轮重拉同一段。
- ✅ P1-8 紧急通道：照叫，但**不再给 `dayCount` 加一**（2026-12-04 master 定方案②）——日上限只算普通唤醒，限时活没办会扣钱，不能因额度到顶不叫，也不能让额度被紧急事件顶穿。
- ✅ P1-12 例行失败重试：次数写进 `wake.routineRetries` 落盘，最多 2 次，成功一次就清。
- ✅ P1-13/14 记账：`ledger.mjs` 统一写 `im/state/ledger.jsonl`（收支同一本账），`index.js` 删掉重复那份；place 只认 `args.place`，不再退回动作 id。
- ❌ P1-16 摆摊：查说明书 `stall` 确认**不是 bug**——租摊时自动按参考价把带着的东西摆上，买主自己来买，没有单独的「卖货」动作。
- ✅ P1-24 点赞：查说明书 `feed` 确认参数是 `world_feed { action:'like', post:<编号> }`；现在从列表取编号逐条试，跳过自己的。
- ✅ P2 携带快满：在家、手上没在做别的时，自动 `world_do leave-<废品id>` 存柜。
- P2 其余：饭点外卖（auto-job 接单循环已覆盖，提醒是兜底）、身体提醒（decide 的 eat/med 已覆盖）、每日自检（设计只出意见）、斗地主出牌/驾校考试（要模型判断，不自动打）、驾校报名 880 / 加练补考（要 master 点头或等样本）、股票预演/收盘与行程表（设计只推数据）、causes（`index.js:520` 已在写 `causes.jsonl` + 联想边库）。
- 注：**菜地不是只提醒**——人到了北坡菜园，`lib/places.mjs:222-242` 会按 world_now 的菜地状态浇水/除草/捉虫/收菜；不在菜园时那句「去北坡菜园浇水」才是提醒（`wake-tick.mjs:695`）。这段以前被 `busy` TDZ 卡着，P0-2 修好才会动。


---

## 2026-12-04 第三批：决策条件（master 定「距离/营业时间/体力/物价都要算」）

- ✅ `lib/decide.mjs` `parsePlaces`：解析「营业到 HH:MM」和「全天开放」→ `closeMin` / `allDay`（过零点折算成 24:30 这类）。
- ✅ 新增「关门前赶不到」：`现在 + 路程 + 办事 15 分钟 > 关门时间` → 出 `closed` 提示，让换近的或明天。
- ✅ 新增「接不了一整班」：能赶上但关门时不够 60 分钟 → `shift-short` 提示。**教训来自 12-01 归档**：10:17 去北坡包子铺接 60 分钟的班，店 10:30 关门，游戏回 `[E_RULE] 一班做完前就关门了`。
- ✅ 体力分档：有点累最多跑 30 分钟、累 20、很累 10（原来一刀切 20）。
- ✅ 一趟估时：`去 + 回 + 办事 15 分钟`，跟离睡觉剩的时间比；`tight` 文案带上估时。
- ✅ 物价粗线（按「留够三天饭钱」改）：一天吃喝按 35 贝估，三天线 105 贝；低于 105 出 `save`，低于 35 → urgent 2。
- ✅ 新增 `selftest-decide.mjs`：11 例（营业时间解析、赶不到、班次不够、体力分档、估时、钱包线）。
- 说明：**叫醒额度不在 decide 里判**——它在 `wake-tick` 的 `dayMax/urgentGapMin`；decide 只管「该干什么」。
- 还没接：真实菜价（`state/shop-items.json` 里只有买过的货架价，没接到决策）；天气/电量本来就有。



## P0 · 今天的根因（先修这三条）

### P0-1 wake.json 白名单丢字段（A，`lib/wake-config.mjs:77-97`）
- 现象：`normalizeWakeFile` 只返回 13 个固定字段，没有透传。每次 `readWake()` 把别的字段丢掉，下一次 `saveWake()` 把丢过的版本落盘。
- 丢的字段与后果：
  - `lastClothesCheckAt` → 穿衣巡检 1 小时限流永远读到 0，**每 60 秒跑一次**（注释说每小时）。
  - `alarms` → 回执闹钟整体失效，还会把磁盘上已有闹钟抹掉。
  - `lastNowText` → 钓鱼巡检永远判「不在钓鱼」直接跳过（`index.js:637`）。
  - `fishCount` / `deliveryCount` / `deliveryDone` / `lastOrderTipAt` → 钓鱼、外卖计数清零，饭点提醒每轮都推。
  - `chargeHomeAt` → 「充到 30% 回家」永远不触发（`wake-tick.mjs:268-279`）。
  - `lastBoardAt` / `resumeCheckAt` / `lastActionAt` → 各自限流失效。
- 修法：`normalizeWakeFile` 里先 `...src` 透传，再对已知字段做校验/纠正；白名单只用于校验，不用于裁剪。

### P0-2 `busy` 在声明前使用，整段决策执行死掉（A，`lib/wake-tick.mjs:465`、`:470`，声明在 `:506`）
- 现象：`homeChores({ busy, ... })` 和 `if (!busy && ...)` 在 `const busy = doingBusy(...)` 之前。TDZ 报错：465 被内层 catch 吞，470 落到 `:636` 的大空 catch。
- 后果：`:470-635` 整段不执行——决策、吃药/做饭/买装备/冰箱/应人、洗衣洗澡换衣、地点杂项、驾校、生活服务、斗地主、股票、找单循环、一趟多站；`lastDecideAt` 永不更新 → 每 45 秒 tick 重进，每次都白调一次 `world_now` + SDK。
- 修法：把 `const busy = doingBusy(wake, now)` 提到 460 之前；顺手把 `:183` 的大 try 拆成小段，catch 必须写日志。

### P0-3 `E_RATE` / 429 没有处理（A，全插件无命中）
- 现象：`callMcpTool` 只对 `session|expire|invalid|not found` 重试一次（`index.js:347`）；`wake-tick.mjs:82-85` 拉通知失败只「下轮再试」，45 秒后又打。
- 后果：一旦被限速（08:50-09:11 实测），插件每 45 秒/5 分钟硬重试，越重试解除越晚，例行成片失败。
- 修法：全局记一个「限速到几点」，命中 `E_RATE` 就把该时间写进 wake 状态（`rateLimitedUntil`），所有调用前先看；到期自动恢复。

---

## P1 · 真 bug（按影响排）

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| 1 | `lib/wake-policy.mjs:4` | 指纹 = kind + 分钟刻度 + 说话者，**不含正文**；同一件事不同分钟推一次就算一条新的，额度被重复烧 | 指纹加正文 hash（去掉数字/时间），窗口 30 分钟 |
| 2 | `index.js:847` | 穿衣巡检查「news 里有没有旧『穿衣巡检』」；额度用完 news 不清，旧条目卡着 → 永远不再推 | 改成按「体感状态 + 冷却时间」判重，并给 news 加过期（30 分钟） |
| 3 | `lib/wake-tick.mjs:879` | 闹钟只按日期过滤，一个响、当天剩下全删 | 按 `atDue.at` 精确删命中那条 |
| 4 | `lib/wake-tick.mjs:813` | autojob 用 `lastAutoChargeAt` 计时，刚充过电 10 分钟内 autojob 永不触发 | 改成只看 `lastAutoJobAt` |
| 5 | `lib/wake-tick.mjs:803/807/840` | 先 `.some/.push` 后判数组；`news` 为 undefined 时 TypeError 且不在大 try 内 | 进函数先 `wake.news = Array.isArray(...) ? ... : []` |
| 6 | `lib/wake-tick.mjs:725-742` | 紧急唤醒把 5 条 urgent 全从 news 删掉，只念 3 条（`WAKE_NEWS_MAX`）→ 前 2 条永久丢 | 只删念出去的；或分批 |
| 7 | `lib/wake-tick.mjs:100` | 游标在叫醒前推进；批量超 30 条时 `capNews` 截掉最早的，那部分服务端/本地都没了 | 投递成功后再推进游标（文件头注释本来就写着这规矩，代码没照做） |
| 8 | `lib/wake-tick.mjs:744` | 紧急通道在 dayMax 检查之前 → 日上限可被突破 | 明确要不要允许；允许就写注释，不允许就挪顺序 |
| 9 | `index.js:918` | 衣柜同步用了 tick 作用域里没有的 `wake`（824 的 `let wake` 属于 `clothesCheckTick`）→ 按代码会 ReferenceError；**日志里没搜到「衣柜同步失败」，读码发现、日志未印证** | 在 tick 里先 `const wake = readWake()` |
| 10 | `index.js:1695` | health 读 `wake.enabled`，实际在 `wake.config.enabled` → 自检永远说唤醒关着 | 改读 `wake.config.enabled` |
| 11 | `lib/wake-tick.mjs:647/665` | `YUYU_DIR` 未定义（只在 `index.js:68`），每日自检永远生成不了；先存了 `lastReviewDay`，一天只试一次 | 从参数注入 `yuyuDir` |
| 12 | `index.js:729-740` | 失败例行 5 分钟无限重试；`__retried` 只挂内存对象、每 tick 重读配置就丢 | 重试次数写进 routine 落盘，封顶 2 次 |
| 13 | `index.js:274/473` | 收支记两份：`lib/ledger.mjs` 写 `income.jsonl/expenses.jsonl`，又写 `state/ledger.jsonl`，正则还不一样 | 只保留一处，另一处改成读 |
| 14 | `index.js:273` | 记账 place 取 `args.place || args.id`，多数是 `buy-xxx`/`task-N`，地点记成动作 id | 从 `world_now` 里取店名 |
| 15 | `lib/fun.mjs:234` | 摆摊判重查 `st.date`，写的是 `stallDate` → 判重永远不成立，重复租摊扣 10 贝 | 统一字段名 |
| 16 | `lib/fun.mjs` 摆摊分支 | 只租不卖：全部分支只发 `stall-`，没有任何卖货动作 | 补卖货动作或明确「摆摊=租位+挂货」 |
| 17 | `lib/cards.mjs:135` | 硬编 `{id:'queue'}`，而 `acts.queue` 是按 id/标签匹配来的，匹配到别的 id 时发的还是字面 `queue` | 用 `acts.queue` 解析出的 id |
| 18 | `lib/days.mjs:439` | 复盘只认 `work|delivery|sale`，`scrap.mjs:94` 记的是 `scrap` → 卖废品收入不计入复盘 | 加上 `scrap` |
| 19 | `lib/weather.mjs:48-51` | 北京日期比 `forecast.at` 的 UTC 日期，晚上存的预报次日判旧差 8 小时 | 统一按 UTC 或都转北京 |
| 20 | `lib/track-blocks.mjs:94` | 过滤 `b.place` 为真，而 `work/delivery/fish` 的 `place:''` → 这三站永远拼不进轨道 | 改成只过滤显式 `enabled:false` |
| 21 | `lib/guard.mjs:9` | 判断「在家」的 `家` 无边界，「你在：湾里人家」也算在家 → 22 点后在那吃饭被拦出门 | 用 `/你在：家(?![·\w])/` 之类 |
| 22 | `lib/places.mjs:70` | `/你在：家|你在：家 ·/` 前半段无边界 | 同上 |
| 23 | `lib/home-life.mjs:80/97/114` | 用「news 含『自主执行』」判重，而所有推送都以它开头 → 一天只第一条能进 | 按事件类型/指纹判重 |
| 24 | `lib/places.mjs:98-121` | 点赞 `world_feed` 参数没通，失败只记日志（等于只提醒） | 等真实回执样本再改 |
| 25 | `index.js:413` | 自动卖鱼看回执含「钓到/空竿」就 `setImmediate` 再跑 `autoSellStep`；卖鱼回执若含同样字样会自触发（没核到锁） | 加 in-flight 锁 |

---

## P2 · 只提醒、不执行（代码里确认无任何 world_* 调用）

| 提醒 | 位置 | 说明 |
|---|---|---|
| 穿衣巡检 | `index.js:841-853` | 只塞 news；唯一自动换衣是出门前 `dressForOutside`（`index.js:308-324`） |
| 饭点外卖检查 | `lib/wake-tick.mjs:145-156` | 只推「附近接单点都跑一遍」，不 go/不接 |
| 菜地检查 | `lib/wake-tick.mjs:680-693` | 只推「去菜园浇水」 |
| 携带快满 | `lib/wake-tick.mjs:798-806` | 只提示 `leave-` |
| 身体提醒 | `index.js:1186-1201`、`lib/wake-tick.mjs:783-806` | 只推文字 |
| 每日自检 | `lib/wake-tick.mjs:638-672` | 只出意见，不自己改 |
| 斗地主出牌 | `lib/cards.mjs:85-94` | 注释「不自动打」 |
| 驾校报名/补考/加练 | `lib/school.mjs:141-172` | 只推 news |
| 股票预演/收盘 | `lib/stock.mjs:151-174` | 只推数据 |
| 行程表 | `lib/days.mjs:404` | 只写 md/塞 news |
| 因果边 | `lib/causes.mjs:60-65` | 只 return，没人写盘（与文件头注释矛盾） |

decide 产出 22 种 kind，act 只实现 13 种；`errand/save/tight/nearby/plan/work/fish/charge/sleep/idle/delivery` 这些 kind **没有执行者**，只会进 news。且 `wake-tick:508/561` 只执行 `list[0]`，排第一的没执行器这轮就空转。

---

## P3 · 重复实现（会重复扣钱/互相抵消）

- 穿衣摘戴两套：`act.mjs:404-449` 与 `506-551`，同一轮先摘后戴会抵消。
- `world_friends` 两处拉：`wake-tick:169`（30 分钟限一次）、`act.mjs:323`（无限速）。
- 卖鱼三条路：`wake-tick:308/316` + `fishing.autoSell`。
- 回家两处、充电两处（见上）。
- 同一 tick 反复拉 `world_now`：`wake-tick:190/202/270/285/300/365/389/460`，最多 8 次/轮。

---

## 修法顺序建议

1. P0-1（透传）→ P0-2（busy 提前）→ P0-3（限速退避）：三条修完，今天这种循环断掉。
2. P1-1/2/3（指纹、穿衣去重、闹钟清理）：防下次再烧额度。
3. P1-9/10/11（衣柜、health、自检目录）：小改，顺手。
4. P2 逐条接执行器（穿衣、饭点、菜地优先）。
5. P3 去重合并。

改完必须：`node --check` 全部通过 + selftest；行号会变，改完回来更新本文件。


## 2026-12-04 全量审计（master 要求：完整看、找冲突、找优化）

- 查法：index.js 1921 行 + lib 30 模块语法扫、跨模块导出查重、world_now/world_say/world_friends/world_feed 调用点核对、8 个自测全跑。
- 冲突 1 个（已修）：参数校验会拦掉 wake-tick.mjs:178 的 world_friends {}（不带 action）→ 缺省补 action:'list'。
- 没重复：规则 41 条 0 重复；无跨模块同名导出；语法 0 失败；自测 21/21、modules 36/0、decide 12/0、days 15/0、places 28、planner 47/47、wake 33/0、wire 3/3。
- 待优化：①world_now 调用点多（index 4 + wake-tick 8）建议 20~30 秒缓存；②空 catch（index 44 / wake-tick 15 / act 10）；③give- 未实现；④index.js 仍 1921 行；⑤超长规则条可再拆。
- 详细版：im/shared/资料/鱼世界插件审计-20261204.md
