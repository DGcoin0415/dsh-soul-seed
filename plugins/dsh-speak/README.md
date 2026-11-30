# dsh-speak — 说话规矩每轮注入 + 两页统一管

2026-11-28 master 定：说话口径以后会越加越多，再散在根页、AGENTS、人设卡里迟早漏改，
所以单独做一个插件，规则只放一个 md，每轮读文件注入系统提示。
2026-11-30 master 定：说话规矩 + 口语词表两页都由这个插件统一管理（`speak` 工具）。

## 干什么

1) **每轮注入**：读 `<工作区>/shared/资料/说话规矩.md`，作为 `speak-rules` prompt.section 注入（order 165）。

- 运行时读文件，5 秒缓存，改完下一条消息就生效；
- 文件不在 / 读失败 → 返回空字符串，不抛错、不影响会话；
- 以后加规矩只改 md，不改代码。

2) **`speak` 工具**：统一读写两页，不用手改文件。

| 参数 | 说明 |
| --- | --- |
| `action` | `list` / `show` / `add` / `replace`（必填） |
| `page` | `规矩`（说话规矩.md）或 `词表`（口语词表.md）；`show` 可省，`add` / `replace` 必填 |
| `section` | 小节标题；`show` / `add` 用，写全名或开头几个字都行（跨页重名会报错，让你补 `page`） |
| `text` | `add` 要追加的那一行（自动加 `- ` 前缀） |
| `from` / `to` | `replace` 的原文和替换词；原文必须精确、且全页只出现一处，否则 `{ok:false}`，不做模糊替换 |

- `add`：加在小节最后一条后面；同内容或同条目名（`- ` 后到第一个标点前）已有就不重复加；
- `replace`：找到 0 处或多处都返回 `ok:false` 并说明原因；
- 写入走临时文件 + `rename` 原子替换，失败只记日志不崩插件。

## 配置

`<工作区>/.speak-config.json`（可选，改完下一轮就生效）：

```json
{ "enabled": true, "file": "shared/资料/说话规矩.md" }
```

- `enabled`：关掉就不注入（`speak` 工具照样能读写）；
- `file`：规则文件相对工作区的路径，默认就是那份 md。

环境变量：

- `DSH_SPEAK_HOME` 换工作区（不填就按 `DSH_WORKSPACE`，再兜底 `~/.dsh/im`）；
- `DSH_SPEAK_RULES` 直接指定说话规矩文件；
- `DSH_SPEAK_WORDS`（或 `DSH_SPEAK_LEXICON`）直接指定口语词表文件。

## 自检

- `health()`：规矩字符数、两页各自的行数 / 小节数 / 最后写入时间、整体最后写入时间；
- `node selftest.mjs`：临时目录里覆盖 `list` / `show` / `add` 去重 / `replace` 精确替换 / 原子写，全过才打 `结果：N 过 / 0 挂`。

## 装载

本体在 `~/.dsh/plugins/dsh-speak`，profile 里用 junction 指向它；
`profiles/desktop/cordis.patch.yml` 里加一条 `insert: [{ id: speak, name: 'dsh-speak' }]`。
新工具注册是进程级的，装完要翻身（重启 DSH）才会加载。
