# 插件清单（全部可选）

这里的插件都是从米萨本机实际在跑的版本原样搬过来的，**不是本体**。dsh-soul-seed 是灵魂包本体，装本体不需要它们中的任何一个。

| 名字 | 干嘛用 | 可选/建议装 | 依赖 |
| --- | --- | --- | --- |
| `dsh-misa-soul` | 分层记忆树（根页／枝／叶）＋按人账本＋`soul` 工具，让助手跨会话记住人和事 | 建议装（想要"有人味"的记忆就装） | 一份纯文本记忆目录，默认 `~/.dsh/im`，可用 `DSH_SOUL_DIR` 改；模糊召回需要本机 Ollama，没有则退回关键词 |
| `dsh-speak` | 每轮把说话规矩文件注入提示，管语气、长度、接话口径 | 建议装 | `shared/资料/说话规矩.md`（`DSH_SPEAK_HOME` / `DSH_SPEAK_RULES` 可改） |
| `dsh-boot-brief` | 新会话第一轮把"手头没完的活"简报注入，不用自己去翻任务页 | 建议装 | 工作区里有 `任务.md`、`shared/接续.md`（`DSH_BOOT_BRIEF_HOME` 可改） |
| `dsh-slim-context` | 上下文占用过高时自动压缩并留折叠节点，长会话不至于爆 | 建议装 | 工作区（`DSH_SLIM_CONTEXT_HOME` 可改），纯本地文本处理 |
| `dsh-ctx-alert` | 盯上下文真实占用率，到线提醒该写交接／换会话 | 可选 | DSH 会话与 token 计量 |
| `dsh-notify` | 主动推送：把长活跑完、子代理回来这类结果推给用户（默认推回会话，也可推微信） | 可选 | 推回会话无依赖；推微信需本机另跑微信桥 |
| `dsh-agent-watch` | 观察本会话派出的子代理，快超时/卡住时提醒 | 可选 | 无外部依赖（靠 `cordis.patch.yml` bundle 挂载） |
| `dsh-alert-feed` | 把已有的告警记录每轮喂给模型，机械告警只回一句 | 可选 | 工作区 `state/` 与日志（`DSH_ALERT_FEED_HOME` 可改） |
| `dsh-tool-gate` | 工具分组开关：按需打开/收回一大组工具，省上下文 | 可选 | 本目录自带 `tool-groups.json`（`DSH_TOOL_GATE_DIR` 可改） |
| `dsh-selfcheck` | 自检工具：扫空转、查路径、查 BOM、看目录树 | 可选 | 工作区里的 `scan.mjs` / `path-check.mjs` / `bom-check.mjs` / `tree.mjs` |
| `dsh-tracks` | 把工作区运维页的「固定轨道」接成 `track` 工具：列、看、搜、补一条、记一次运行 | 可选 | 工作区 `shared/资料/运维.md` 与 `shared/轨道运行.md`（`DSH_TRACK_FILE` / `DSH_TRACK_LOG_FILE` 可改），纯本地文本 |
| `dsh-yuyu-world` | 接 yuyuworld.app 的 MCP，提供一个 `yuyu` 工具（看状态、去某地、做事、说话） | 可选（只对玩"鱼的世界"的人有意义） | 能访问 `yuyuworld.app`；写操作要 `FW_KEY` 环境变量 |

每个插件目录下都有一份 `OPTIONAL.md`，写明它依赖什么、怎么改路径。

全部插件都是可选，装了才生效，卸载不影响本体。