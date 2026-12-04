# dsh-selfcheck

把 `~/.dsh/im` 下四个现成自检脚本（`bom-check.mjs`、`tree-check.mjs`、`path-check.mjs`、`scan-self.mjs`）包成一个插件：`selfcheck` 工具手动跑，插件加载时排每日定时（默认 04:30，`~/.dsh/selfcheck/config.json` 可改 / 关），每轮结果写 `~/.dsh/selfcheck/last-report.md`，并往 `history.jsonl` 追加一行。

用法：`selfcheck action=list|run|last target=all|bom|tree|path|scan fix=bool`。脚本本身一个字不改。

## 结论推送

每轮跑完（定时 / 手动都算）拼一句话摘要推到 master 的微信，形如：

```
自检 12-03：plugins 正常 · scan 正常 · tree 正常 · bom 0 处 · path 正常
```

没过的那类写数字（`bom 2 处`），数字从检查输出里抠（`发现 N 处` / `有问题（N 项）` / `失败 N 个`）；抠不到写「有问题」。

通道不另造，照 `dsh-notify` 已有的两条走：动态 import 它的 `lib/core.mjs` → `createNotify({workspace}).push({source:'selfcheck', text})`（本机配置落在微信私聊）；拿不到 / 推失败就退回收件箱 `<工作区>/.notify-outbox/`（JSON 格式同 notify 的 `writeInbox`，下一轮轮询捡走）。同一天同一条内容 notify 会按 `source|text` 去重。推送失败只写 `push.log`，不影响报告和退出码。

## 启动（翻身）自检

DSH 每次起来，插件加载后延迟 `bootCheck.delaySeconds` 秒（默认 25）跑一次启动自检，只在这个刚起来的进程里跑一次；插件热重载（进程已经跑了 10 分钟以上）会跳过，不重复刷。

检查六项：翻身痕迹（`fanshen-boot.log` 最后一条时间是否 ≤10 分钟）、权限（`DSH_PERMISSION_MODE` + 写临时文件实测）、插件加载（九个自家插件的 `package.json`）、剔除归档（`slim-context.log` 尾部腾出多少字）、工具组统计（`tool-gate-stats.json`）、常规（`bom-check.mjs` + `shared/交接.md`）。

结果写 `~/.dsh/selfcheck/boot-report.md`（每项一行 ✅/❌），再通过 `dsh-notify` 推一句结论；notify 不在就只写文件，不报错。去重标记 `boot-state.json`。

配置：

```json
{
  "enabled": true,
  "hour": 4,
  "minute": 30,
  "bootCheck": { "enabled": true, "delaySeconds": 25 }
}
```

调试：`DSH_SELFCHECK_BOOT_DRY=1` 只加载 notify 不真推。出错只写 `wake.log`，不影响插件加载。
