# 合并功能对照清单（2026-11-28）

来源：`dsh-ctx-alert` + `dsh-boot-brief` + `@local/dsh-compact-self` + `dsh-slim-context`（原裁剪）
目标：`C:\Users\Administrator\.dsh\plugins\dsh-slim-context`（index.js 只装配，业务在 lib/）
自测：`selftest.mjs`，**148 通过 / 0 失败**（每项下面的「验」都对应自测里的编号/断言）。

## 一、dsh-ctx-alert（真实占用告警）

- [x] 真实占用测量，5 级取值优先（tokenMeter → projections → 本轮 usage → 会话事件 → 会话文件 zstd）
      → 现在 `lib/meter.mjs`；验：自测第 5 节（tokenMeter 50% / projections 10% / usage 25% / 75% / 窗口 1000 / 无数据 null / zstd 多帧）。
- [x] 数压缩轮次：一次回落 ≥15 点算压缩一轮
      → `lib/alarm.mjs` `stepRound`；验：第 9 节「回落 16 点算一轮」「回落 10 点不算」。
- [x] 倒数第二轮（第 0 轮）到 70% 告警
      → `lib/alarm.mjs` `thresholdForRound` / `decide`；验：第 9 节「第 0 轮阈值 70」「71% 报倒数第二轮」。
- [x] 最后一轮（已压过）到 60% 告警
      → `lib/alarm.mjs`；验：第 9 节「第 1 轮阈值 60」「60.2% 报最后一轮」、第 11 节「65% 报最后一轮」。
- [x] 绝对线 72%（不看轮次）
      → `lib/alarm.mjs` `decide`；验：第 9 节「绝对线优先（73%）」、第 10 节「73% 绝对线告警」。
- [x] 同一轮同一阈值只提醒一次
      → `lib/alarm.mjs` 去重键 + 状态文件；验：第 10 节「同一档第二次不重复告警」、第 11 节「同轮同档不重复推」。
- [x] 每分钟兜底检查空闲会话
      → `lib/alarm.mjs` `installAlarm` 的 `ctx.effect` 定时器（`alarmTick`）；代码路径保留，自测不启真实 timer。
- [x] 开机先量一遍老会话
      → `lib/alarm.mjs` `installAlarm` 的 `ctx.inject(['sessions'])` + `seedFromHistory`；验：第 11 节「按会话文件补量后到第 1 轮」。
- [x] 告警推回发起会话；推不出去丢收件箱
      → `lib/alarm.mjs` `pushAlert` / `writeInbox`；验：第 11 节「推送一次/投到 pushSession/收件箱 source=slim-context」；装配层用注入的 push 验证调用。
- [x] 落状态 / 日志 / 历史
      → `lib/alarm.mjs`（沿用 `state/ctx-alert.json`、`state/ctx-alert.log`、`shared/历史/<当月>.md`）；验：第 10 节状态、历史、alerts。
- [x] 到 70% 顺手写交接一行
      → 合并进 `lib/handoff.mjs` 的统一写入口：跨档整份重写时文件头写「触发：上下文跨过 N% 档」，不再有第二个写手；验：第 7 节「触发说明/一个文件只有一份标题」。
- [x] 配置项从 `.ctx-alert-config.json` 收进 `cordis.patch.yml`
      → 所有 `alarm*` 键；旧 JSON 不再读取（原文件留在工作区，未删）。

## 二、dsh-boot-brief（新会话首轮注入）

- [x] 从 `任务.md` 的「进行中」「待办」取条目
      → `lib/boot.mjs` `fromTasks`；验：第 8 节「有进行中/有待办/不包含做完的」。
- [x] 任务账空时从 `shared/接续.md` 取最近几条兜底
      → `lib/boot.mjs` `fromContinuity`；验：第 8 节「任务空时用接续兜底」。
- [x] 最多 6 行、每行 90 字
      → `bootMaxLines` / `bootLineChars`；验：第 8 节「最多 6 行」「每行 ≤ 90 字」。
- [x] 只在同一会话第一轮注入一次，之后不再出现
      → `lib/boot.mjs` seen 状态 + 1 分钟缓存；验：第 8 节「同一会话第二次不再注入」「新会话还能注入」。
- [x] 两处都空时写「现在没有挂着的活」
      → 验：第 8 节「都空时写没有挂着的活」。
- [x] seen 状态保留 7 天、过期自动清
      → 验：第 8 节「7 天前的 seen 过期后重新注入」。
- [x] 宿主没有 systemPrompt 时安静退出
      → `installBoot` try/catch；装配第 13 节关首轮验证不注册 section。

## 三、@local/dsh-compact-self（60% 起每 5% 重写交接）

- [x] 到 60% 起才写
      → `handoffStartPct: 60`；验：第 6 节 59% 不到起始线、第 7 节 59% 不写。
- [x] 每涨 5% 一档（60/65/70/75…）
      → `bucketFor`；验：第 6 节 60/64.9/65/75.2/100。
- [x] 跨档整份重写 `shared/交接.md`（接续 + 现在 + 继承）
      → `lib/handoff.mjs` `buildHandoffText` / `atomicWrite`；验：第 7 节标题、会话 id、档位、接续、现在、继承段。
- [x] 不调模型、不花 token
      → 纯本地读文件/拼字符串/写文件；整个 selftest 离线跑通。
- [x] 同一会话同一档只写一次（旧版只在内存记，重启会重写）
      → `state/handoff-buckets.json` 持久化；验：第 7 节「重启后同档不重写（状态持久化）」。
- [x] 原子写，失败不抛
      → tmp + rename；验：第 7 节「没留下 tmp 文件」。
- [x] 兼容旧 `ratio` / `step` 配置写法
      → `resolveConfig` 映射到 `handoffStartPct` / `handoffStepPct`。

## 四、dsh-slim-context 原裁剪（不能退化）

- [x] 留 system 提示 + 每轮注入块
      → `lib/trim.mjs` + `lib/plan.mjs`；验：第 1/2 节归类、system 保留、关 keepSystem 才裁。
- [x] 最近 8 轮完整对话（不是 6、不是 10 条）
      → `recentTurns: 8`；验：第 2 节。
- [x] 2 万字上限，哪个先到按哪个砍（整轮砍，不砍当前轮/工具对）
      → `maxChars: 20000`；验：第 2 节。
- [x] 最近一次工具调用 + 结果成对保留
      → `keepLastTool`；验：第 2 节工具对、第 3 节最近工具没被裁。
- [x] 当前这轮 user 到末尾整段保留
      → `keepCurrentUser`；验：第 2 节当前轮保留。
- [x] 索引式占位（条数/角色分布/最早最晚各 20 字/归档文件名）
      → 验：第 3 节。
- [x] 被裁工具输出留一行摘要（工具名 + 前 80 字 + 总字数）
      → `toolDigest`；验：第 3 节。
- [x] 原消息逐条写 jsonl 归档，一条不丢
      → `lib/archive.mjs`；验：第 4 节归档条数/行数/会话 id/原内容/按天文件名。
- [x] 占位节点不会被二次裁
      → 验：第 4 节。
- [x] maxMessages 粗暴版默认关、onlyOnTurnStart 默认开、dryRun 调试口
      → 配置保留；验：第 2 节 maxMessages、第 14 节 pre-step 挂载。
- [x] 裁剪逻辑从 `index.js` 搬到 `lib/trim.mjs`，入口只装配
      → `index.js` 只做 resolveConfig + installXxx；验：第 12-14 节装配。

## 五、装配与开关

- [x] `index.js` 只装配，五个模块各自 `installXxx`
      → 验：第 12 节 modules 四个（trim 关）+ 第 14 节 trim 单独挂载。
- [x] `enableTrim` / `enableMeter` / `enableHandoff` / `enableBoot` / `enableAlarm`
      → `cordis.patch.yml` 一处；验：第 13 节逐个 false。
- [x] 关掉一个不影响别的
      → 验：第 13 节（关交接→告警照常；关告警→交接照常；关测量→两者安静待着；关首轮→不注册 section）。
- [x] 总开关 `enabled: false` 全停
      → 验：第 13 节。
- [x] 所有阈值和文件路径集中在 `cordis.patch.yml`
      → 52 行配置；`resolveConfig` 只补空值默认路径。

## 六、旧插件停用

- [x] `dsh-ctx-alert` → profile 覆盖 `disabled: true`（目录保留）
- [x] `dsh-boot-brief` → profile 覆盖 `disabled: true`（目录保留）
- [x] `@local/dsh-compact-self` → profile 覆盖 `disabled: true`（目录/链接保留）
- [x] `dsh-slim-context` 保持启用，合并后的代码已在 profile 里（19:51 重新加载，日志有「告警模块加载：窗口由 meter 决定」）
