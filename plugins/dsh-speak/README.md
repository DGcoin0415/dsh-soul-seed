# dsh-speak — 说话规矩每轮注入

2026-11-28 master 定：说话口径以后会越加越多，再散在根页、AGENTS、人设卡里迟早漏改，
所以单独做一个插件，规则只放一个 md，每轮读文件注入系统提示。

## 干什么

每轮读 `<工作区>/shared/资料/说话规矩.md`，作为一个 `speak-rules` prompt.section 注入（order 165）：

- 运行时读文件，5 秒缓存，改完下一条消息就生效；
- 文件不在 / 读失败 → 返回空字符串，不抛错、不影响会话；
- 以后加规矩只改 md，不改代码。

## 配置

`<工作区>/.speak-config.json`（可选，改完下一轮就生效）：

```json
{ "enabled": true, "file": "shared/资料/说话规矩.md" }
```

- `enabled`：关掉就不注入；
- `file`：规则文件相对工作区的路径，默认就是那份 md。

环境变量：`DSH_SPEAK_HOME` 换工作区，`DSH_SPEAK_RULES` 直接指定规则文件。

## 装载

本体在 `~/.dsh/plugins/dsh-speak`，profile 里用 junction 指向它；
`profiles/desktop/cordis.patch.yml` 里加一条 `insert: [{ id: speak, name: 'dsh-speak' }]`。
