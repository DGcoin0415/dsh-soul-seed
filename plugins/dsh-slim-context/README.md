# dsh-slim-context

上下文管家（四合一 + 闲置/事件归档）。`index.js` 只做装配，业务都在 `lib/`：

| 模块 | 文件 | 管什么 |
|---|---|---|
| 测量 | `lib/meter.mjs` | 真实占用百分比：tokenMeter → sessionProjections → 本轮 usage → 会话记录 → 会话文件（zstd），带缓存 |
| 兜底裁剪 | `lib/trim.mjs`（+ `lib/plan.mjs`、`lib/archive.mjs`） | 真实占用 70% 才动手，一次压最老的工具输出到估算 45% 左右；迟滞：低于 45% 不再压、涨回 70% 才再压；永不删真人对话/注入块 |
| 闲置/事件归档 | `lib/idle.mjs` | 三条触发：任务.md 某条办完、主人明说办完且本轮动过工具、闲置 20 分钟。只归档最近 2 轮真人对话以外的更老整段；原文进 jsonl、原位留索引占位；同一段只归档一次（水位线） |
| 工具批次归档 | `lib/idle.mjs` | 一个真人轮里跑完的工具调用 ≥8 次（或工具输出 ≥3 万字）时，把较老的那段成对归档，保留最近 3 对「tool-call + 结果」；长任务只问一轮也能归档 |
| 稳定前缀模板 | `lib/prefix.mjs` | 开头连续 system + 每轮注入块算「模板段」，压缩只动模板之后的对话区；占位文案确定性（无日期/随机 id），同一段内容压两次字节一致 |
| 交接 | `lib/handoff.mjs` | 每次压缩/归档真的落了 surface 替换后写一次 `shared/交接.md`；照接续写法，本地拼装，不调模型 |
| 首轮 | `lib/boot.mjs` | 新会话第一轮注入「没完的活」：任务.md 的进行中/待办 + 接续.md 兜底，最多 6 行 |
| 告警 | `lib/alarm.mjs` | 代码保留；默认 `enableAlarm: false`，就算打开也默认只写日志不推送 |

`lib/surface.mjs` 是 trim / idle 共用的「把 surface 摊成消息 + seq」。

所有开关和阈值都在 **`cordis.patch.yml` 一处**。每个 `enableXxx` 都能单独改 `false`。
闲置归档跟 trim 共用同一个 `agent/pre-step`（trim 关掉时它才自己挂一个，不会重复注册）。

## 默认参数（节选，完整见 cordis.patch.yml）

| 配置 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `enableTrim` / `enableMeter` / `enableHandoff` / `enableBoot` / `enableIdleArchive` | 全 `true` | 各模块开关 |
| `enableAlarm` | `false` | 告警默认停 |
| `mode` | `emergency` | 只在接近窗口上限时兜底 |
| `pressureStartPct` / `pressureTargetPct` | `70` / `45` | 起裁线 / 一次压到的目标（一次砍 25 点） |
| `digestChars` | `200` | 被压的工具输出留前多少字 |
| `idleArchiveMinutes` | `20` | 闲置兜底分钟数；`0` = 闲置这条关 |
| `idleKeepTurns` | `2` | 保留最近几轮真人对话（当前轮永远留） |
| `idleOnTaskDone` / `idleOnDoneWords` | `true` / `true` | 事件结束两条触发 |
| `idleDoneWords` | 好了/搞定了/办完了/完事了/结束了/就这么定了 | 结束语关键词（问句不算） |
| `enableToolBatchArchive` | `true` | 工具批次归档总开关 |
| `toolBatchMinCalls` / `toolBatchMinChars` | `8` / `30000` | 当前轮跑完几次工具调用 / 工具输出累计多少字就动手 |
| `toolBatchKeep` | `3` | 最近几对「tool-call + 结果」完整保留 |
| `stablePrefixTemplate` | `true` | 稳定前缀模板：压缩只动模板之后的对话区，占位确定性 |
| `prefixTemplateMaxChars` | `12000` | 模板最多算多少字符，超了只取前段 |
| `keepLastTool` / `keepCurrentUser` | `true` / `true` | 最近工具对 / 当前轮永不裁 |
| `bootMaxLines` / `bootLineChars` | `6` / `90` | 首轮清单最多 6 行、每行 90 字 |

## 文件写在哪

- 裁剪/归档原文：`<archiveDir>/dropped-YYYYMMDD.jsonl`（默认 `~/.dsh/slim-context`），一条不丢；同目录 `slim-context.log`。
- 交接：`<workspace>/shared/交接.md`（整份重写）；日志 `<workspace>/state/handoff.log`。
- 闲置/事件归档状态：`<workspace>/state/idle-archive.json`（每会话 `{lastActivityMs, archived, watermarkSeq, doneUserSeq}` + 任务.md 快照）。
- 首轮已注入标记：`<workspace>/state/boot-brief-seen.json`（7 天过期）。
- 告警状态/日志/历史：`<workspace>/state/ctx-alert.json` / `.log`、`shared/历史/<当月>.md`（默认不写）。

## 测试

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& "F:\dafeiyu\DeepSeek Harness.exe" C:\Users\Administrator\.dsh\plugins\dsh-slim-context\selftest.mjs
& "F:\dafeiyu\DeepSeek Harness.exe" C:\Users\Administrator\.dsh\plugins\dsh-slim-context\bench.mjs
```

- `selftest.mjs`：249 项断言（纯函数 + 装配 + 闲置归档落盘 + 工具批次规划 + 前缀模板），全程临时目录。
- `bench.mjs`：134 项断言，假会话走真 `agent/pre-step`，场景 A/B/C/H/I/J/K/L/M/N/O/P/Q/R/S/T/U/V/D。

## 已知风险

- 裁剪/归档是**持久 surface 变化**：被归档的段落不会自己回来，原文只在 jsonl 和会话日志里。
- 归档粒度：整轮按真人轮；一个真人轮里的长工具链由「工具批次」补（≥8 次或 ≥3 万字才动，保留最近 3 对）。
- 模板段只覆盖 messages 里的 system/注入块；**工具定义（tools schema）不在 messages 里**，靠「模板永远在最前、压缩不插队」保证顺序，工具列表本身变了（增删工具）仍会让缓存前缀失效。
- 任务.md 判定靠小节（进行中/待办 → 已完成）和 `[x]` 标记；同一条文字被改写会被当成新条目，不会触发「办完」。
- 结束语是关键词匹配；「好了没 / 搞定了吗」已排除，但变体（「搞完啦」「完事」）不在默认列表里，可配 `idleDoneWords`。
- 闲置时间来源：显式时间戳 → 当前轮之前最后一条事件时间 → 上次 pre-step → 会话文件 mtime；DSH 重启后第一次开口可能判断不出闲置，要等下一段。
- 状态文件按会话记，最多留 80 个会话（`idleMaxSessions`）。
- 改 `cordis.patch.yml` 需要重载 profile / 重启 DSH 才生效。
