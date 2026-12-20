# dsh-evolve · 自进化（通用）

> 2026-12-09 master 定：这个算通用插件——引擎跟具体主体解耦，谁都能接。

## 干什么

按主体收本机证据 → 查问题 → 只在白名单内调参数（有界、可回滚）→ 要人批的写待批清单。
**全程本地，不调模型、不花 token。**

## 三层

1. **参数（能自动）**：只动主体声明的白名单键，各有上下界；每次改都进历史，可一键回滚；同一天只调一次（防手动连跑把值越推越远）。
2. **规矩（要人批）**：查出的问题写成待批条目，落主体指定的文件，只增不删。
3. **代码（不自动改）**：只出候选，改代码照旧要走自测 + 重载。

## 因果闭环（2026-12-17）

真正应用了改动（`applied.length > 0`）就照 memory-index 的 `causal.jsonl` 格式追加边：
`因（问题标题+证据）→ 果（改了哪个白名单参数、旧→新、为什么）`，带 `source: dsh-evolve:<主体>#<日期>`、
`tags`（含 自进化/evolve/白名单自动改/主体/key）、`by: dsh-evolve`。只追加、不改旧边。
写入模块 `lib/causal.mjs`（`buildCausalEdges` / `appendCausalEdges`）。

## 有界自动改（2026-12-17）

白名单内自动改走 `lib/auto-apply.mjs` 的 `runBoundedEvolution`：

1. 改之前备份状态文件（`<stateFile>.bak-evolve-<ms>`）、内存状态、待批清单原文；
2. 白名单内调参并落盘（`applyParams` 原有上下界，不扩白名单、不改业务状态数据）；
3. 跑主体的 `selftest`（函数 / `{command,args,cwd}` / 命令字符串）；
4. **全绿**：留改动 + 写因果边；**任一红/抛错/没配 selftest/写边报错**：回滚状态文件和待批清单到备份、
   不写边，记一行失败到 `~/.dsh/evolve/failures.jsonl`（同样内容也进报告）。

鱼世界内置主体的 selftest 是 `node dsh-yuyu-world/selftest.mjs`；配置主体可写 `"selftest": {"command":"node","args":["selftest.mjs"],"cwd":"..."}`。
注意：鱼世界 wake-tick 内部直接调 `evolveOnce`（yuyu-world 自己的路径），不经过这里的有界闸。

自测：`node selftest-evolve-loop.mjs`（30 条，全在临时目录，不碰真数据）；原有 `node selftest.mjs`、`node selftest-subjects.mjs` 照跑。

## 工具

```
evolve action=run      跑一轮（默认主体 yuyu）
evolve action=dry      干跑（只看不改）
evolve action=status   看当前参数、上次结果、可回滚记录
evolve action=rollback 回滚最近一次参数调整
evolve action=subjects 列出已注册主体
```

## 接一个新主体

**方式一：写一段 JSON（不用改代码、不用重启）**

编辑 `~/.dsh/evolve/subjects.json`：

```json
{
  "subjects": [
    {
      "name": "notify",
      "title": "推送",
      "enabled": true,
      "stateFile": "C:/Users/x/.dsh/notify/state/notify.json",
      "logFiles": ["C:/Users/x/.dsh/notify/log/boot.log"],
      "configPath": "config",
      "paramBounds": { "gapMin": [2, 30] },
      "stateDir": "C:/Users/x/.dsh/notify/state",
      "suggestFile": "C:/Users/x/.dsh/im/shared/资料/进化建议-推送.md",
      "patterns": { "idle": ["空转"], "cmdFail": ["推送失败"] },
      "routines": [{ "name": "早报", "test": "早报" }],
      "didRegex": "做过\\s*([^\\n]*)"
    }
  ]
}
```

`enabled: false` 就先放着不跑。只有 `paramBounds` 里列出的键会被自动调。

**方式二：代码注册**

```js
import { registerSubject } from '../dsh-evolve/index.js'

registerSubject('mysubject', {
  subject: {
    name: '我的主体',
    paramBounds: { gapMin: [2, 15] },
    historyKey: 'evolveHistory',
    markerKey: 'lastEvolveDay',
    routines: [{ name: '吃', test: /吃/ }],
    stateDir: '.../state',
    suggestFile: '.../进化建议.md',
    collect: ({ day, now }) => ({ logLines, ledger, state, plan, did, visited }),
  },
})
```

## 鱼世界主体

在 `dsh-yuyu-world/lib/evolve.mjs`：证据取 boot 日志、ledger、wake、plan、incidents、world_now 的「做过/到过」；
参数白名单 `idleMin / gapMin / urgentGapMin / dayMax / remindAheadMin / homeBufferMin`；
固定点：吃 / 菜园 / 洗漱。夜里 21:40 由 wake-tick 自己跑一次。

CLI（手动）：`node im/evolve.mjs [--apply] [--status] [--rollback] [--force]`。
