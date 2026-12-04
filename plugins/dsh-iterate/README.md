# dsh-iterate · 迭代

把散在纸上的三本账合起来，挑出「现在该改哪一条」，出一份候选改动包——**只出包，不改代码**。

## 三本账

| 来源 | 文件 | 记什么 |
| --- | --- | --- |
| 优化库 | `im/shared/优化库-鱼世界.md` | 还有哪儿能更好（P0–P3） |
| 问题集回溯 | `im/shared/问题集-鱼世界.md` 的「自动回溯」 | 出过什么岔子、为什么没这么干、怎么改 |
| ISSUES | `plugins/dsh-yuyu-world/ISSUES.md` | 没修清单（已修的行自动跳过） |

对账去掉做过的：`im/任务.md`、`im/shared/资料/改法记录.md`、`~/.dsh/iterate/state.json`。

## 用法

插件工具：

- `iterate action=status`：三本账在不在、待改几条、出过几个包
- `iterate action=scan`：前几条候选（带 id）
- `iterate action=pack top=1`：出候选包到 `im/out/候选改动/`
- `iterate action=list`：已出的包
- `iterate action=done|skip id=<词>`：记一条，之后不再推

命令行同功能：`node cli.mjs status|scan|pack [top]|list|done <id>|skip <id>`

## 规矩（2026-12-04 master 定）

1. **改前先发 master 看**，他说改才动手；
2. 改法照 `shared/资料/改法记录.md`，同类照抄，不另起一套；
3. 包里的「目标文件/关键函数」动手前必须定位（`check-done.mjs` → grep → 读上下文）；
4. 重载/翻身由 master 定。

## 状态

`~/.dsh/iterate/state.json`：`{ done: [], skipped: [], packs: [] }`
