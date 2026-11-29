# dsh-alert-feed — 告警喂给模型

2026-11-28 master 定：告警只推给 master 不够，模型自己也得看得见，所以单独做了一个插件，
不再往 dsh-notify / dsh-misa-soul 里面硬写。

## 干什么

每轮读一处**已经存在**的状态，挑最近几条塞进系统提示：

- `state/notify.log` 里「已推送到 / 重试成功」那几行：挂账、新闻、鱼世界事件。

每行带来源标签：`[推送·本会话]` 是本会话投递的，`[推送·微信私聊]` 这种是渠道推送。
投到**别的会话**的行会被过滤掉，不串会话；拿不到本会话 id 时整节不注入。

只读，不改任何别的插件；别人的文件一个字都不动。

## 为什么把「上下文告警」那节去掉了（2026-11-28）

原来还读 `state/ctx-alert.json` 的 `alerts[].text`。那份告警的上游 `dsh-ctx-alert`
已经并进 `dsh-slim-context`，而 profile 里 slim-context 是 `enableAlarm: false`（告警停用），
那份文件停在 2026-11-28 20:06——再读就是把旧数当现状，所以这节摘掉了，只保留推送源。

为什么不「接到 slim-context 现在写状态的地方」：slim-context 的实时占用（`lib/meter.mjs`）
只在内存里算，没有落盘的 per-session 状态可读；它写文件的只有告警（`ctx-alert.json`，就是停掉的那份）、
交接日志和归档状态，都不含「上下文占用」。硬接只能再造一份数据，所以不接。

以后要恢复：先把 slim-context 的 `enableAlarm` 打开，再按「`ctx-alert.json` 的 `updatedAt`
是新鲜的、并且 `sid` 等于本会话」来读；不要直接读旧文件。

## 配置

`<工作区>/.alert-feed-config.json`（可选，改完下一轮就生效）：

```json
{ "enabled": true, "maxLines": 6, "maxCharsPerLine": 160 }
```

- `enabled`：关掉就不注入（根页那份系统提示少几十行字）；
- `maxLines`：最多带几条，默认 6；
- `maxCharsPerLine`：每条最多多少字，默认 160。

## 为什么不用 notify 的推送

推送是「让 master 看到」，注入是「让模型看到」，两件事，所以拆成两个插件。
notify 负责发出去，alert-feed 负责让咱这条会话自己知道。

## 装载

本体在 `~/.dsh/plugins/dsh-alert-feed`，profile 里用 junction 指向它；
`profiles/desktop/cordis.patch.yml` 里加一条 `insert: [{ id: alert-feed, name: 'dsh-alert-feed' }]`。
