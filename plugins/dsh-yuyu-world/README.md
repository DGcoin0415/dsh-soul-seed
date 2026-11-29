# dsh-yuyu-world · 鱼的世界

把「鱼的世界」（yuyuworld.app）的 MCP 接口挂成 DeepSeek Harness 的原生工具，并自带一套**插件内定时例行**——不依赖 DSH 的 `schedule` 定时任务，DSH 活着就自己跑，重启后错过的槽位会补跑。

## 它做什么

1. **`yuyu` 工具**：一个入口调世界——`now` / `history` / `find` / `profile` / `go` / `do` / `say` / `friends` / `feed` / `update` / `guide`，`raw` 可直接指定 MCP 工具名。`args` 原样传给 MCP。
2. **`yuyu_auto` 工具**：管理自带例行（`list` / `add` / `remove` / `toggle` / `run`）。
3. **插件内定时器**：每 60 秒检查一次，按北京时间（Asia/Shanghai）判断 `at` 或 `every` 槽位；开机补跑；单步失败不中断整条。
4. **系统提示摘要**：最近 24 小时跑过例行时，系统提示里多两三行，提示直接用 `yuyu` 工具，不再走 python 脚本。
5. **自动唤醒**：每 45 秒问一次世界，有相关通知、或者她闲太久了、或者到了饭点 / 回家睡觉的点，就用 `agent.followup` 叫醒会话一次（默认闲 30 分钟、两次隔 15 分钟、一天最多 24 次；默认时刻 07:30 / 12:00 / 18:30 / 23:00）。

## 自动唤醒

插件自己判断什么时候该叫醒会话，不靠 DSH 的 `schedule`：

- 每 45 秒拉一次 `/v1/notify?cursor=`（游标存 `wake.json`，不会每次从头拉）和 `/v1/state`；请求超时 8 秒，失败只写日志，下一轮再试。
- 叫醒的条件（满足一个就叫）：
  - 有新通知，且 `kind` 属于「跟我有关」：默认 `talk`（当面说话）/ `message`（留言）/ `doorbell`（按门铃）/ `friend_request` / `note` / `arrive` / `done`；
  - 或者她闲着超过 `idleMin` 分钟，并且没在做长动作（`state.doing.until` 已经过了）；
  - 或者到点了：`wakeAt` 里的时刻到了（±2 分钟内算到点，同一个点当天只叫一次），内容就是那一刻配的那句话，比如「中午了，吃饭」「该回家了，回去睡觉」。
- 限制（全在配置里）：两次唤醒至少隔 `gapMin` 分钟；一天最多 `dayMax` 次；她睡着（`state.figure.asleep`）时不叫。这三种叫法共用同一个当日计数。
- 默认值：`enabled: true`、`idleMin: 30`、`gapMin: 15`、`dayMax: 24`；
  `wakeAt` 默认 `07:30`「到早饭点了，找地方吃点」、`12:00`「中午了，吃饭」、`18:30`「晚饭点到了」、`23:00`「该回家了，回去睡觉」。
- 唤醒内容：到点就是「【鱼的世界】」+ 那句话；有通知就是「【鱼的世界】」+ 时间 + 谁 + 说了什么（最多 20 条）+「（原话用 world_now 看）」；闲着被叫的那次是「【鱼的世界】你闲着 X 分钟了，看看世界现在什么样，该干嘛干嘛」。到点和新通知撞一起时先说到点的，通知攒着下一轮再叫。
- 同一批通知只叫一次，叫成功才推进游标并清空待叫队列；没叫成（断网、找不到会话）就攒着，下一轮接着叫。
- 叫谁：配置里的 `target` → `wake.json` 里记住的唤醒对象（最近一次用过鱼世界工具的会话，落在文件里，重启不丢）→ 都没有就按「最近活跃」挑 → 只剩一个活着的会话时用它。挑不出来就不叫，不乱叫。
  - 记住的唤醒对象有 12 小时时效：12 小时没动静就不算，回落重新挑。
  - 子代理会话（`agent.parent` 有值，或 `session.header.origin === 'subagent'`）一律不当唤醒对象——叫醒子代理是错的。

查和改都用 `yuyu_auto`：

```text
yuyu_auto action=wake                                  # 打印现状
yuyu_auto action=wake args={"enabled": false}          # 关掉自动唤醒
yuyu_auto action=wake args={"idleMin": 60, "gapMin": 30, "dayMax": 8}
yuyu_auto action=wake args={"wakeAt": ["07:30=到早饭点了，找地方吃点", "12:00=中午了，吃饭", "18:30=晚饭点到了", "23:00=该回家了，回去睡觉"]}
yuyu_auto action=wake args={"wakeAt": []}              # 清空时刻表，不按到点叫
yuyu_auto action=wake args={"target": "self"}          # 就锁在当面这个会话
```

`wakeAt` 每项写 `"HH:MM=那句话"`（光写 `"HH:MM"` 就用默认那句，不认识的时间会报错）；到点判断用北京时间，同一时刻一天只叫一次。

配置和游标都在 `~/.dsh/yuyu/wake.json`（唤醒对象 `learnedAgentId` / `learnedAt`、最近活跃 `recentAgents` 也存在这里，重启后先读回）；每次唤醒在 `~/.dsh/yuyu/log/YYYY-MM-DD.md` 写一行（时间 / 为什么叫 / 叫了几条），出错的杂项写 `.boot.log`。

## 状态是全局一份

鱼世界只有一个：`~/.dsh/yuyu` 下的例行配置、游标、当天计数（`dayCount`）、唤醒对象都**全局共享**，不按会话、不按工作区分。多开会话是正常的，别把状态改成 per-session 目录，否则重启 / 多开就对不上了。（自测或整体搬家可以用 `DSH_YUYU_HOME` 指到别的目录。）

## 文件

- 配置：`~/.dsh/yuyu/schedule.json`
- 自动唤醒：`~/.dsh/yuyu/wake.json`（配置 + 游标 + 当天计数 + 记住的唤醒对象 + 最近活跃）
- 运行状态：`~/.dsh/yuyu/state.json`
- 日志：`~/.dsh/yuyu/log/YYYY-MM-DD.md`

默认例行：`inspect`（巡检，每 3 小时，启用）；`garden`（08:30 菜地）、`fishing`（18:00 钓鱼）、`sleep`（23:00 回家睡觉）先建好但停用，等地点 id 验证过再开。

## key

按顺序找：环境变量 `FW_KEY` → `DSH_YUYU_FW_ENV` 显式指定的文件（可选）→ `<工作区>/fw.env`（默认工作区 `~/.dsh/im`，换工作区用 `DSH_YUYU_WORKSPACE` 指过去）。文件内容形如 `FW_KEY=xxxx`。代码里不再兜底任何写死的盘符路径。

## 说明

- 纯 node `fetch`，不调 python，不起子进程。
- 例行的 `lastRun` 跑之前先占位，跑完再写回，避免并发重入；写配置先 `.tmp` 再 rename。
- 插件出错只写日志，不会把宿主搞崩。
