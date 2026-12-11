# dsh-guards · 三道闸

2026-12-04 master 定：**凭记忆的活，先跑闸**。三件事不再靠印象：

| 闸 | 什么时候用 | 干什么 |
| --- | --- | --- |
| `ref` | 消息里有「上次/之前/刚才/那个/上回」 | 捞最近 8 条对话（带时间），判完再答；对不上就问「你是指哪件」 |
| `routine` | 要报「例行跑没跑 / 额度剩多少 / 下次几点 / 限速到几点」 | 照 `~/.dsh/yuyu/schedule.json`、`wake.json` 念，不凭印象 |
| `time` | 要写定时/例行时间 | 只认 `HH:MM` 和 `every N`，算下次、再下次；cron/周几直接拒绝，先问 master |

## 用法

工具：

- `guard action=ref q="上次说的那个插件"`
- `guard action=routine`
- `guard action=time spec="08:30"` 或 `spec="every 3"`

命令行：`node cli.mjs ref "<原句>" | routine | time "<HH:MM 或 every N>"`

## 边界

纯只读 + 纯计算，不碰游戏、不改文件、不调外部命令。`ref` 只列最近对话，不做语义检索（要语义用 `memory-find --rag`）。
