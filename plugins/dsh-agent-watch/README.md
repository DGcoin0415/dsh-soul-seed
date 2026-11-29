# 子代理看护（dsh-agent-watch）

周期检查所有活着的会话派生出来的子代理（含子代理自己再派出的孙代理）：某个子代理连续运行超过 `slowMinutes`（默认 20 分钟）就给父会话提一条醒，让主代理去问进度、判断是不是卡住了。首轮还会把「五条子代理规矩 + 子代理搞不定自己接手 + 验收必须看反馈」一起注入系统提示。

不写死会话 id、也不写死工作区路径：每轮都从 `ctx.agents.list()` 取当前所有活着的 Agent（子代理自己也在列表里），再读各自的 `subagentCatalog`，所以新会话、新工作区、孙代理都自动覆盖。

## 行为

- 每 `intervalMs`（默认 120000 ms = 2 分钟）检查一次，可用配置改。
- 「运行中」看两处真实状态：`ctx.agents.get(id).status === 'running'`，以及子会话的 `subagentTiming.active.since`（当前这一轮 turn 的开始时间）。只出现在子代理目录、状态已 idle / 被杀 / 跑完 / 失败的一律不再提醒。
- 同一次连续运行只提醒一次；子代理重新开一轮后再次超时才会再提醒。
- **插件不自动判卡住、也不自动掐子代理**：`slowMinutes` 只是提醒阈值（默认 20 分钟，写在 `lib/watch.mjs` 的 `DEFAULTS.slowMinutes`，补丁里同样是 20），`intervalMs` 默认 120000 ms（2 分钟，见 `DEFAULTS.intervalMs`）。到点只提醒；卡不卡按第八条看文件 mtime、子会话日志（`step/start` + 请求已接受 / 正常 `tool/call`）、有没有反复回滚，再由主代理决定要不要掐。
- 提醒投给父 Agent 的 inbox：父会话在跑就 `inject`（下一步看到），父会话空闲就 `followup`（唤醒一轮）。消息来源标为 `agent-watch` / notice。
- 首轮注入只给子代理树的根会话（`ctx.subagents.rootOf(agent) === agent`），且 `turnBoundaryOf(session).lastTurn <= 1` 时才注入；之后不再重复。

## 配置

`cordis.patch.yml` 的 `config` 支持：

| 键 | 默认 | 说明 |
|---|---|---|
| `intervalMs` | `120000` | 检查间隔，最小 10000 ms |
| `intervalMinutes` | 无 | 检查间隔（分钟）；给了就优先于 `intervalMs` |
| `slowMinutes` | `20` | 连续运行超过多少分钟提醒 |
| `enabled` | `true` | 关掉后不启动定时器（首轮注入仍在） |

## 自测

```powershell
F:\dafeiyu\resources\runtime\primary-runtime\dependencies\node\bin\node.exe selftest.mjs
```

自测用可注入时钟，不会真等 20 分钟；覆盖「超时提醒 / 没超时不提醒 / 已结束不再提醒 / 同一轮不重复 / 列表里有但状态不是 running」等场景。
