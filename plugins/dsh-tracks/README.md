# dsh-tracks

把工作区 `shared/资料/运维.md` 的「固定轨道」小节接成 `track` 工具：能读、能加、能查、能记一次运行。

## 工具

工具名叫 `track`，参数 `action`：

| action | 必填 | 说明 |
| --- | --- | --- |
| `list` | — | 按文件顺序列出全部轨道（名 + 一句话 + 行号） |
| `show` | `name` | 打印该条完整内容（含「退回」那段） |
| `search` | `query` | 在轨道名与正文里做子串 / 空格分词搜索 |
| `add` | `name`、`steps` | 往小节末尾追加 `- <name>（YYYY-MM-DD 补，<来源>）：<steps>｜退回：<fallback>`；同名已存在返回「已存在」，不重复加 |
| `log` | `name`、`result` | 往运行记录追加一行 `- YYYY-MM-DD HH:mm｜<name>｜<result>｜<note>`；`result` 只能是 成功 / 失败 / 部分 |

所有 action 返回 `{ok, ...}` JSON；给模型看的 `text` 一条一行。

## 路径

优先环境变量，其次工作区推：

- 轨道文件：`DSH_TRACK_FILE` → 配置 `trackFile` → `<workspace>/shared/资料/运维.md`
- 运行记录：`DSH_TRACK_LOG_FILE` → 配置 `logFile` → `<workspace>/shared/轨道运行.md`
- 工作区：`DSH_WORKSPACE` → `~/.dsh/im`
- 配置：`<workspace>/.dsh-tracks-config.json`（文件不存在就用缺省值，`DEFAULTS` 里有全量）

## 每轮注入硬约束

走插件 `apply(ctx)` 里的 `ctx.inject(['systemPrompt'])` → `systemPrompt.section`（同 `dsh-speak` 的做法）：每轮读轨道文件 `## 硬约束` 到下一个 `## ` 之间的小节，只取「- 」开头的行，连标题一起拼到系统提示里（5 秒缓存）。

- 配置缺省：`injectHardRules: true`、`hardRulesTitle: '## 硬约束（每轮必看）'`、`maxChars: 900`；整段（含标题）超出 `maxChars` 截断并在末尾加 `…`。
- 轨道文件沿用 `DSH_TRACK_FILE` → 配置 `trackFile` → 工作区 `shared/资料/运维.md`。
- 读不到 / 小节为空 / 没有「- 」行：静默跳过，只记 `state/dsh-tracks.log`，不注入空标题、不抛。

## 兜底

- 主流程全包 `try/catch`：出错只记 `<workspace>/state/dsh-tracks.log`，返回 `{ok:false}`，不把宿主搞崩。
- 写文件走「临时文件 + rename」原子写；`log` 追加失败只记日志、不抛。
- 导出 `health()`（同 `selfCheck`）：轨道条数、文件是否存在、最近一次 log 时间、硬约束注入状态（开关 / 上次行数 / 最后读取时间）。
- 加载时自动跑一次自检。

## 自测

```powershell
& 'C:\Program Files\nodejs\node.exe' selftest.mjs
```

在系统临时目录造一个假的 `运维.md`，覆盖 list / show / search / add（含重名）/ log / health / 硬约束抽取（含截断、缺文件不注入）/ run 分发，跑完删临时目录，不碰真实 `shared/`。

## 生效

插件加载时生效；改完插件文件要重启 DSH（走 `fanshen.ps1` 翻身）才加载新代码。
